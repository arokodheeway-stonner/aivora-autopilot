// AIVORA AUTOPILOT Worker: JSON API + scheduled publishing.
// Auth: Bearer session token on everything except health, auth status,
// setup, login and the Meta OAuth callback. Mutations with a session also
// require the X-CSRF-Token header issued at login. CORS is locked to the
// exact ALLOWED_ORIGIN. Approval-gated content can never auto-publish.

import {
  ApiError, corsHeaders, errorResponse, json, optionalString,
  parseLimitOffset, readJson, requireString,
} from './http.js';
import {
  getCategoryModes, getOwnerSettings, logEvent, mapAccount, mapComment,
  mapContent, mapMedia, mapNotification, mapTask, newId, notify, nowIso, parseJson,
} from './db.js';
import {
  evaluateLockout, generateCsrfToken, generateSessionToken, hashPassword,
  hashToken, verifyCsrfToken, verifyPassword, SESSION_TTL_MS,
} from './auth/auth.js';
import { decryptSecret, encryptSecret, randomToken, sha256Hex, timingSafeEqual } from './crypto.js';
import { canTransition, classifyContent } from './publishing/classify.js';
import { idempotencyKey } from './scheduler/eligibility.js';
import { publishContentItem, runScheduler } from './scheduler/run.js';
import {
  detectRepetition, generateCaptions, getAiConfig, normalizeHashtags,
  suggestCommentReply, testAiConnection,
} from './ai/provider.js';
import {
  buildOAuthUrl, exchangeCodeForToken, exchangeForLongLivedToken, fetchComments,
  fetchInstagramAccount, fetchPages, replyToComment, requireMetaConfig,
} from './meta/meta.js';
import { getAnalyticsSummary, syncAnalytics } from './analytics/analytics.js';

const PLATFORMS = ['facebook', 'instagram'];

// --- validation helpers -----------------------------------------------------

function validatePlatforms(value) {
  if (value === undefined || value === null) return [...PLATFORMS];
  if (!Array.isArray(value) || !value.length) {
    throw new ApiError(400, 'validation_error', 'platforms must be a non-empty array');
  }
  const platforms = [...new Set(value.map((p) => String(p).toLowerCase()))];
  for (const platform of platforms) {
    if (!PLATFORMS.includes(platform)) {
      throw new ApiError(400, 'validation_error', `Unsupported platform: ${platform}`);
    }
  }
  return platforms;
}

function validateOptionalUrl(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new ApiError(400, 'validation_error', `${field} must be a valid URL`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new ApiError(400, 'validation_error', `${field} must be an http(s) URL`);
  }
  return url.toString();
}

function validateOptionalDate(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(400, 'validation_error', `${field} must be a valid date/time`);
  }
  return date.toISOString();
}

// --- auth -------------------------------------------------------------------

async function getSession(request, env) {
  const header = request.headers.get('Authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const tokenHash = await hashToken(match[1].trim());
  const session = await env.DB
    .prepare('SELECT * FROM sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?')
    .bind(tokenHash, nowIso())
    .first();
  return session || null;
}

async function requireAuth(request, env) {
  const session = await getSession(request, env);
  if (!session) throw new ApiError(401, 'unauthorized', 'A valid session token is required');
  if (request.method !== 'GET') {
    const presented = request.headers.get('X-CSRF-Token');
    if (!(await verifyCsrfToken(presented, session.csrf_token_hash))) {
      throw new ApiError(403, 'csrf_failed', 'A valid X-CSRF-Token header is required for this request');
    }
  }
  return session;
}

async function createSession(env) {
  const token = generateSessionToken();
  const csrfToken = generateCsrfToken();
  const id = newId('ses');
  await env.DB
    .prepare('INSERT INTO sessions (id, token_hash, csrf_token_hash, expires_at) VALUES (?, ?, ?, ?)')
    .bind(id, await hashToken(token), await hashToken(csrfToken), new Date(Date.now() + SESSION_TTL_MS).toISOString())
    .run();
  return { token, csrfToken, sessionId: id };
}

// --- content helpers --------------------------------------------------------

async function createContentItem(env, input, { forceStatus = null, actor = 'owner' } = {}) {
  const db = env.DB;
  const title = (input.title || '').trim();
  const topic = (input.topic || '').trim();
  const caption = (input.caption || '').trim();
  if (!title && !topic && !caption) {
    throw new ApiError(400, 'validation_error', 'At least one of title, topic or caption is required');
  }
  const category = (input.category || 'ai-education').trim();
  const modes = await getCategoryModes(db);
  if (!(category in modes)) {
    throw new ApiError(400, 'validation_error', `Unknown category: ${category}. Known categories: ${Object.keys(modes).join(', ')}`);
  }
  const platforms = validatePlatforms(input.platforms);
  const hashtags = normalizeHashtags(input.hashtags);
  const imageUrl = validateOptionalUrl(input.imageUrl, 'imageUrl') ?? null;
  const videoUrl = validateOptionalUrl(input.videoUrl, 'videoUrl') ?? null;
  const scheduledAt = validateOptionalDate(input.scheduledAt, 'scheduledAt') ?? null;
  const { classification, reasons } = classifyContent({ category, caption, topic, title }, modes);

  const id = newId('cnt');
  const createdAt = nowIso();
  const status = forceStatus || 'DRAFT';
  await db
    .prepare(
      `INSERT INTO content_items
         (id, title, topic, category, platforms_json, caption, hashtags_json, image_url, video_url,
          status, scheduled_at, classification, classification_reason, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id, title, topic, category, JSON.stringify(platforms), caption, JSON.stringify(hashtags),
      imageUrl, videoUrl, status, scheduledAt, classification, reasons.join('; '),
      idempotencyKey({ id, platforms, scheduledAt, createdAt }), createdAt, createdAt,
    )
    .run();
  await logEvent(db, {
    event: 'content.created',
    message: `Created ${classification} draft "${title || topic || id}" (${status})`,
    contentId: id,
    metadata: { actor, category, platforms },
  });
  const row = await db.prepare('SELECT * FROM content_items WHERE id = ?').bind(id).first();
  return mapContent(row);
}

async function getContentRow(env, id) {
  const row = await env.DB.prepare('SELECT * FROM content_items WHERE id = ?').bind(id).first();
  if (!row) throw new ApiError(404, 'not_found', 'Content item not found');
  return row;
}

async function recordApproval(env, contentId, action, note = '') {
  await env.DB
    .prepare('INSERT INTO approval_history (id, content_id, action, actor, note) VALUES (?, ?, ?, ?, ?)')
    .bind(newId('apr'), contentId, action, 'owner', note)
    .run();
}

function settingsView(row, aiConfig) {
  const extra = parseJson(row?.settings_json, {});
  return {
    username: row?.username || null,
    timezone: row?.timezone || 'Africa/Lagos',
    autopilotEnabled: row ? row.autopilot_enabled !== 0 : true,
    autopilotPaused: row ? row.autopilot_paused === 1 : false,
    brandVoice: row?.brand_voice || '',
    defaultPlatforms: extra.defaultPlatforms || [...PLATFORMS],
    postingTimes: extra.postingTimes || [],
    ai: {
      provider: aiConfig.provider,
      baseUrl: aiConfig.baseUrl,
      model: aiConfig.model,
      configured: Boolean(aiConfig.apiKey),
      hasApiKey: Boolean(aiConfig.apiKey),
      keySource: aiConfig.hasStoredKey ? 'settings' : aiConfig.hasSecretKey ? 'secret' : null,
    },
  };
}

// --- route handlers ---------------------------------------------------------

async function handleHealth(request, env) {
  let database = 'ok';
  try {
    await env.DB.prepare('SELECT 1 AS ok').first();
  } catch {
    database = 'unavailable';
  }
  return json(request, env, {
    ok: database === 'ok',
    service: 'aivora-autopilot',
    database,
    time: nowIso(),
  }, database === 'ok' ? 200 : 503);
}

async function handleAuthStatus(request, env) {
  const owner = await getOwnerSettings(env.DB);
  const session = await getSession(request, env);
  return json(request, env, {
    setupRequired: !owner?.username,
    ownerConfigured: Boolean(owner?.username),
    authenticated: Boolean(session),
    username: session ? owner?.username || null : null,
  });
}

async function handleSetup(request, env) {
  const body = await readJson(request);
  const owner = await getOwnerSettings(env.DB);
  if (owner?.username) throw new ApiError(409, 'already_configured', 'The owner account has already been created');
  const setupToken = requireString(body, 'setupToken', { max: 500 });
  const username = requireString(body, 'username', { min: 3, max: 64 });
  const password = requireString(body, 'password', { min: 10, max: 200 });
  if (!env.SETUP_TOKEN) throw new ApiError(503, 'setup_not_configured', 'SETUP_TOKEN secret is not configured on the Worker');
  if (!timingSafeEqual(setupToken, env.SETUP_TOKEN)) {
    throw new ApiError(403, 'invalid_setup_token', 'Setup token does not match');
  }
  await env.DB
    .prepare('UPDATE owner_settings SET username = ?, password_hash = ?, updated_at = ? WHERE id = 1')
    .bind(username, await hashPassword(password), nowIso())
    .run();
  const session = await createSession(env);
  await logEvent(env.DB, { event: 'auth.setup', message: `Owner account created for ${username}` });
  return json(request, env, { ...session, username }, 201);
}

async function handleLogin(request, env) {
  const body = await readJson(request);
  const username = requireString(body, 'username', { max: 64 });
  const password = requireString(body, 'password', { max: 200 });
  const db = env.DB;

  const lastSuccess = await db
    .prepare('SELECT attempted_at FROM login_attempts WHERE username = ? AND success = 1 ORDER BY attempted_at DESC LIMIT 1')
    .bind(username)
    .first();
  const { results: failures } = await db
    .prepare(
      `SELECT attempted_at FROM login_attempts
       WHERE username = ? AND success = 0 AND (? IS NULL OR attempted_at > ?)
       ORDER BY attempted_at DESC LIMIT 20`,
    )
    .bind(username, lastSuccess?.attempted_at || null, lastSuccess?.attempted_at || null)
    .all();
  const lockout = evaluateLockout((failures || []).map((f) => f.attempted_at));
  if (lockout.locked) {
    return json(request, env, {
      error: 'account_locked', code: 'account_locked',
      message: 'Too many failed login attempts. Try again later.',
      retryAfterSeconds: lockout.retryAfterSeconds,
    }, 429, { 'Retry-After': String(lockout.retryAfterSeconds) });
  }

  const owner = await getOwnerSettings(db);
  const valid = owner?.username === username && (await verifyPassword(password, owner.password_hash));
  const ip = request.headers.get('CF-Connecting-IP') || '';
  await db
    .prepare('INSERT INTO login_attempts (id, username, ip_hash, success) VALUES (?, ?, ?, ?)')
    .bind(newId('lat'), username, ip ? await sha256Hex(ip) : null, valid ? 1 : 0)
    .run();
  if (!valid) throw new ApiError(401, 'invalid_credentials', 'Username or password is incorrect');

  const session = await createSession(env);
  return json(request, env, { ...session, username });
}

async function handleDashboard(request, env) {
  const db = env.DB;
  const { results: statusRows } = await db
    .prepare('SELECT status, COUNT(*) AS count FROM content_items GROUP BY status')
    .all();
  const counts = Object.fromEntries((statusRows || []).map((r) => [r.status, r.count]));
  const owner = await getOwnerSettings(db);
  const { results: upcoming } = await db
    .prepare(
      `SELECT * FROM content_items WHERE status IN ('SCHEDULED', 'APPROVED')
       ORDER BY COALESCE(scheduled_at, created_at) ASC LIMIT 10`,
    )
    .all();
  const { results: recentPublished } = await db
    .prepare("SELECT * FROM content_items WHERE status = 'PUBLISHED' ORDER BY published_at DESC LIMIT 10")
    .all();
  const { results: accounts } = await db.prepare('SELECT * FROM social_accounts').all();
  const unread = await db.prepare('SELECT COUNT(*) AS count FROM notifications WHERE is_read = 0').first();
  const aiConfig = await getAiConfig(env);
  return json(request, env, {
    counts,
    pendingApprovals: counts.PENDING_APPROVAL || 0,
    scheduled: counts.SCHEDULED || 0,
    published: counts.PUBLISHED || 0,
    failed: counts.FAILED || 0,
    autopilot: {
      enabled: owner ? owner.autopilot_enabled !== 0 : true,
      paused: owner ? owner.autopilot_paused === 1 : false,
      timezone: owner?.timezone || 'Africa/Lagos',
    },
    accounts: (accounts || []).map(mapAccount),
    aiConfigured: Boolean(aiConfig.apiKey),
    unreadNotifications: unread?.count || 0,
    upcoming: (upcoming || []).map(mapContent),
    recentPublished: (recentPublished || []).map(mapContent),
  });
}

async function handleListContent(request, env, url) {
  const { limit, offset } = parseLimitOffset(url);
  const where = [];
  const binds = [];
  const status = url.searchParams.get('status');
  if (status) { where.push('status = ?'); binds.push(status.toUpperCase()); }
  const platform = url.searchParams.get('platform');
  if (platform) { where.push('platforms_json LIKE ?'); binds.push(`%"${platform.toLowerCase()}"%`); }
  const category = url.searchParams.get('category');
  if (category) { where.push('category = ?'); binds.push(category); }
  const q = url.searchParams.get('q');
  if (q) { where.push('(title LIKE ? OR topic LIKE ? OR caption LIKE ?)'); binds.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await env.DB.prepare(`SELECT COUNT(*) AS count FROM content_items ${clause}`).bind(...binds).first();
  const { results } = await env.DB
    .prepare(`SELECT * FROM content_items ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .bind(...binds, limit, offset)
    .all();
  const items = (results || []).map(mapContent);
  return json(request, env, { items, content: items, total: total?.count || 0, limit, offset });
}

async function handleUpdateContent(request, env, id) {
  const body = await readJson(request);
  const row = await getContentRow(env, id);
  if (!canTransition(row.status, 'edit')) {
    throw new ApiError(409, 'invalid_transition', `Content in status ${row.status} cannot be edited`);
  }
  const current = mapContent(row);
  const merged = {
    title: optionalString(body, 'title', 500) ?? current.title,
    topic: optionalString(body, 'topic', 500) ?? current.topic,
    category: optionalString(body, 'category', 100) ?? current.category,
    caption: optionalString(body, 'caption', 10_000) ?? current.caption,
    platforms: body.platforms !== undefined ? validatePlatforms(body.platforms) : current.platforms,
    hashtags: body.hashtags !== undefined ? normalizeHashtags(body.hashtags) : current.hashtags,
    imageUrl: body.imageUrl !== undefined ? validateOptionalUrl(body.imageUrl, 'imageUrl') : current.imageUrl,
    videoUrl: body.videoUrl !== undefined ? validateOptionalUrl(body.videoUrl, 'videoUrl') : current.videoUrl,
    scheduledAt: body.scheduledAt !== undefined ? validateOptionalDate(body.scheduledAt, 'scheduledAt') : current.scheduledAt,
  };
  const modes = await getCategoryModes(env.DB);
  if (!(merged.category in modes)) throw new ApiError(400, 'validation_error', `Unknown category: ${merged.category}`);
  const { classification, reasons } = classifyContent(merged, modes);
  // Any edit sends the item back to DRAFT and clears approval: approved text
  // must be exactly the text that publishes.
  await env.DB
    .prepare(
      `UPDATE content_items SET title = ?, topic = ?, category = ?, platforms_json = ?, caption = ?,
         hashtags_json = ?, image_url = ?, video_url = ?, scheduled_at = ?, classification = ?,
         classification_reason = ?, status = 'DRAFT', approved_at = NULL, approved_by = NULL,
         error = NULL, retry_count = 0, next_retry_at = NULL, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      merged.title, merged.topic, merged.category, JSON.stringify(merged.platforms), merged.caption,
      JSON.stringify(merged.hashtags), merged.imageUrl, merged.videoUrl, merged.scheduledAt,
      classification, reasons.join('; '), nowIso(), id,
    )
    .run();
  const updated = await getContentRow(env, id);
  return json(request, env, { item: mapContent(updated) });
}

async function handleContentAction(request, env, id, action) {
  const body = request.method === 'POST' ? await readJson(request).catch(() => ({})) : {};
  const row = await getContentRow(env, id);
  const item = mapContent(row);
  const db = env.DB;

  if (action === 'publish-now') {
    if (!canTransition(row.status, 'publish-now') && row.status !== 'PENDING_APPROVAL') {
      throw new ApiError(409, 'invalid_transition', `Content in status ${row.status} cannot be published now`);
    }
    if (item.classification === 'APPROVAL' && !item.approvedAt) {
      throw new ApiError(403, 'approval_required', 'This content requires approval before it can be published');
    }
    if (row.status === 'DRAFT') {
      // Explicit manual publish of AUTO content: mark approved first.
      await db
        .prepare("UPDATE content_items SET status = 'APPROVED', approved_at = ?, approved_by = 'owner', updated_at = ? WHERE id = ?")
        .bind(nowIso(), nowIso(), id)
        .run();
    } else if (row.status === 'PENDING_APPROVAL') {
      throw new ApiError(403, 'approval_required', 'This content is pending approval and cannot be published');
    }
    const result = await publishContentItem(env, id, { forceDue: true, ignoreAutopilot: true });
    const updated = await getContentRow(env, id);
    return json(
      request, env,
      { item: mapContent(updated), result },
      result.status === 'PUBLISHED' ? 200 : 502,
    );
  }

  if (!canTransition(row.status, action)) {
    throw new ApiError(409, 'invalid_transition', `Cannot ${action} content in status ${row.status}`);
  }

  if (action === 'submit') {
    if (item.classification === 'APPROVAL') {
      await db.prepare("UPDATE content_items SET status = 'PENDING_APPROVAL', approved_at = NULL, updated_at = ? WHERE id = ?")
        .bind(nowIso(), id).run();
      await recordApproval(env, id, 'SUBMITTED');
      await notify(db, {
        type: 'approval_required', title: 'Approval required',
        message: `"${item.title || item.topic || 'Untitled'}" needs your approval before publishing.`,
        contentId: id,
      });
    } else {
      const next = item.scheduledAt ? 'SCHEDULED' : 'APPROVED';
      await db.prepare('UPDATE content_items SET status = ?, updated_at = ? WHERE id = ?').bind(next, nowIso(), id).run();
      await recordApproval(env, id, 'SUBMITTED');
    }
  } else if (action === 'approve') {
    const next = item.scheduledAt ? 'SCHEDULED' : 'APPROVED';
    await db
      .prepare('UPDATE content_items SET status = ?, approved_at = ?, approved_by = ?, updated_at = ? WHERE id = ?')
      .bind(next, nowIso(), 'owner', nowIso(), id).run();
    await recordApproval(env, id, 'APPROVED', optionalString(body, 'note', 1000) || '');
  } else if (action === 'reject') {
    await db.prepare("UPDATE content_items SET status = 'REJECTED', approved_at = NULL, updated_at = ? WHERE id = ?")
      .bind(nowIso(), id).run();
    await recordApproval(env, id, 'REJECTED', optionalString(body, 'note', 1000) || optionalString(body, 'reason', 1000) || '');
  } else if (action === 'cancel') {
    await db.prepare("UPDATE content_items SET status = 'CANCELLED', updated_at = ? WHERE id = ?").bind(nowIso(), id).run();
    await db.prepare("UPDATE publishing_queue SET status = 'CANCELLED', updated_at = ? WHERE content_id = ? AND status != 'PUBLISHED'")
      .bind(nowIso(), id).run();
    await recordApproval(env, id, 'CANCELLED');
  } else if (action === 'schedule') {
    const scheduledAt = validateOptionalDate(body.scheduledAt, 'scheduledAt');
    if (!scheduledAt) throw new ApiError(400, 'validation_error', 'scheduledAt is required');
    const needsApproval = item.classification === 'APPROVAL' && !item.approvedAt;
    const next = needsApproval ? 'PENDING_APPROVAL' : 'SCHEDULED';
    await db.prepare('UPDATE content_items SET status = ?, scheduled_at = ?, updated_at = ? WHERE id = ?')
      .bind(next, scheduledAt, nowIso(), id).run();
    await recordApproval(env, id, 'SCHEDULED', needsApproval ? 'Scheduled pending approval' : '');
  }

  const updated = await getContentRow(env, id);
  return json(request, env, { item: mapContent(updated) });
}

async function recentCaptions(env, limit = 20) {
  const { results } = await env.DB
    .prepare("SELECT caption FROM content_items WHERE caption != '' ORDER BY created_at DESC LIMIT ?")
    .bind(limit)
    .all();
  return (results || []).map((r) => r.caption);
}

async function handleAiGenerate(request, env) {
  const body = await readJson(request);
  const topic = optionalString(body, 'topic', 500) || '';
  const category = optionalString(body, 'category', 100) || 'ai-education';
  const modes = await getCategoryModes(env.DB);
  if (!(category in modes)) throw new ApiError(400, 'validation_error', `Unknown category: ${category}`);
  const countRaw = Number(body.count ?? 1);
  const count = Number.isInteger(countRaw) ? Math.min(Math.max(countRaw, 1), 10) : 1;
  const owner = await getOwnerSettings(env.DB);
  const avoid = await recentCaptions(env);
  const drafts = await generateCaptions(env, {
    topic,
    category,
    platform: optionalString(body, 'platform', 50),
    tone: optionalString(body, 'tone', 200),
    count,
    brandVoice: owner?.brand_voice || '',
    avoidCaptions: avoid,
  });

  const items = [];
  for (const draft of drafts) {
    const { classification, reasons } = classifyContent({ category, caption: draft.caption, topic, title: draft.title }, modes);
    const repetition = detectRepetition(draft.caption, avoid);
    const entry = {
      ...draft,
      topic,
      category,
      classification,
      classificationReason: reasons.join('; '),
      repetitive: repetition.repetitive,
      similarity: Number(repetition.maxSimilarity.toFixed(3)),
    };
    if (body.saveAsDrafts === true) {
      const saved = await createContentItem(env, {
        title: draft.title, topic, category, caption: draft.caption, hashtags: draft.hashtags,
        platforms: body.platforms,
      });
      entry.id = saved.id;
      entry.status = saved.status;
    }
    items.push(entry);
  }
  const first = items[0] || {};
  return json(request, env, {
    items,
    // Convenience top-level fields for single-draft callers.
    title: first.title || '', caption: first.caption || '', hashtags: first.hashtags || [],
    classification: first.classification || null,
    repetition: {
      repetitive: items.some((i) => i.repetitive),
      similar: items.filter((i) => i.repetitive).map((i) => ({ caption: i.caption, similarity: i.similarity })),
      warning: items.some((i) => i.repetitive) ? 'A generated draft is similar to recent content.' : null,
    },
  });
}

async function handleSettings(request, env) {
  if (request.method === 'GET') {
    const owner = await getOwnerSettings(env.DB);
    const { results: categories } = await env.DB
      .prepare('SELECT id, name, mode, description FROM content_categories WHERE is_active = 1 ORDER BY sort_order')
      .all();
    return json(request, env, { ...settingsView(owner, await getAiConfig(env)), categories: categories || [] });
  }
  const body = await readJson(request);
  const owner = await getOwnerSettings(env.DB);
  const extra = parseJson(owner?.settings_json, {});
  if (body.defaultPlatforms !== undefined) extra.defaultPlatforms = validatePlatforms(body.defaultPlatforms);
  if (body.postingTimes !== undefined) {
    if (!Array.isArray(body.postingTimes)) throw new ApiError(400, 'validation_error', 'postingTimes must be an array');
    extra.postingTimes = body.postingTimes.map(String).slice(0, 24);
  }
  const timezone = optionalString(body, 'timezone', 100) ?? owner?.timezone ?? 'Africa/Lagos';
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    throw new ApiError(400, 'validation_error', `Unknown timezone: ${timezone}`);
  }
  await env.DB
    .prepare(
      `UPDATE owner_settings SET timezone = ?, brand_voice = ?,
         autopilot_enabled = ?, settings_json = ?, updated_at = ? WHERE id = 1`,
    )
    .bind(
      timezone,
      optionalString(body, 'brandVoice', 2000) ?? owner?.brand_voice ?? '',
      body.autopilotEnabled === undefined ? (owner?.autopilot_enabled ?? 1) : body.autopilotEnabled ? 1 : 0,
      JSON.stringify(extra),
      nowIso(),
    )
    .run();
  const updated = await getOwnerSettings(env.DB);
  return json(request, env, settingsView(updated, await getAiConfig(env)));
}

async function handleAiSettings(request, env) {
  const body = await readJson(request);
  const current = await env.DB.prepare('SELECT * FROM ai_provider_config WHERE id = 1').first();
  let encryptedKey = current?.encrypted_api_key || null;
  if (body.apiKey !== undefined) {
    if (body.apiKey === null || body.apiKey === '') encryptedKey = null;
    else encryptedKey = await encryptSecret(env, requireString(body, 'apiKey', { max: 500 }));
  }
  const baseUrl = (optionalString(body, 'baseUrl', 500) ?? current?.base_url ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  validateOptionalUrl(baseUrl, 'baseUrl');
  await env.DB
    .prepare(
      `UPDATE ai_provider_config SET provider = ?, base_url = ?, model = ?,
         encrypted_api_key = ?, updated_at = ? WHERE id = 1`,
    )
    .bind(
      optionalString(body, 'provider', 100) ?? current?.provider ?? 'openai-compatible',
      baseUrl,
      optionalString(body, 'model', 200) ?? current?.model ?? 'gpt-4o-mini',
      encryptedKey,
      nowIso(),
    )
    .run();
  const owner = await getOwnerSettings(env.DB);
  return json(request, env, settingsView(owner, await getAiConfig(env)));
}

async function handleAutopilotToggle(request, env, paused) {
  await env.DB
    .prepare('UPDATE owner_settings SET autopilot_paused = ?, updated_at = ? WHERE id = 1')
    .bind(paused ? 1 : 0, nowIso())
    .run();
  await logEvent(env.DB, {
    event: paused ? 'autopilot.paused' : 'autopilot.resumed',
    message: paused ? 'Autopilot paused by owner' : 'Autopilot resumed by owner',
  });
  const owner = await getOwnerSettings(env.DB);
  return json(request, env, {
    autopilotEnabled: owner.autopilot_enabled !== 0,
    autopilotPaused: owner.autopilot_paused === 1,
  });
}

async function handleMetaOAuthStart(request, env) {
  requireMetaConfig(env);
  const state = randomToken(32);
  await env.DB
    .prepare('INSERT INTO oauth_states (id, state_hash, expires_at) VALUES (?, ?, ?)')
    .bind(newId('oas'), await sha256Hex(state), new Date(Date.now() + 10 * 60 * 1000).toISOString())
    .run();
  return json(request, env, { url: buildOAuthUrl(env, state) });
}

function oauthRedirect(env, query) {
  const origin = (env.ALLOWED_ORIGIN || '').replace(/\/+$/, '');
  if (!origin) return null;
  return new Response(null, { status: 302, headers: { Location: `${origin}/#/accounts?${query}` } });
}

async function handleMetaOAuthCallback(request, env, url) {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  try {
    if (!code || !state) throw new ApiError(400, 'validation_error', 'Missing code or state');
    const stateRow = await env.DB
      .prepare('SELECT * FROM oauth_states WHERE state_hash = ? AND used_at IS NULL AND expires_at > ?')
      .bind(await sha256Hex(state), nowIso())
      .first();
    if (!stateRow) throw new ApiError(400, 'invalid_state', 'OAuth state is invalid or expired');
    await env.DB.prepare('UPDATE oauth_states SET used_at = ? WHERE id = ?').bind(nowIso(), stateRow.id).run();

    const shortLived = await exchangeCodeForToken(env, code);
    const longLived = await exchangeForLongLivedToken(env, shortLived.access_token);
    const expiresAt = longLived.expires_in
      ? new Date(Date.now() + longLived.expires_in * 1000).toISOString()
      : null;
    const pages = await fetchPages(env, longLived.access_token);
    if (!pages.length) throw new ApiError(400, 'no_pages', 'No Facebook Pages were returned for this account');

    for (const page of pages) {
      const pageToken = page.access_token || longLived.access_token;
      await env.DB
        .prepare(
          `INSERT INTO social_accounts
             (id, platform, account_id, page_id, name, username, encrypted_token, token_expires_at, is_connected, metadata_json, updated_at)
           VALUES (?, 'facebook', ?, ?, ?, NULL, ?, ?, 0, ?, ?)
           ON CONFLICT(platform, account_id) DO UPDATE SET
             name = excluded.name, encrypted_token = excluded.encrypted_token,
             token_expires_at = excluded.token_expires_at, metadata_json = excluded.metadata_json,
             updated_at = excluded.updated_at`,
        )
        .bind(
          newId('acc'), String(page.id), String(page.id), page.name || null,
          await encryptSecret(env, pageToken), expiresAt,
          JSON.stringify({
            pendingSelection: true,
            instagram: page.instagram_business_account
              ? { id: String(page.instagram_business_account.id), username: page.instagram_business_account.username || null }
              : null,
          }),
          nowIso(),
        )
        .run();
    }
    await logEvent(env.DB, { event: 'meta.oauth_connected', message: `${pages.length} Facebook Page(s) awaiting selection` });
    return oauthRedirect(env, 'connected=1')
      || json(request, env, { connected: true, pendingPages: pages.map((p) => ({ pageId: String(p.id), name: p.name })) });
  } catch (err) {
    await logEvent(env.DB, { level: 'error', event: 'meta.oauth_failed', message: err.message });
    return oauthRedirect(env, `connected=0&error=${encodeURIComponent(err.code || 'oauth_failed')}`)
      || errorResponse(request, env, err);
  }
}

async function handleMetaAccounts(request, env) {
  const { results } = await env.DB.prepare('SELECT * FROM social_accounts ORDER BY platform, created_at').all();
  const accounts = (results || []).map(mapAccount);
  return json(request, env, {
    accounts,
    pendingPages: accounts.filter((a) => a.platform === 'facebook' && !a.connected),
    facebook: accounts.find((a) => a.platform === 'facebook' && a.connected) || null,
    instagram: accounts.find((a) => a.platform === 'instagram' && a.connected) || null,
  });
}

async function handleMetaSelect(request, env) {
  const body = await readJson(request);
  const pageId = requireString(body, 'pageId', { max: 100 });
  const page = await env.DB
    .prepare("SELECT * FROM social_accounts WHERE platform = 'facebook' AND account_id = ?")
    .bind(pageId)
    .first();
  if (!page) throw new ApiError(404, 'not_found', 'That Page is not in the pending connections. Connect Meta again.');
  if (!page.encrypted_token) throw new ApiError(400, 'no_token', 'No stored token for that Page. Connect Meta again.');
  const pageToken = await decryptSecret(env, page.encrypted_token);

  await env.DB.prepare("UPDATE social_accounts SET is_connected = 0, updated_at = ? WHERE platform = 'facebook'")
    .bind(nowIso()).run();
  await env.DB.prepare('UPDATE social_accounts SET is_connected = 1, updated_at = ? WHERE id = ?')
    .bind(nowIso(), page.id).run();

  let instagram = null;
  const ig = await fetchInstagramAccount(env, pageId, pageToken);
  if (ig?.id) {
    await env.DB
      .prepare(
        `INSERT INTO social_accounts
           (id, platform, account_id, page_id, name, username, encrypted_token, token_expires_at, is_connected, updated_at)
         VALUES (?, 'instagram', ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(platform, account_id) DO UPDATE SET
           page_id = excluded.page_id, username = excluded.username,
           encrypted_token = excluded.encrypted_token, is_connected = 1, updated_at = excluded.updated_at`,
      )
      .bind(newId('acc'), String(ig.id), pageId, ig.username || null, ig.username || null, page.encrypted_token, page.token_expires_at, nowIso())
      .run();
    instagram = { accountId: String(ig.id), username: ig.username || null, connected: true };
  } else {
    await env.DB.prepare("UPDATE social_accounts SET is_connected = 0, updated_at = ? WHERE platform = 'instagram'")
      .bind(nowIso()).run();
  }
  await logEvent(env.DB, {
    event: 'meta.account_selected',
    message: `Facebook Page ${page.name || pageId} selected${instagram ? ` with Instagram @${instagram.username || instagram.accountId}` : ' (no Instagram business account linked)'}`,
  });
  await notify(env.DB, {
    type: 'account_connected', title: 'Meta account connected',
    message: instagram
      ? `Facebook Page "${page.name || pageId}" and Instagram @${instagram.username || instagram.accountId} are connected.`
      : `Facebook Page "${page.name || pageId}" is connected. No Instagram business account was found linked to it.`,
  });
  return json(request, env, {
    facebook: { pageId, name: page.name, connected: true },
    instagram,
    instagramConnected: Boolean(instagram),
  });
}

async function handleMetaDisconnect(request, env) {
  const body = await readJson(request);
  const platform = requireString(body, 'platform', { max: 50 }).toLowerCase();
  if (!PLATFORMS.includes(platform)) throw new ApiError(400, 'validation_error', `Unsupported platform: ${platform}`);
  await env.DB
    .prepare('UPDATE social_accounts SET is_connected = 0, encrypted_token = NULL, updated_at = ? WHERE platform = ?')
    .bind(nowIso(), platform)
    .run();
  await logEvent(env.DB, { event: 'meta.disconnected', message: `${platform} disconnected and stored token removed` });
  return json(request, env, { platform, connected: false });
}

async function handleListMedia(request, env, url) {
  const { limit, offset } = parseLimitOffset(url);
  const { results } = await env.DB
    .prepare('SELECT * FROM media_items ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .bind(limit, offset)
    .all();
  const items = (results || []).map(mapMedia);
  return json(request, env, { items, media: items });
}

function inferMediaType(urlOrName, declared) {
  if (declared === 'image' || declared === 'video') return declared;
  return /\.(mp4|mov|webm|m4v)(\?|#|$)/i.test(urlOrName) ? 'video' : 'image';
}

async function handleCreateMedia(request, env) {
  const body = await readJson(request);
  const url = validateOptionalUrl(requireString(body, 'url', { max: 2000 }), 'url');
  const mediaType = inferMediaType(url, optionalString(body, 'mediaType', 20) || optionalString(body, 'type', 20));
  const id = newId('med');
  await env.DB
    .prepare('INSERT INTO media_items (id, filename, url, mime_type, media_type, source) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, optionalString(body, 'filename', 300) || '', url, optionalString(body, 'mimeType', 100) || null, mediaType, 'url')
    .run();
  const row = await env.DB.prepare('SELECT * FROM media_items WHERE id = ?').bind(id).first();
  return json(request, env, { item: mapMedia(row) }, 201);
}

async function handleUploadMedia(request, env) {
  if (!env.MEDIA) {
    throw new ApiError(
      501,
      'media_storage_not_configured',
      'File upload storage (R2) is not configured. Register media by URL with POST /api/media instead.',
    );
  }
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!file || typeof file === 'string') {
    throw new ApiError(400, 'validation_error', 'A multipart form field named "file" is required');
  }
  const safeName = (file.name || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100);
  const key = `media/${crypto.randomUUID()}-${safeName}`;
  await env.MEDIA.put(key, file.stream(), {
    httpMetadata: { contentType: file.type || 'application/octet-stream' },
  });
  const origin = new URL(request.url).origin;
  const id = newId('med');
  const mediaType = inferMediaType(safeName, file.type?.startsWith('video/') ? 'video' : 'image');
  await env.DB
    .prepare(
      'INSERT INTO media_items (id, filename, url, storage_key, mime_type, media_type, size_bytes, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(id, file.name || safeName, `${origin}/media/${key}`, key, file.type || null, mediaType, file.size ?? null, 'upload')
    .run();
  const row = await env.DB.prepare('SELECT * FROM media_items WHERE id = ?').bind(id).first();
  return json(request, env, { item: mapMedia(row) }, 201);
}

async function handleServeMedia(request, env, key) {
  if (!env.MEDIA) throw new ApiError(501, 'media_storage_not_configured', 'Media storage (R2) is not configured');
  const object = await env.MEDIA.get(key);
  if (!object) throw new ApiError(404, 'not_found', 'Media not found');
  const headers = new Headers(corsHeaders(request, env));
  object.writeHttpMetadata(headers);
  headers.set('Cache-Control', 'public, max-age=86400');
  headers.set('ETag', object.httpEtag);
  return new Response(object.body, { headers });
}

async function handleComments(request, env, url) {
  const { limit, offset } = parseLimitOffset(url);
  let source = 'stored';
  let syncError = null;
  const { results: accounts } = await env.DB
    .prepare('SELECT * FROM social_accounts WHERE is_connected = 1')
    .all();
  if (accounts?.length && url.searchParams.get('sync') !== '0') {
    for (const account of accounts) {
      if (!account.encrypted_token) continue;
      try {
        const token = await decryptSecret(env, account.encrypted_token);
        const comments = await fetchComments(env, account, token);
        for (const comment of comments) {
          await env.DB
            .prepare(
              `INSERT INTO social_comments
                 (id, platform, external_comment_id, external_post_id, author_name, message, commented_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(platform, external_comment_id) DO UPDATE SET
                 message = excluded.message, author_name = excluded.author_name, updated_at = excluded.updated_at`,
            )
            .bind(
              newId('cmt'), comment.platform, comment.externalCommentId, comment.externalPostId,
              comment.authorName, comment.message, comment.commentedAt, nowIso(),
            )
            .run();
        }
        source = 'meta';
      } catch (err) {
        syncError = err.message;
      }
    }
  }
  const platform = url.searchParams.get('platform');
  const { results } = await env.DB
    .prepare(
      `SELECT * FROM social_comments ${platform ? 'WHERE platform = ?' : ''}
       ORDER BY COALESCE(commented_at, created_at) DESC LIMIT ? OFFSET ?`,
    )
    .bind(...(platform ? [platform.toLowerCase()] : []), limit, offset)
    .all();
  const items = (results || []).map(mapComment);
  return json(request, env, { items, comments: items, source, syncError });
}

async function getCommentRow(env, id) {
  const row = await env.DB.prepare('SELECT * FROM social_comments WHERE id = ?').bind(id).first();
  if (!row) throw new ApiError(404, 'not_found', 'Comment not found');
  return row;
}

async function handleNotifications(request, env, url) {
  const { limit, offset } = parseLimitOffset(url);
  const { results } = await env.DB
    .prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .bind(limit, offset)
    .all();
  const unread = await env.DB.prepare('SELECT COUNT(*) AS count FROM notifications WHERE is_read = 0').first();
  const items = (results || []).map(mapNotification);
  return json(request, env, { items, notifications: items, unreadCount: unread?.count || 0 });
}

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function parseAssistantIntent(instruction) {
  const text = instruction.toLowerCase();
  if (/\b(pause|stop|halt)\b.*\b(autopilot|automation|posting)\b/.test(text) || text.trim() === 'pause') return 'pause_autopilot';
  if (/\b(resume|restart|continue)\b.*\b(autopilot|automation|posting)\b/.test(text) || text.trim() === 'resume') return 'resume_autopilot';
  if (/\b(approval|approvals|pending)\b/.test(text)) return 'show_approvals';
  if (/\b(report|analytics|performance|insights|how (?:are|is) (?:we|the page|posts?) doing)\b/.test(text)) return 'report';
  if (/\b(publish|post)\b.*\b(now|immediately|right away)\b/.test(text) && !/\b(prepare|create|generate|draft|write)\b/.test(text)) return 'publish_request';
  if (/\b(prepare|create|generate|draft|write|make)\b/.test(text) && /\b(posts?|captions?|content)\b/.test(text)) return 'prepare_posts';
  return 'unknown';
}

async function handleAssistantTask(request, env) {
  const body = await readJson(request);
  const instruction = requireString(body, 'instruction', { max: 2000 });
  const intent = parseAssistantIntent(instruction);
  const taskId = newId('tsk');
  await env.DB
    .prepare('INSERT INTO agent_tasks (id, instruction, intent, status) VALUES (?, ?, ?, ?)')
    .bind(taskId, instruction, intent, 'RUNNING')
    .run();

  let status = 'COMPLETED';
  let resultText = '';
  let data = {};
  try {
    if (intent === 'pause_autopilot' || intent === 'resume_autopilot') {
      const paused = intent === 'pause_autopilot';
      await env.DB.prepare('UPDATE owner_settings SET autopilot_paused = ?, updated_at = ? WHERE id = 1')
        .bind(paused ? 1 : 0, nowIso()).run();
      resultText = paused
        ? 'Autopilot is paused. Scheduled posts will not publish until you resume.'
        : 'Autopilot is resumed. Due, eligible posts will publish on the next scheduler run.';
      data = { autopilotPaused: paused };
    } else if (intent === 'show_approvals') {
      const { results } = await env.DB
        .prepare("SELECT * FROM content_items WHERE status = 'PENDING_APPROVAL' ORDER BY created_at ASC")
        .all();
      const items = (results || []).map(mapContent);
      resultText = items.length
        ? `${items.length} post(s) are waiting for your approval: ${items.map((i) => `"${i.title || i.topic || i.id}"`).join(', ')}.`
        : 'Nothing is waiting for approval right now.';
      data = { pendingApprovals: items.length, items };
    } else if (intent === 'report') {
      const summary = await getAnalyticsSummary(env, 7, { live: false });
      const lines = [
        `Last 7 days: ${summary.content.published} published, ${summary.content.scheduled} scheduled, ${summary.content.pendingApproval} pending approval, ${summary.content.failed} failed.`,
      ];
      for (const platform of ['facebook', 'instagram']) {
        const totals = summary.platforms[platform].totals;
        const known = Object.entries(totals).filter(([, v]) => v !== null);
        lines.push(known.length
          ? `${platform}: ${known.map(([k, v]) => `${k} ${v}`).join(', ')}.`
          : `${platform}: no analytics data yet (connect the account and run an analytics sync).`);
      }
      resultText = lines.join('\n');
      data = { summary };
    } else if (intent === 'publish_request') {
      status = 'NEEDS_APPROVAL';
      resultText = 'I will not publish directly from an assistant instruction. Open the post and use Publish now, or approve it if it is pending approval — sensitive content always needs your explicit approval.';
    } else if (intent === 'prepare_posts') {
      const digitMatch = instruction.match(/\b(\d{1,2})\b/);
      const wordMatch = instruction.toLowerCase().match(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/);
      const count = Math.min(Math.max(digitMatch ? Number(digitMatch[1]) : wordMatch ? NUMBER_WORDS[wordMatch[1]] : 3, 1), 10);
      const promotional = /\b(promot|marketing|offer|discount|sale|register|enroll|enrol|course fee|price)\b/i.test(instruction);
      const topicMatch = instruction.match(/\b(?:about|on|for)\s+(.+?)(?:\.|$)/i);
      const topic = topicMatch ? topicMatch[1].trim().slice(0, 300) : '';
      const category = promotional ? 'promotion' : 'ai-education';
      const owner = await getOwnerSettings(env.DB);
      const drafts = await generateCaptions(env, {
        topic, category, count,
        brandVoice: owner?.brand_voice || '',
        avoidCaptions: await recentCaptions(env),
      });
      const created = [];
      for (const draft of drafts) {
        // Promotional drafts are forced into PENDING_APPROVAL; routine drafts
        // stay DRAFT for review. The assistant never publishes directly.
        created.push(await createContentItem(env, {
          title: draft.title, topic, category, caption: draft.caption, hashtags: draft.hashtags,
        }, { forceStatus: promotional ? 'PENDING_APPROVAL' : 'DRAFT', actor: 'assistant' }));
      }
      resultText = promotional
        ? `Prepared ${created.length} promotional draft(s). They are pending your approval and will not publish without it.`
        : `Prepared ${created.length} draft(s) for your review. Nothing has been published.`;
      data = { items: created };
    } else {
      status = 'NEEDS_CLARIFICATION';
      resultText = 'I can prepare posts (e.g. "prepare 5 posts about AI video"), pause or resume autopilot, show pending approvals, or give a performance report.';
    }
  } catch (err) {
    status = 'FAILED';
    resultText = err.message;
    data = { error: err.code || 'task_failed' };
    await env.DB
      .prepare('UPDATE agent_tasks SET status = ?, result_text = ?, result_json = ?, updated_at = ? WHERE id = ?')
      .bind(status, resultText, JSON.stringify(data), nowIso(), taskId)
      .run();
    const row = await env.DB.prepare('SELECT * FROM agent_tasks WHERE id = ?').bind(taskId).first();
    return json(request, env, { task: mapTask(row) }, err.status || 500);
  }

  await env.DB
    .prepare('UPDATE agent_tasks SET status = ?, result_text = ?, result_json = ?, updated_at = ? WHERE id = ?')
    .bind(status, resultText, JSON.stringify(data), nowIso(), taskId)
    .run();
  const row = await env.DB.prepare('SELECT * FROM agent_tasks WHERE id = ?').bind(taskId).first();
  return json(request, env, { task: mapTask(row) }, 201);
}

// --- router -----------------------------------------------------------------

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  // Public media serving from R2 (Meta needs a fetchable URL).
  if (method === 'GET' && path.startsWith('/media/')) {
    return handleServeMedia(request, env, decodeURIComponent(path.slice('/media/'.length)));
  }

  // Public endpoints.
  if (method === 'GET' && path === '/api/health') return handleHealth(request, env);
  if (method === 'GET' && path === '/api/auth/status') return handleAuthStatus(request, env);
  if (method === 'POST' && path === '/api/auth/setup') return handleSetup(request, env);
  if (method === 'POST' && path === '/api/auth/login') return handleLogin(request, env);
  if (method === 'GET' && path === '/api/meta/oauth/callback') return handleMetaOAuthCallback(request, env, url);

  if (!path.startsWith('/api/')) throw new ApiError(404, 'not_found', 'Route not found');

  const session = await requireAuth(request, env);
  const db = env.DB;
  let match;

  if (method === 'POST' && path === '/api/auth/logout') {
    await db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').bind(nowIso(), session.id).run();
    return json(request, env, { ok: true });
  }
  if (method === 'POST' && path === '/api/auth/change-password') {
    const body = await readJson(request);
    const currentPassword = requireString(body, 'currentPassword', { max: 200 });
    const newPassword = requireString(body, 'newPassword', { min: 10, max: 200 });
    const owner = await getOwnerSettings(db);
    if (!(await verifyPassword(currentPassword, owner.password_hash))) {
      throw new ApiError(401, 'invalid_credentials', 'Current password is incorrect');
    }
    await db.prepare('UPDATE owner_settings SET password_hash = ?, updated_at = ? WHERE id = 1')
      .bind(await hashPassword(newPassword), nowIso()).run();
    await db.prepare('UPDATE sessions SET revoked_at = ? WHERE id != ? AND revoked_at IS NULL')
      .bind(nowIso(), session.id).run();
    return json(request, env, { ok: true });
  }

  if (method === 'GET' && path === '/api/dashboard') return handleDashboard(request, env);

  if (path === '/api/content' && method === 'GET') return handleListContent(request, env, url);
  if (path === '/api/content' && method === 'POST') {
    const item = await createContentItem(env, await readJson(request));
    return json(request, env, { item }, 201);
  }
  if ((match = path.match(/^\/api\/content\/([^/]+)\/(submit|approve|reject|cancel|schedule|publish-now)$/)) && method === 'POST') {
    return handleContentAction(request, env, decodeURIComponent(match[1]), match[2]);
  }
  if ((match = path.match(/^\/api\/content\/([^/]+)$/))) {
    const id = decodeURIComponent(match[1]);
    if (method === 'GET') return json(request, env, { item: mapContent(await getContentRow(env, id)) });
    if (method === 'PUT') return handleUpdateContent(request, env, id);
    if (method === 'DELETE') {
      const row = await getContentRow(env, id);
      if (!canTransition(row.status, 'delete')) {
        throw new ApiError(409, 'invalid_transition', `Content in status ${row.status} cannot be deleted`);
      }
      await db.prepare('DELETE FROM content_items WHERE id = ?').bind(id).run();
      return json(request, env, { ok: true, deleted: id });
    }
  }

  if (method === 'POST' && path === '/api/ai/generate') return handleAiGenerate(request, env);

  if (path === '/api/settings' && (method === 'GET' || method === 'PUT')) return handleSettings(request, env);
  if (method === 'POST' && path === '/api/settings/ai') return handleAiSettings(request, env);
  if (method === 'POST' && path === '/api/settings/ai/test') return json(request, env, await testAiConnection(env));

  if (method === 'POST' && path === '/api/autopilot/pause') return handleAutopilotToggle(request, env, true);
  if (method === 'POST' && path === '/api/autopilot/resume') return handleAutopilotToggle(request, env, false);

  if (method === 'GET' && path === '/api/meta/oauth/start') return handleMetaOAuthStart(request, env);
  if (method === 'GET' && path === '/api/meta/accounts') return handleMetaAccounts(request, env);
  if (method === 'POST' && path === '/api/meta/accounts/select') return handleMetaSelect(request, env);
  if (method === 'POST' && path === '/api/meta/disconnect') return handleMetaDisconnect(request, env);

  if (path === '/api/media' && method === 'GET') return handleListMedia(request, env, url);
  if (path === '/api/media' && method === 'POST') return handleCreateMedia(request, env);
  if (method === 'POST' && path === '/api/media/upload') return handleUploadMedia(request, env);
  if ((match = path.match(/^\/api\/media\/([^/]+)$/)) && method === 'DELETE') {
    const id = decodeURIComponent(match[1]);
    const row = await db.prepare('SELECT * FROM media_items WHERE id = ?').bind(id).first();
    if (!row) throw new ApiError(404, 'not_found', 'Media item not found');
    if (row.storage_key && env.MEDIA) await env.MEDIA.delete(row.storage_key);
    await db.prepare('DELETE FROM media_items WHERE id = ?').bind(id).run();
    return json(request, env, { ok: true, deleted: id });
  }

  if (method === 'GET' && path === '/api/analytics/summary') {
    const daysRaw = Number(url.searchParams.get('days') || 7);
    const days = Number.isInteger(daysRaw) ? Math.min(Math.max(daysRaw, 1), 90) : 7;
    return json(request, env, await getAnalyticsSummary(env, days, { live: url.searchParams.get('live') !== '0' }));
  }
  if (method === 'POST' && path === '/api/analytics/sync') {
    return json(request, env, await syncAnalytics(env));
  }

  if (method === 'GET' && path === '/api/comments') return handleComments(request, env, url);
  if ((match = path.match(/^\/api\/comments\/([^/]+)\/suggest-reply$/)) && method === 'POST') {
    const comment = await getCommentRow(env, decodeURIComponent(match[1]));
    const owner = await getOwnerSettings(db);
    const suggestion = await suggestCommentReply(env, {
      comment: comment.message, platform: comment.platform, brandVoice: owner?.brand_voice || '',
    });
    return json(request, env, { suggestion });
  }
  if ((match = path.match(/^\/api\/comments\/([^/]+)\/reply$/)) && method === 'POST') {
    const body = await readJson(request);
    const message = requireString(body, 'message', { max: 2000 });
    const comment = await getCommentRow(env, decodeURIComponent(match[1]));
    const account = await db
      .prepare('SELECT * FROM social_accounts WHERE platform = ? AND is_connected = 1 ORDER BY updated_at DESC LIMIT 1')
      .bind(comment.platform)
      .first();
    if (!account?.encrypted_token) {
      throw new ApiError(503, 'meta_not_connected', `No connected ${comment.platform} account to reply from`);
    }
    const token = await decryptSecret(env, account.encrypted_token);
    const result = await replyToComment(env, {
      platform: comment.platform, externalCommentId: comment.external_comment_id, token, message,
    });
    await db.prepare('UPDATE social_comments SET replied_at = ?, reply_text = ?, updated_at = ? WHERE id = ?')
      .bind(nowIso(), message, nowIso(), comment.id).run();
    return json(request, env, { ok: true, externalReplyId: result.externalReplyId });
  }

  if (method === 'GET' && path === '/api/notifications') return handleNotifications(request, env, url);
  if (method === 'POST' && path === '/api/notifications/read-all') {
    await db.prepare('UPDATE notifications SET is_read = 1, read_at = ? WHERE is_read = 0').bind(nowIso()).run();
    return json(request, env, { ok: true });
  }
  if ((match = path.match(/^\/api\/notifications\/([^/]+)\/read$/)) && method === 'POST') {
    const id = decodeURIComponent(match[1]);
    const result = await db.prepare('UPDATE notifications SET is_read = 1, read_at = ? WHERE id = ?')
      .bind(nowIso(), id).run();
    if (!result.meta || result.meta.changes !== 1) throw new ApiError(404, 'not_found', 'Notification not found');
    return json(request, env, { ok: true });
  }

  if (path === '/api/assistant/tasks' && method === 'GET') {
    const { limit, offset } = parseLimitOffset(url);
    const { results } = await db
      .prepare('SELECT * FROM agent_tasks ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .bind(limit, offset)
      .all();
    const items = (results || []).map(mapTask);
    return json(request, env, { items, tasks: items });
  }
  if (path === '/api/assistant/tasks' && method === 'POST') return handleAssistantTask(request, env);

  throw new ApiError(404, 'not_found', 'Route not found');
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (err) {
      if (!err.code) console.error('Unhandled error:', err);
      return errorResponse(request, env, err);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runScheduler(env).catch((err) => console.error('Scheduler failed:', err)),
    );
  },
};

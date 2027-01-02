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
  detectRepetition, generateCaptions, generateImage, generateLongFormPost,
  generateStrategyPlanText, getAiConfig, normalizeHashtags, rewritePost,
  suggestCommentReply, testAiConnection,
} from './ai/provider.js';
import {
  ensureAutonomousPlan, generatePlan, getKnowledge, normalizePostingTimes,
  saveKnowledge, strategyOverview,
} from './strategy/planner.js';
import {
  createSignedUrl, deleteFromSupabase, isSupabaseConfigured, mediaStoragePath,
  requireSupabase, slugify, supabaseConfig, uploadToSupabase,
  SIGNED_URL_PREVIEW_SECONDS, SIGNED_URL_PUBLISH_SECONDS,
} from './media/supabase.js';
import {
  buildOAuthUrl, exchangeCodeForToken, exchangeForLongLivedToken, fetchComments,
  fetchPages, replyToComment, requireMetaConfig,
} from './meta/meta.js';
import { getAnalyticsSummary, syncAnalytics } from './analytics/analytics.js';

// Facebook ONLY (owner decision). Instagram is excluded from every
// user-facing flow; legacy instagram values are stripped, never published to.
const PLATFORMS = ['facebook'];

// --- validation helpers -----------------------------------------------------

function validatePlatforms(value) {
  if (value === undefined || value === null) return [...PLATFORMS];
  if (!Array.isArray(value) || !value.length) {
    throw new ApiError(400, 'validation_error', 'platforms must be a non-empty array');
  }
  const requested = [...new Set(value.map((p) => String(p).toLowerCase()))];
  for (const platform of requested) {
    if (![...PLATFORMS, 'instagram', 'ig'].includes(platform)) {
      throw new ApiError(400, 'validation_error', `Unsupported platform: ${platform}`);
    }
  }
  // Strip legacy instagram: this app publishes to Facebook only.
  const platforms = requested.filter((platform) => PLATFORMS.includes(platform));
  if (!platforms.length) {
    throw new ApiError(400, 'validation_error', 'Autopilot publishes to Facebook only; platforms must include "facebook"');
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

const MEDIA_REQUIREMENTS = ['none', 'image', 'video'];

function validateMediaRequirement(value, fallback = 'none') {
  if (value === undefined || value === null || value === '') return fallback;
  const v = String(value).toLowerCase();
  if (!MEDIA_REQUIREMENTS.includes(v)) {
    throw new ApiError(400, 'validation_error', `mediaRequirement must be one of: ${MEDIA_REQUIREMENTS.join(', ')}`);
  }
  return v;
}

function deriveMediaStatus(requirement, { imageUrl, videoUrl, mediaId }) {
  if (requirement === 'video' && !videoUrl && !mediaId) return 'waiting_for_video';
  if (requirement === 'image' && !imageUrl && !mediaId) return 'waiting_for_image';
  return 'ready';
}


/** Validate a Media Library attachment: must exist and match requirement. */
async function validateAttachedMedia(env, mediaId, mediaRequirement) {
  if (!mediaId) return null;
  const row = await env.DB.prepare('SELECT * FROM media_items WHERE id = ?').bind(String(mediaId)).first();
  if (!row) throw new ApiError(400, 'validation_error', 'Selected media was not found in your Media Library. Choose another item.');
  if ((row.upload_status && row.upload_status !== 'ready') || row.generation_status === 'failed') {
    throw new ApiError(400, 'validation_error', 'Selected media is not ready. Replace or choose another item in the Media Library.');
  }
  if (mediaRequirement === 'video' && row.media_type !== 'video') {
    throw new ApiError(400, 'validation_error', 'This post requires a video — choose a video from your Media Library or upload your own.');
  }
  if (mediaRequirement === 'image' && row.media_type !== 'image') {
    throw new ApiError(400, 'validation_error', 'This post requires an image — choose an image from your Media Library.');
  }
  return row;
}

async function notifyVideoRequired(db, item) {
  await notify(db, {
    type: 'video_required',
    title: 'Video required',
    message: `Video required: upload a video for "${item.title || item.topic || 'Untitled post'}". It cannot publish until you supply the video.`,
    contentId: item.id,
  });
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
  const mediaRequirement = validateMediaRequirement(input.mediaRequirement);
  const mediaId = input.mediaId ? String(input.mediaId) : null;
  await validateAttachedMedia(env, mediaId, mediaRequirement);
  const mediaStatus = deriveMediaStatus(mediaRequirement, { imageUrl, videoUrl, mediaId });
  const { classification, reasons } = classifyContent({ category, caption, topic, title }, modes);

  const id = newId('cnt');
  const createdAt = nowIso();
  const status = forceStatus || 'DRAFT';
  await db
    .prepare(
      `INSERT INTO content_items
         (id, title, topic, category, platforms_json, caption, hashtags_json, image_url, video_url,
          media_id, media_requirement, media_status,
          status, scheduled_at, classification, classification_reason, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id, title, topic, category, JSON.stringify(platforms), caption, JSON.stringify(hashtags),
      imageUrl, videoUrl, mediaId, mediaRequirement, mediaStatus,
      status, scheduledAt, classification, reasons.join('; '),
      idempotencyKey({ id, platforms, scheduledAt, createdAt }), createdAt, createdAt,
    )
    .run();
  await logEvent(db, {
    event: 'content.created',
    message: `Created ${classification} draft "${title || topic || id}" (${status})`,
    contentId: id,
    metadata: { actor, category, platforms },
  });
  if (input.contentFormat) {
    try {
      await db.prepare(
      `UPDATE content_items SET content_format = ?, target_word_min = ?,
         target_word_max = ?, word_count = ?, quality_score = ? WHERE id = ?`,
    ).bind(input.contentFormat, input.targetWordMin ?? null, input.targetWordMax ?? null,
        input.wordCount ?? null, input.qualityScore ?? null, id).run();
    } catch { /* pre-migration database: metadata is optional */ }
  }
  const row = await db.prepare('SELECT * FROM content_items WHERE id = ?').bind(id).first();
  const created = mapContent(row);
  if (created.mediaStatus === 'waiting_for_video') await notifyVideoRequired(db, created);
  return created;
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

function settingsView(row, aiConfig, env = {}) {
  const extra = parseJson(row?.settings_json, {});
  return {
    username: row?.username || null,
    timezone: row?.timezone || 'Africa/Lagos',
    autopilotEnabled: row ? row.autopilot_enabled !== 0 : true,
    autopilotPaused: row ? row.autopilot_paused === 1 : false,
    brandVoice: row?.brand_voice || '',
    mediaStorage: {
      provider: 'supabase',
      configured: isSupabaseConfigured(env),
      bucket: supabaseConfig(env).bucket,
      bucketPublic: supabaseConfig(env).bucketPublic,
    },
    defaultPlatforms: [...PLATFORMS],
    autonomousEnabled: extra.autonomousEnabled === true,
    postingTimes: normalizePostingTimes(extra.postingTimes),
    ai: {
      // Text generation is Groq-only; key lives in the GROQ_API_KEY Worker
      // secret and is never returned here — only presence + model.
      provider: 'groq',
      baseUrl: aiConfig.baseUrl,
      model: aiConfig.model,
      configured: Boolean(aiConfig.groqConfigured),
      hasApiKey: Boolean(aiConfig.groqConfigured),
      keySource: aiConfig.groqConfigured ? 'secret' : null,
      imageBaseUrl: aiConfig.imageBaseUrl || '',
      imageModel: aiConfig.imageModel || '',
      imageConfigured: Boolean(aiConfig.imageApiKey && aiConfig.imageBaseUrl && aiConfig.imageModel),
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
  const { results: accounts } = await db.prepare("SELECT * FROM social_accounts WHERE platform = 'facebook'").all();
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
    aiConfigured: Boolean(aiConfig.groqConfigured),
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
    caption: optionalString(body, 'caption', 16_000) ?? current.caption,
    platforms: validatePlatforms(body.platforms !== undefined ? body.platforms : current.platforms),
    hashtags: body.hashtags !== undefined ? normalizeHashtags(body.hashtags) : current.hashtags,
    imageUrl: body.imageUrl !== undefined ? validateOptionalUrl(body.imageUrl, 'imageUrl') : current.imageUrl,
    videoUrl: body.videoUrl !== undefined ? validateOptionalUrl(body.videoUrl, 'videoUrl') : current.videoUrl,
    scheduledAt: body.scheduledAt !== undefined ? validateOptionalDate(body.scheduledAt, 'scheduledAt') : current.scheduledAt,
    mediaRequirement: validateMediaRequirement(body.mediaRequirement, current.mediaRequirement || 'none'),
    mediaId: body.mediaId !== undefined ? (body.mediaId ? String(body.mediaId) : null) : current.mediaId,
  };
  await validateAttachedMedia(env, merged.mediaId, merged.mediaRequirement);
  merged.mediaStatus = deriveMediaStatus(merged.mediaRequirement, merged);
  const modes = await getCategoryModes(env.DB);
  if (!(merged.category in modes)) throw new ApiError(400, 'validation_error', `Unknown category: ${merged.category}`);
  const { classification, reasons } = classifyContent(merged, modes);
  // Any edit sends the item back to DRAFT and clears approval: approved text
  // must be exactly the text that publishes.
  await env.DB
    .prepare(
      `UPDATE content_items SET title = ?, topic = ?, category = ?, platforms_json = ?, caption = ?,
         hashtags_json = ?, image_url = ?, video_url = ?, media_id = ?, media_requirement = ?,
         media_status = ?, scheduled_at = ?, classification = ?,
         classification_reason = ?, status = 'DRAFT', approved_at = NULL, approved_by = NULL,
         error = NULL, retry_count = 0, next_retry_at = NULL, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      merged.title, merged.topic, merged.category, JSON.stringify(merged.platforms), merged.caption,
      JSON.stringify(merged.hashtags), merged.imageUrl, merged.videoUrl, merged.mediaId,
      merged.mediaRequirement, merged.mediaStatus, merged.scheduledAt,
      classification, reasons.join('; '), nowIso(), id,
    )
    .run();
  const updated = await getContentRow(env, id);
  const updatedItem = mapContent(updated);
  if (updatedItem.mediaStatus === 'waiting_for_video' && current.mediaStatus !== 'waiting_for_video') {
    await notifyVideoRequired(env.DB, updatedItem);
  }
  return json(request, env, { item: updatedItem });
}

async function handleContentAction(request, env, id, action) {
  const body = request.method === 'POST' ? await readJson(request).catch(() => ({})) : {};
  const row = await getContentRow(env, id);
  const item = mapContent(row);
  const db = env.DB;

  if (action === 'publish-now' || action === 'approve') {
    if (item.waitingForVideo) {
      throw new ApiError(409, 'video_required',
        'VIDEO REQUIRED: upload your video for this post before it can be approved or published. Autopilot never generates videos.');
    }
  }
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
    } else if (row.status === 'FAILED') {
      // Explicit manual retry: clear backoff/attempts so publish-now works
      // even after automatic retries are exhausted.
      await db
        .prepare("UPDATE content_items SET status = 'APPROVED', retry_count = 0, next_retry_at = NULL, error = NULL, updated_at = ? WHERE id = ?")
        .bind(nowIso(), id)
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
    format: optionalString(body, 'format', 50),
    contentType: optionalString(body, 'contentType', 50),
    knowledge: await getKnowledge(env.DB).catch(() => null),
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
        contentFormat: draft.format, wordCount: draft.wordCount,
        qualityScore: draft.quality?.score,
        targetWordMin: draft.quality?.target?.minWords,
        targetWordMax: draft.quality?.target?.maxWords,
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
    return json(request, env, { ...settingsView(owner, await getAiConfig(env), env), categories: categories || [] });
  }
  const body = await readJson(request);
  const owner = await getOwnerSettings(env.DB);
  const extra = parseJson(owner?.settings_json, {});
  if (body.defaultPlatforms !== undefined) extra.defaultPlatforms = validatePlatforms(body.defaultPlatforms);
  if (body.autonomousEnabled !== undefined) extra.autonomousEnabled = body.autonomousEnabled === true;
  if (body.postingTimes !== undefined) {
    if (!body.postingTimes || typeof body.postingTimes !== 'object' || Array.isArray(body.postingTimes)) {
      throw new ApiError(400, 'validation_error', 'postingTimes must be an object like {morning:"08:00",afternoon:"13:00",night:"19:00"}');
    }
    for (const slot of ['morning', 'afternoon', 'night']) {
      const t = body.postingTimes[slot];
      if (t !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(t))) {
        throw new ApiError(400, 'validation_error', `postingTimes.${slot} must be HH:MM (24-hour)`);
      }
    }
    extra.postingTimes = normalizePostingTimes({ ...normalizePostingTimes(extra.postingTimes), ...body.postingTimes });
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
  return json(request, env, settingsView(updated, await getAiConfig(env), env));
}

async function handleAiSettings(request, env) {
  const body = await readJson(request);
  const current = await env.DB.prepare('SELECT * FROM ai_provider_config WHERE id = 1').first();
  let encryptedKey = current?.encrypted_api_key || null;
  if (body.apiKey !== undefined) {
    if (body.apiKey === null || body.apiKey === '') encryptedKey = null;
    else encryptedKey = await encryptSecret(env, requireString(body, 'apiKey', { max: 500 }));
  }
  const baseUrl = (optionalString(body, 'baseUrl', 500) ?? current?.base_url ?? '').replace(/\/+$/, '');
  validateOptionalUrl(baseUrl, 'baseUrl');
  await env.DB
    .prepare(
      `UPDATE ai_provider_config SET provider = ?, base_url = ?, model = ?, image_model = ?,
         encrypted_api_key = ?, updated_at = ? WHERE id = 1`,
    )
    .bind(
      optionalString(body, 'provider', 100) ?? current?.provider ?? 'image-provider',
      baseUrl,
      optionalString(body, 'model', 200) ?? current?.model ?? '',
      optionalString(body, 'imageModel', 200) ?? current?.image_model ?? '',
      encryptedKey,
      nowIso(),
    )
    .run();
  const owner = await getOwnerSettings(env.DB);
  return json(request, env, settingsView(owner, await getAiConfig(env), env));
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
          JSON.stringify({ pendingSelection: true }),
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
  const { results } = await env.DB
    .prepare("SELECT * FROM social_accounts WHERE platform = 'facebook' ORDER BY created_at")
    .all();
  const accounts = (results || []).map(mapAccount);
  return json(request, env, {
    accounts,
    pendingPages: accounts.filter((a) => !a.connected),
    facebook: accounts.find((a) => a.connected) || null,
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

  await env.DB.prepare("UPDATE social_accounts SET is_connected = 0, updated_at = ? WHERE platform = 'facebook'")
    .bind(nowIso()).run();
  await env.DB.prepare('UPDATE social_accounts SET is_connected = 1, updated_at = ? WHERE id = ?')
    .bind(nowIso(), page.id).run();

  await logEvent(env.DB, {
    event: 'meta.account_selected',
    message: `Facebook Page ${page.name || pageId} selected`,
  });
  await notify(env.DB, {
    type: 'account_connected', title: 'Meta account connected',
    message: `Facebook Page "${page.name || pageId}" is connected.`,
  });
  return json(request, env, {
    facebook: { pageId, name: page.name, connected: true },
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

// --- media library (Supabase Storage; images may be AI-generated, videos
// are ALWAYS supplied by the owner and are never generated) ----------------

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024; // Cloudflare request-body ceiling; see docs

function inferMediaType(urlOrName, declared, mimeType) {
  if (declared === 'image' || declared === 'video') return declared;
  if (String(mimeType || '').startsWith('video/')) return 'video';
  if (String(mimeType || '').startsWith('image/')) return 'image';
  return /\.(mp4|mov|webm|m4v)(\?|#|$)/i.test(urlOrName || '') ? 'video' : 'image';
}

async function mediaUsage(env, row) {
  const { results } = await env.DB
    .prepare(
      `SELECT id, title, topic, status FROM content_items
       WHERE media_id = ? OR (? IS NOT NULL AND (image_url = ? OR video_url = ?))
       ORDER BY created_at DESC LIMIT 10`,
    )
    .bind(row.id, row.url, row.url, row.url)
    .all();
  return (results || []).map((r) => ({ id: r.id, title: r.title || r.topic || 'Untitled post', status: r.status }));
}

async function presentMedia(env, row, { sign = true } = {}) {
  const item = mapMedia(row);
  item.usedBy = await mediaUsage(env, row);
  item.previewUrl = item.url || null;
  if (sign && row.storage_path && isSupabaseConfigured(env)) {
    try {
      const signed = await createSignedUrl(env, row.storage_path, SIGNED_URL_PREVIEW_SECONDS);
      item.previewUrl = signed.url;
      item.previewExpiresIn = signed.expiresIn;
    } catch {
      item.previewUrl = item.url || null; // listing must not fail on signing
    }
  }
  return item;
}

async function handleListMedia(request, env, url) {
  const { limit, offset } = parseLimitOffset(url, 100, 200);
  const where = [];
  const binds = [];
  const filter = url.searchParams.get('filter');
  if (filter === 'generated') { where.push("source = 'generated' AND media_type = 'image'"); }
  else if (filter === 'uploaded-images') { where.push("source = 'upload' AND media_type = 'image'"); }
  else if (filter === 'videos') { where.push("media_type = 'video'"); }
  else if (filter === 'images') { where.push("media_type = 'image'"); }
  const q = url.searchParams.get('q');
  if (q) { where.push('(filename LIKE ? OR generation_prompt LIKE ?)'); binds.push(`%${q}%`, `%${q}%`); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { results } = await env.DB
    .prepare(`SELECT * FROM media_items ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .bind(...binds, limit, offset)
    .all();
  const items = [];
  for (const row of results || []) items.push(await presentMedia(env, row));
  return json(request, env, {
    items, media: items,
    storage: { provider: 'supabase', configured: isSupabaseConfigured(env), bucket: supabaseConfig(env).bucket },
  });
}

async function insertMediaRow(env, fields) {
  const id = fields.id || newId('med');
  const now = nowIso();
  await env.DB
    .prepare(
      `INSERT INTO media_items
         (id, filename, url, storage_key, mime_type, media_type, size_bytes, source,
          storage_provider, storage_bucket, storage_path, upload_status, generation_status,
          generation_prompt, post_id, campaign_id, width, height, duration_seconds, error,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id, fields.filename || '', fields.url || null, fields.storagePath || null,
      fields.mimeType || null, fields.mediaType, fields.sizeBytes ?? null, fields.source,
      fields.storageProvider || 'url', fields.storageBucket || null, fields.storagePath || null,
      fields.uploadStatus || 'ready', fields.generationStatus || null,
      fields.generationPrompt || null, fields.postId || null, fields.campaignId || null,
      fields.width ?? null, fields.height ?? null, fields.durationSeconds ?? null,
      fields.error || null, now, now,
    )
    .run();
  return env.DB.prepare('SELECT * FROM media_items WHERE id = ?').bind(id).first();
}

/** Attach a media row to a post; clears waiting state; returns updated post. */
async function attachMediaToPost(env, postId, mediaRow) {
  const post = await getContentRow(env, postId);
  const signed = mediaRow.storage_path && isSupabaseConfigured(env)
    ? (await createSignedUrl(env, mediaRow.storage_path, SIGNED_URL_PUBLISH_SECONDS)).url
    : mediaRow.url;
  const isVideo = mediaRow.media_type === 'video';
  const imageUrl = isVideo ? post.image_url : signed;
  const videoUrl = isVideo ? signed : post.video_url;
  const mediaStatus = deriveMediaStatus(post.media_requirement || 'none', {
    imageUrl, videoUrl, mediaId: mediaRow.id,
  });
  await env.DB
    .prepare(
      `UPDATE content_items SET media_id = ?, image_url = ?, video_url = ?, media_status = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(mediaRow.id, imageUrl, videoUrl, mediaStatus, nowIso(), postId)
    .run();
  await env.DB.prepare('UPDATE media_items SET post_id = ?, updated_at = ? WHERE id = ?')
    .bind(postId, nowIso(), mediaRow.id).run();
  return mapContent(await getContentRow(env, postId));
}

async function handleCreateMedia(request, env) {
  const body = await readJson(request);
  const url = validateOptionalUrl(requireString(body, 'url', { max: 2000 }), 'url');
  const mediaType = inferMediaType(url, optionalString(body, 'mediaType', 20) || optionalString(body, 'type', 20));
  const row = await insertMediaRow(env, {
    filename: optionalString(body, 'filename', 300) || '',
    url, mimeType: optionalString(body, 'mimeType', 100) || null,
    mediaType, source: 'url', storageProvider: 'url',
    postId: optionalString(body, 'postId', 100) || null,
  });
  let post = null;
  if (row.post_id) post = await attachMediaToPost(env, row.post_id, row);
  return json(request, env, { item: await presentMedia(env, row), post }, 201);
}

function validateUploadFile(file) {
  if (!file || typeof file === 'string') {
    throw new ApiError(400, 'validation_error', 'A multipart form field named "file" is required');
  }
  const mediaType = inferMediaType(file.name, null, file.type);
  const mime = String(file.type || '');
  if (mediaType === 'video' && mime && !mime.startsWith('video/')) {
    throw new ApiError(400, 'validation_error', 'That file does not look like a video');
  }
  if (mediaType === 'image' && mime && !mime.startsWith('image/')) {
    throw new ApiError(400, 'validation_error', 'That file does not look like an image');
  }
  const max = mediaType === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  if (file.size && file.size > max) {
    throw new ApiError(413, 'file_too_large',
      `${mediaType === 'video' ? 'Videos' : 'Images'} uploaded through the Worker must be under ${Math.round(max / 1024 / 1024)} MB. Compress the file and try again.`);
  }
  return mediaType;
}

async function storeUploadedFile(env, file, { postId = null, campaignId = null, replaceRow = null } = {}) {
  requireSupabase(env); // honest 503 before reading the body into storage
  const mediaType = validateUploadFile(file);
  const id = replaceRow?.id || newId('med');
  const path = replaceRow?.storage_path || mediaStoragePath({
    mediaType, source: 'upload', filename: file.name, mimeType: file.type, campaignId, id: crypto.randomUUID(),
  });
  try {
    await uploadToSupabase(env, {
      path,
      body: await file.arrayBuffer(),
      contentType: file.type || 'application/octet-stream',
    });
  } catch (err) {
    // Record the failure so the owner can retry (Replace) instead of a
    // silent partial upload; the object was not stored.
    if (!replaceRow) {
      await insertMediaRow(env, {
        id, filename: file.name || '', mediaType, source: 'upload',
        mimeType: file.type || null, sizeBytes: file.size ?? null,
        storageProvider: 'supabase', storageBucket: supabaseConfig(env).bucket,
        uploadStatus: 'failed', error: err.message, postId, campaignId,
      }).catch(() => {});
    } else {
      await env.DB.prepare('UPDATE media_items SET upload_status = ?, error = ?, updated_at = ? WHERE id = ?')
        .bind('failed', err.message, nowIso(), replaceRow.id).run().catch(() => {});
    }
    err.mediaId = id;
    throw err;
  }
  const signed = await createSignedUrl(env, path, SIGNED_URL_PUBLISH_SECONDS).catch(() => ({ url: null }));
  if (replaceRow) {
    await env.DB
      .prepare(
        `UPDATE media_items SET filename = ?, url = ?, storage_key = ?, mime_type = ?, media_type = ?,
           size_bytes = ?, storage_provider = 'supabase', storage_bucket = ?, storage_path = ?,
           upload_status = 'ready', error = NULL, updated_at = ? WHERE id = ?`,
      )
      .bind(file.name || replaceRow.filename, signed.url, path, file.type || null, mediaType,
        file.size ?? null, supabaseConfig(env).bucket, path, nowIso(), replaceRow.id)
      .run();
    const row = await env.DB.prepare('SELECT * FROM media_items WHERE id = ?').bind(replaceRow.id).first();
    // Refresh posts that reference this media so previews/publishing use it.
    const { results: users } = await env.DB
      .prepare('SELECT id FROM content_items WHERE media_id = ?').bind(row.id).all();
    for (const u of users || []) await attachMediaToPost(env, u.id, row);
    return row;
  }
  return insertMediaRow(env, {
    id, filename: file.name || '', url: signed.url, mimeType: file.type || null,
    mediaType, sizeBytes: file.size ?? null, source: 'upload',
    storageProvider: 'supabase', storageBucket: supabaseConfig(env).bucket,
    storagePath: path, uploadStatus: 'ready', postId, campaignId,
  });
}

async function handleUploadMedia(request, env) {
  requireSupabase(env);
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  const postId = form?.get('postId') ? String(form.get('postId')) : null;
  const campaignId = form?.get('campaignId') ? String(form.get('campaignId')) : null;
  if (postId) await getContentRow(env, postId); // 404 before storing anything
  const row = await storeUploadedFile(env, file, { postId, campaignId });
  let post = null;
  if (postId) post = await attachMediaToPost(env, postId, row);
  await logEvent(env.DB, { event: 'media.uploaded', message: `Uploaded ${row.media_type} "${row.filename}"`, contentId: postId });
  return json(request, env, { item: await presentMedia(env, row), post }, 201);
}

async function handleGenerateImage(request, env) {
  // IMAGES ONLY. There is deliberately no video-generation path anywhere.
  const body = await readJson(request);
  const prompt = requireString(body, 'prompt', { max: 2000 });
  const postId = optionalString(body, 'postId', 100) || null;
  const campaignId = optionalString(body, 'campaignId', 100) || null;
  if (postId) await getContentRow(env, postId);
  requireSupabase(env); // 503 media_storage_not_configured before spending AI credits
  const id = newId('med');
  let generated;
  try {
    generated = await generateImage(env, { prompt, size: optionalString(body, 'size', 20) || '1024x1024' });
  } catch (err) {
    await insertMediaRow(env, {
      id, filename: `${slugify(prompt, 'generated-image')}.png`, mediaType: 'image',
      source: 'generated', storageProvider: 'supabase', storageBucket: supabaseConfig(env).bucket,
      uploadStatus: 'failed', generationStatus: 'failed', generationPrompt: prompt,
      error: err.message, postId, campaignId,
    }).catch(() => {});
    throw err;
  }
  const filename = `${slugify(prompt, 'generated-image')}.png`;
  const path = mediaStoragePath({
    mediaType: 'image', source: 'generated', filename, mimeType: generated.mimeType,
    campaignId, id: crypto.randomUUID(),
  });
  try {
    await uploadToSupabase(env, { path, body: generated.bytes, contentType: generated.mimeType });
  } catch (err) {
    await insertMediaRow(env, {
      id, filename, mediaType: 'image', source: 'generated', mimeType: generated.mimeType,
      sizeBytes: generated.bytes.length, storageProvider: 'supabase',
      storageBucket: supabaseConfig(env).bucket, uploadStatus: 'failed',
      generationStatus: 'ready', generationPrompt: prompt, error: err.message, postId, campaignId,
    }).catch(() => {});
    throw err;
  }
  const signed = await createSignedUrl(env, path, SIGNED_URL_PUBLISH_SECONDS).catch(() => ({ url: null }));
  const row = await insertMediaRow(env, {
    id, filename, url: signed.url, mimeType: generated.mimeType, mediaType: 'image',
    sizeBytes: generated.bytes.length, source: 'generated', storageProvider: 'supabase',
    storageBucket: supabaseConfig(env).bucket, storagePath: path,
    uploadStatus: 'ready', generationStatus: 'ready', generationPrompt: prompt, postId, campaignId,
  });
  let post = null;
  if (postId) post = await attachMediaToPost(env, postId, row);
  await logEvent(env.DB, { event: 'media.image_generated', message: `Generated image "${filename}"`, contentId: postId });
  return json(request, env, { item: await presentMedia(env, row), post, model: generated.model }, 201);
}

async function getMediaRow(env, id) {
  const row = await env.DB.prepare('SELECT * FROM media_items WHERE id = ?').bind(id).first();
  if (!row) throw new ApiError(404, 'not_found', 'Media item not found');
  return row;
}

async function handleMediaUrl(request, env, id, url) {
  const row = await getMediaRow(env, id);
  const raw = Number(url.searchParams.get('expiresIn'));
  const expiresIn = Number.isFinite(raw) && raw > 0
    ? Math.min(Math.floor(raw), SIGNED_URL_PUBLISH_SECONDS)
    : SIGNED_URL_PREVIEW_SECONDS;
  if (row.storage_path) {
    const signed = await createSignedUrl(env, row.storage_path, expiresIn);
    return json(request, env, { url: signed.url, expiresIn: signed.expiresIn, public: signed.public });
  }
  if (row.url) return json(request, env, { url: row.url, expiresIn: null, public: true });
  throw new ApiError(404, 'not_found', 'This media item has no stored file yet (upload may have failed)');
}

async function handleReplaceMedia(request, env, id) {
  const row = await getMediaRow(env, id);
  requireSupabase(env);
  const form = await request.formData().catch(() => null);
  const updated = await storeUploadedFile(env, form?.get('file'), { replaceRow: row });
  return json(request, env, { item: await presentMedia(env, updated) });
}

async function handleDeleteMedia(request, env, id) {
  const row = await getMediaRow(env, id);
  if (row.storage_path && isSupabaseConfigured(env)) {
    await deleteFromSupabase(env, row.storage_path);
  }
  // Detach from posts; a VIDEO REQUIRED post goes back to waiting.
  const { results: users } = await env.DB
    .prepare('SELECT * FROM content_items WHERE media_id = ?').bind(id).all();
  for (const post of users || []) {
    const imageUrl = row.media_type === 'image' ? null : post.image_url;
    const videoUrl = row.media_type === 'video' ? null : post.video_url;
    const mediaStatus = deriveMediaStatus(post.media_requirement || 'none', { imageUrl, videoUrl, mediaId: null });
    await env.DB
      .prepare('UPDATE content_items SET media_id = NULL, image_url = ?, video_url = ?, media_status = ?, updated_at = ? WHERE id = ?')
      .bind(imageUrl, videoUrl, mediaStatus, nowIso(), post.id).run();
    if (mediaStatus === 'waiting_for_video') await notifyVideoRequired(env.DB, mapContent(post));
  }
  await env.DB.prepare('DELETE FROM media_items WHERE id = ?').bind(id).run();
  return json(request, env, { ok: true, deleted: id });
}

async function handleAttachMedia(request, env, contentId) {
  const body = await readJson(request);
  const mediaId = requireString(body, 'mediaId', { max: 100 });
  const row = await getMediaRow(env, mediaId);
  const post = await attachMediaToPost(env, contentId, row);
  return json(request, env, { item: await presentMedia(env, row), post });
}

async function handleComments(request, env, url) {
  const { limit, offset } = parseLimitOffset(url);
  let source = 'stored';
  let syncError = null;
  const { results: accounts } = await env.DB
    .prepare("SELECT * FROM social_accounts WHERE is_connected = 1 AND platform = 'facebook'")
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
  const { results } = await env.DB
    .prepare(
      `SELECT * FROM social_comments WHERE platform = 'facebook'
       ORDER BY COALESCE(commented_at, created_at) DESC LIMIT ? OFFSET ?`,
    )
    .bind(limit, offset)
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
      for (const platform of ['facebook']) {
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
      const needsVideo = /\b(video|reel|clip|footage)\b/i.test(instruction);
      const topicMatch = instruction.match(/\b(?:about|on|for)\s+(.+?)(?:\.|$)/i);
      const topic = topicMatch ? topicMatch[1].trim().slice(0, 300) : '';
      const category = promotional ? 'promotion' : 'ai-education';
      const owner = await getOwnerSettings(env.DB);
      const drafts = await generateCaptions(env, {
        topic, category, count,
        brandVoice: owner?.brand_voice || '',
        avoidCaptions: await recentCaptions(env),
        knowledge: await getKnowledge(env.DB).catch(() => null),
      });
      const created = [];
      for (const draft of drafts) {
        // Promotional drafts are forced into PENDING_APPROVAL; routine drafts
        // stay DRAFT for review. The assistant never publishes directly.
        created.push(await createContentItem(env, {
          title: draft.title, topic, category, caption: draft.caption, hashtags: draft.hashtags,
          mediaRequirement: needsVideo ? 'video' : 'none',
          contentFormat: draft.format, wordCount: draft.wordCount,
          qualityScore: draft.quality?.score,
          targetWordMin: draft.quality?.target?.minWords,
          targetWordMax: draft.quality?.target?.maxWords,
        }, { forceStatus: promotional ? 'PENDING_APPROVAL' : 'DRAFT', actor: 'assistant' }));
      }
      resultText = (promotional
        ? `Prepared ${created.length} promotional draft(s). They are pending your approval and will not publish without it.`
        : `Prepared ${created.length} draft(s) for your review. Nothing has been published.`)
        + (needsVideo ? ' VIDEO REQUIRED: please upload your video for each post — Autopilot never generates videos, and they cannot publish until you supply one.' : '');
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


// --- AI strategy (autonomous content strategist) ----------------------------

/** Generate a branded image, store it in Supabase and attach it to a post. */
async function generateImageForPost(env, postId, prompt) {
  requireSupabase(env);
  const generated = await generateImage(env, { prompt, size: '1024x1024' });
  const filename = `${slugify(prompt, 'generated-image')}.png`;
  const path = mediaStoragePath({
    mediaType: 'image', source: 'generated', filename, mimeType: generated.mimeType,
    id: crypto.randomUUID(),
  });
  await uploadToSupabase(env, { path, body: generated.bytes, contentType: generated.mimeType });
  const signed = await createSignedUrl(env, path, SIGNED_URL_PUBLISH_SECONDS).catch(() => ({ url: null }));
  const row = await insertMediaRow(env, {
    filename, url: signed.url, mimeType: generated.mimeType, mediaType: 'image',
    sizeBytes: generated.bytes.length, source: 'generated', storageProvider: 'supabase',
    storageBucket: supabaseConfig(env).bucket, storagePath: path,
    uploadStatus: 'ready', generationStatus: 'ready', generationPrompt: prompt, postId,
  });
  await attachMediaToPost(env, postId, row);
  return row;
}

function strategyDeps() {
  return {
    createContentItem,
    generatePlanText: generateStrategyPlanText,
    generatePost: generateLongFormPost,
    rewritePost,
    generateImageForPost,
    aiConfigured: async (env) => Boolean((await getAiConfig(env)).groqConfigured),
    imageConfigured: async (env) => {
      const config = await getAiConfig(env);
      return Boolean(config.imageApiKey && config.imageBaseUrl && config.imageModel && isSupabaseConfigured(env));
    },
  };
}

async function handleStrategyKnowledge(request, env) {
  if (request.method === 'GET') {
    return json(request, env, { knowledge: await getKnowledge(env.DB) });
  }
  const body = await readJson(request);
  const input = {};
  for (const field of ['businessDescription', 'goals', 'projects', 'productsServices',
    'targetAudience', 'links', 'materialsText', 'brandVoiceNotes']) {
    const v = optionalString(body, field, 20000);
    if (v !== undefined) input[field] = v;
  }
  const knowledge = await saveKnowledge(env.DB, input);
  await logEvent(env.DB, { event: 'strategy.knowledge_saved', message: 'AI knowledge profile updated' });
  return json(request, env, { knowledge });
}

async function handleStrategyPlan(request, env, url) {
  const overview = await strategyOverview(env);
  const aiConfig = await getAiConfig(env);
  return json(request, env, {
    ...overview,
    aiConfigured: Boolean(aiConfig.groqConfigured),
    imageConfigured: Boolean(aiConfig.imageApiKey && aiConfig.imageBaseUrl && aiConfig.imageModel && isSupabaseConfigured(env)),
  });
}

async function handleStrategyGenerate(request, env) {
  const body = await readJson(request).catch(() => ({}));
  const daysRaw = Number(body.days ?? 3);
  const days = Number.isInteger(daysRaw) ? Math.min(Math.max(daysRaw, 1), 14) : 3;
  const result = await generatePlan(env, strategyDeps(), { days });
  return json(request, env, result, 201);
}

// --- router -----------------------------------------------------------------

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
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
  if (method === 'POST' && path === '/api/media/generate-image') return handleGenerateImage(request, env);
  if ((match = path.match(/^\/api\/media\/([^/]+)\/url$/)) && method === 'GET') {
    return handleMediaUrl(request, env, decodeURIComponent(match[1]), url);
  }
  if ((match = path.match(/^\/api\/media\/([^/]+)\/replace$/)) && method === 'POST') {
    return handleReplaceMedia(request, env, decodeURIComponent(match[1]));
  }
  if ((match = path.match(/^\/api\/media\/([^/]+)$/)) && method === 'DELETE') {
    return handleDeleteMedia(request, env, decodeURIComponent(match[1]));
  }
  if ((match = path.match(/^\/api\/content\/([^/]+)\/attach-media$/)) && method === 'POST') {
    return handleAttachMedia(request, env, decodeURIComponent(match[1]));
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

  if (path === '/api/strategy/knowledge' && (method === 'GET' || method === 'PUT')) {
    return handleStrategyKnowledge(request, env);
  }
  if (method === 'GET' && path === '/api/strategy/plan') return handleStrategyPlan(request, env, url);
  if (method === 'POST' && path === '/api/strategy/plan/generate') return handleStrategyGenerate(request, env);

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
    ctx.waitUntil((async () => {
      // Keep today + tomorrow planned (idempotent; skips when autonomous
      // mode is off, paused, or AI/knowledge is unconfigured), then publish
      // everything due. Emergency pause stops both planning and publishing.
      const plan = await ensureAutonomousPlan(env, strategyDeps())
        .catch((err) => ({ skipped: 'plan_failed', error: err.message }));
      if (plan.planned) console.log(`Strategy planner created ${plan.planned} planned post(s)`);
      await runScheduler(env);
    })().catch((err) => console.error('Scheduler failed:', err)));
  },
};

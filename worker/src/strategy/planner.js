// Autonomous AI content strategist.
//
// The planner studies the owner's knowledge profile, recent published and
// scheduled Facebook content and any stored analytics snapshots, asks the
// configured AI provider for a connected multi-day plan (morning introduce /
// afternoon apply / night example-or-discussion), and turns each slot into a
// real content item through the existing create path. Hybrid approval is
// never bypassed: promotional / pricing / sensitive items land in
// PENDING_APPROVAL, routine educational items are SCHEDULED for their slot.
// Images may be auto-generated when an image model is configured; videos are
// always owner-supplied (VIDEO REQUIRED). Nothing here fabricates content:
// with no AI provider configured the planner refuses with ai_not_configured.
//
// Duplicate prevention: content_plan_slots has UNIQUE(plan_date, slot) and
// each slot row is claimed with INSERT ... ON CONFLICT DO NOTHING before any
// content is created, so cron restarts and overlapping runs cannot create a
// second post for a slot. Times are stored in UTC; plan_date and the three
// daily posting times are Africa/Lagos wall-clock times.

import { getCategoryModes, getOwnerSettings, logEvent, newId, notify, nowIso, parseJson } from '../db.js';
import { ApiError } from '../http.js';
import { detectRepetition, normalizeHashtags } from '../ai/provider.js';
import {
  CONTENT_FORMATS, FORMAT_IDS, buildWritingSystemPrompt, enforceDailyFormatMix,
  evaluatePostQuality, formatTarget, normalizeFormat, sanitizeCaptionText,
} from '../ai/writing.js';
export { CONTENT_FORMATS, FORMAT_IDS };

export const SLOTS = ['morning', 'afternoon', 'night'];
export const DEFAULT_POSTING_TIMES = { morning: '08:00', afternoon: '13:00', night: '19:00' };
export const CONTENT_TYPES = [
  'educational', 'tutorial', 'tips', 'question', 'discussion', 'storytelling', 'promotional',
];
const PROMO_TYPES = new Set(['promotional', 'promotion', 'marketing', 'announcement']);

// --- settings ---------------------------------------------------------------

export function normalizePostingTimes(value) {
  const out = { ...DEFAULT_POSTING_TIMES };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const slot of SLOTS) {
      const t = String(value[slot] || '').trim();
      if (/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) out[slot] = t;
    }
  }
  return out;
}

/** Autonomous-strategy settings from owner_settings.settings_json. */
export function strategySettings(ownerRow) {
  const extra = parseJson(ownerRow?.settings_json, {});
  return {
    autonomousEnabled: extra.autonomousEnabled === true,
    postingTimes: normalizePostingTimes(extra.postingTimes),
    timezone: ownerRow?.timezone || 'Africa/Lagos',
  };
}

// --- timezone helpers (pure) ------------------------------------------------

/** YYYY-MM-DD for an instant in the given timezone. */
export function dateInTimezone(date, timeZone = 'Africa/Lagos') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Convert a wall-clock date + "HH:MM" in a timezone to a UTC ISO timestamp.
 * Works for any IANA zone (Africa/Lagos is UTC+1 year-round, no DST).
 */
export function zonedTimeToUtcIso(dateStr, timeStr, timeZone = 'Africa/Lagos') {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = String(timeStr).split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(guess));
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return new Date(guess - (asUtc - guess)).toISOString();
}

/** The three daily slots for `days` days starting at startDateStr (Lagos date). */
export function slotSchedule(startDateStr, days, postingTimes, timeZone = 'Africa/Lagos') {
  const times = normalizePostingTimes(postingTimes);
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const planDate = addDays(startDateStr, i);
    for (const slot of SLOTS) {
      out.push({
        planDate,
        slot,
        localTime: times[slot],
        scheduledAt: zonedTimeToUtcIso(planDate, times[slot], timeZone),
      });
    }
  }
  return out;
}

// --- knowledge profile ------------------------------------------------------

const KNOWLEDGE_FIELDS = [
  ['businessDescription', 'business_description'],
  ['goals', 'goals'],
  ['projects', 'projects'],
  ['productsServices', 'products_services'],
  ['targetAudience', 'target_audience'],
  ['links', 'links'],
  ['materialsText', 'materials_text'],
  ['brandVoiceNotes', 'brand_voice_notes'],
];

export function mapKnowledge(row) {
  const out = { updatedAt: row?.updated_at || null };
  for (const [camel, snake] of KNOWLEDGE_FIELDS) out[camel] = row?.[snake] || '';
  out.configured = Boolean(out.businessDescription.trim());
  return out;
}

export async function getKnowledge(db) {
  const row = await db.prepare('SELECT * FROM ai_knowledge WHERE id = 1').first();
  return mapKnowledge(row);
}

export async function saveKnowledge(db, input = {}) {
  const current = await getKnowledge(db);
  const values = KNOWLEDGE_FIELDS.map(([camel]) => {
    const v = input[camel];
    return v === undefined || v === null ? current[camel] : String(v).slice(0, 20000);
  });
  await db
    .prepare(
      `INSERT INTO ai_knowledge (id, ${KNOWLEDGE_FIELDS.map(([, s]) => s).join(', ')}, updated_at)
       VALUES (1, ${KNOWLEDGE_FIELDS.map(() => '?').join(', ')}, ?)
       ON CONFLICT(id) DO UPDATE SET
         ${KNOWLEDGE_FIELDS.map(([, s]) => `${s} = excluded.${s}`).join(', ')},
         updated_at = excluded.updated_at`,
    )
    .bind(...values, nowIso())
    .run();
  return getKnowledge(db);
}

// --- plan parsing (pure) ----------------------------------------------------

function cleanEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const caption = String(raw.caption || raw.text || '').trim();
  const topic = String(raw.topic || raw.title || '').trim();
  if (!topic) return null;
  const mediaRaw = String(raw.media || raw.mediaType || 'none').toLowerCase();
  const contentType = CONTENT_TYPES.includes(String(raw.contentType || raw.type || '').toLowerCase())
    ? String(raw.contentType || raw.type).toLowerCase()
    : 'educational';
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.date || '')) ? String(raw.date) : null,
    slot: SLOTS.includes(String(raw.slot || '').toLowerCase()) ? String(raw.slot).toLowerCase() : null,
    topic: topic.slice(0, 500),
    title: String(raw.title || topic).trim().slice(0, 500),
    // Outline-first planning: caption is normally absent and written per
    // slot in phase 2. A supplied caption (legacy/tests) is treated as a
    // draft and still passes through quality control before scheduling.
    caption: caption.slice(0, 16000),
    outline: String(raw.outline || '').trim().slice(0, 3000),
    audience: String(raw.audience || '').trim().slice(0, 500),
    takeaway: String(raw.takeaway || '').trim().slice(0, 500),
    hashtags: normalizeHashtags(raw.hashtags),
    category: String(raw.category || 'ai-education').trim(),
    contentType,
    format: normalizeFormat(raw.format, contentType),
    seriesKey: String(raw.seriesKey || raw.series || '').trim().slice(0, 100),
    rationale: String(raw.rationale || raw.why || '').trim().slice(0, 1000),
    media: ['image', 'video'].includes(mediaRaw) ? mediaRaw : 'none',
    imagePrompt: String(raw.imagePrompt || '').trim().slice(0, 1000),
  };
}

/**
 * Parse the provider's JSON plan. Accepts {days:[{date, slots:[...]}]},
 * {slots:[...]}, {items:[...]} or a bare array. Throws ai_invalid_response
 * when nothing usable is present — never invents a plan.
 */
export function parsePlanJson(content) {
  const cleaned = String(content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = Math.min(...['{', '['].map((c) => {
      const i = cleaned.indexOf(c);
      return i === -1 ? Infinity : i;
    }));
    const end = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'));
    if (!Number.isFinite(start) || end <= start) {
      throw new ApiError(502, 'ai_invalid_response', 'AI provider returned an unparseable content plan');
    }
    try {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      throw new ApiError(502, 'ai_invalid_response', 'AI provider returned an unparseable content plan');
    }
  }
  let rawEntries = [];
  if (Array.isArray(parsed)) rawEntries = parsed;
  else if (Array.isArray(parsed.days)) {
    for (const day of parsed.days) {
      for (const slotEntry of day?.slots || day?.posts || []) {
        rawEntries.push({ date: day.date, ...slotEntry });
      }
    }
  } else if (Array.isArray(parsed.slots)) rawEntries = parsed.slots;
  else if (Array.isArray(parsed.items)) rawEntries = parsed.items;
  else if (Array.isArray(parsed.posts)) rawEntries = parsed.posts;
  const entries = rawEntries.map(cleanEntry).filter(Boolean);
  if (!entries.length) {
    throw new ApiError(502, 'ai_invalid_response', 'AI provider returned no usable planned posts');
  }
  return {
    entries,
    opportunities: Array.isArray(parsed?.opportunities)
      ? parsed.opportunities.map((o) => String(o).slice(0, 500)).filter(Boolean).slice(0, 10)
      : [],
    summary: String(parsed?.summary || '').slice(0, 2000),
  };
}

/**
 * Match parsed entries to the requested slots: exact date+slot first, then
 * sequential fill in morning/afternoon/night order. Returns a Map keyed by
 * `${planDate}|${slot}`; unmatched slots are simply absent (flagged later).
 */
export function assignEntriesToSlots(entries, slots) {
  const assigned = new Map();
  const used = new Set();
  for (const s of slots) {
    const idx = entries.findIndex((e, i) => !used.has(i) && e.date === s.planDate && e.slot === s.slot);
    if (idx !== -1) {
      assigned.set(`${s.planDate}|${s.slot}`, entries[idx]);
      used.add(idx);
    }
  }
  const remaining = entries.filter((_, i) => !used.has(i));
  let r = 0;
  for (const s of slots) {
    const key = `${s.planDate}|${s.slot}`;
    if (!assigned.has(key) && r < remaining.length) {
      assigned.set(key, remaining[r]);
      r += 1;
    }
  }
  return assigned;
}

/** True when a planned post too closely repeats recent or already-planned text. */
export function isRepetitive(entry, recentTexts = []) {
  const text = `${entry.topic}\n${entry.outline || ''}\n${entry.caption || ''}`;
  return detectRepetition(text, recentTexts, 0.55).repetitive;
}

// --- analysis ---------------------------------------------------------------

async function recentContent(db) {
  const { results: published } = await db
    .prepare(
      `SELECT title, topic, category, caption, published_at, scheduled_at, status
       FROM content_items WHERE status = 'PUBLISHED'
       ORDER BY COALESCE(published_at, created_at) DESC LIMIT 30`,
    )
    .all();
  const { results: upcoming } = await db
    .prepare(
      `SELECT title, topic, category, caption, scheduled_at, status
       FROM content_items
       WHERE status IN ('SCHEDULED', 'APPROVED', 'PENDING_APPROVAL')
       ORDER BY COALESCE(scheduled_at, created_at) ASC LIMIT 30`,
    )
    .all();
  const { results: snapshots } = await db
    .prepare(
      `SELECT metric_date, followers, reach, engagement, likes, comments, shares
       FROM analytics_snapshots WHERE platform = 'facebook'
       ORDER BY metric_date DESC LIMIT 14`,
    )
    .all()
    .catch(() => ({ results: [] }));
  return { published: published || [], upcoming: upcoming || [], snapshots: snapshots || [] };
}

/** Deterministic, data-derived opportunities (no invented statistics). */
export function deriveOpportunities(recent, categoryIds = []) {
  const covered = new Set(recent.published.map((r) => r.category));
  const opportunities = [];
  for (const id of categoryIds) {
    if (!covered.has(id)) opportunities.push(`No recent published post in category "${id}" — a content gap to explore.`);
  }
  if (!recent.published.length) {
    opportunities.push('No published history yet — start with foundational educational posts that introduce the brand.');
  }
  if (!recent.snapshots.length) {
    opportunities.push('No Facebook analytics snapshots yet — sync analytics so strategy can adapt to real engagement.');
  }
  return opportunities.slice(0, 8);
}

export function buildStrategyPrompt({ knowledge, brandVoice, recent, slots, categoryIds }) {
  const line = (r) => `- [${r.category}] ${r.topic || r.title || 'Untitled'} (${(r.published_at || r.scheduled_at || '').slice(0, 10)}): ${String(r.caption || '').slice(0, 220)}`;
  const formatLines = FORMAT_IDS.map((id) => {
    const f = CONTENT_FORMATS[id];
    return `- ${id}: ${f.minWords}–${f.maxWords} words (${f.label})`;
  }).join('\n');
  const system = [
    buildWritingSystemPrompt({ brandVoice, knowledge }),
    '',
    'You are now PLANNING ONLY (phase 1). Do NOT write full captions in this response — each post is written in full in a separate step from your outline. This keeps every long-form post at full depth instead of squeezing three essays into one reply.',
    'Plan connected content: each day morning introduces a topic, afternoon shows how to apply it, night gives an example, lesson or discussion question. Build series across days where logical, and decide the logical next topic from the history: what the audience already knows, what gaps remain, what they should learn or do next.',
    'Choose a format per slot based on the topic. Not every post is long-form: at most TWO long-form posts per day (deep_educational, tutorial, thought_leadership); make the remaining slot concise (engagement_question or announcement) unless the topic genuinely demands depth. Formats and target lengths:',
    formatLines,
    'Mix educational, tutorial, tips, question, discussion and storytelling content. Promotional content is allowed occasionally with format "promotional" and category "promotion" so the owner approves it.',
    'Never repeat or closely paraphrase recent posts. If a slot cannot be filled with genuinely useful, non-repetitive content, omit that slot instead of filling it with low-quality material.',
    'Media: choose "image" for posts that benefit from a branded generated image, "video" only when the owner should supply a video (never generated), otherwise "none" for text-only.',
    'For each slot give a detailed outline (hook idea, central idea, sections/steps, example, conclusion + CTA) detailed enough to write the full post from.',
    'Respond with JSON only, exactly this shape:',
    '{"summary":"one-paragraph strategy summary","opportunities":["..."],"days":[{"date":"YYYY-MM-DD","slots":[{"slot":"morning|afternoon|night","topic":"...","title":"...","outline":"hook; central idea; section 1; section 2; example; conclusion + CTA","audience":"who this is for and what they already know","takeaway":"what readers learn or do","hashtags":["tag"],"category":"one of the category ids","contentType":"educational|tutorial|tips|question|discussion|storytelling|promotional","format":"deep_educational|tutorial|thought_leadership|announcement|engagement_question|promotional","seriesKey":"short-series-name","rationale":"why this topic, format and depth now","media":"none|image|video","imagePrompt":"only when media=image"}]}]}',
  ].filter(Boolean).join('\n');
  const user = [
    '## Business knowledge profile',
    `Description: ${knowledge.businessDescription || '(not provided)'}`,
    knowledge.goals ? `Goals: ${knowledge.goals}` : '',
    knowledge.projects ? `Projects: ${knowledge.projects}` : '',
    knowledge.productsServices ? `Products/services: ${knowledge.productsServices}` : '',
    knowledge.targetAudience ? `Target audience: ${knowledge.targetAudience}` : '',
    knowledge.links ? `Links: ${knowledge.links}` : '',
    knowledge.materialsText ? `Owner materials:\n${knowledge.materialsText.slice(0, 6000)}` : '',
    '',
    `## Category ids you may use\n${categoryIds.join(', ')}`,
    '',
    '## Recent published Facebook posts (newest first)',
    recent.published.length ? recent.published.map(line).join('\n') : '(none yet)',
    '',
    '## Already scheduled / awaiting approval (do not duplicate)',
    recent.upcoming.length ? recent.upcoming.map(line).join('\n') : '(none)',
    '',
    '## Facebook analytics snapshots (real stored data only)',
    recent.snapshots.length
      ? recent.snapshots.map((x) => `- ${x.metric_date}: followers ${x.followers ?? 'unavailable'}, reach ${x.reach ?? 'unavailable'}, engagement ${x.engagement ?? 'unavailable'}`).join('\n')
      : '(no snapshots available — do not assume any performance numbers)',
    '',
    '## Slots to plan (Africa/Lagos)',
    slots.map((x) => `- ${x.planDate} ${x.slot} ${x.localTime}`).join('\n'),
    '',
    'Decide the logical next topics and the right format/depth for each slot, and return the JSON outline plan for exactly these slots.',
  ].filter(Boolean).join('\n');
  return { system, user };
}

// --- plan storage / views ---------------------------------------------------

export function mapSlot(row) {
  if (!row) return null;
  return {
    id: row.id,
    planDate: row.plan_date,
    slot: row.slot,
    scheduledAt: row.scheduled_at,
    topic: row.topic,
    rationale: row.rationale,
    seriesKey: row.series_key,
    contentType: row.content_type,
    status: row.status,
    contentItemId: row.content_item_id,
    contentStatus: row.content_status || null,
    contentTitle: row.content_title || null,
    format: row.content_format || row.slot_format || '',
    targetWordMin: row.target_word_min ?? null,
    targetWordMax: row.target_word_max ?? null,
    wordCount: row.word_count ?? (row.content_caption
      ? String(row.content_caption).trim().split(/\s+/).filter(Boolean).length : null),
    qualityScore: row.quality_score ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listPlanSlots(db, { from, to } = {}) {
  const where = [];
  const binds = [];
  if (from) { where.push('s.plan_date >= ?'); binds.push(from); }
  if (to) { where.push('s.plan_date <= ?'); binds.push(to); }
  const { results } = await db
    .prepare(
      `SELECT s.*, c.status AS content_status, c.title AS content_title, c.caption AS content_caption, c.content_format AS content_format, c.target_word_min AS target_word_min, c.target_word_max AS target_word_max, c.word_count AS word_count, c.quality_score AS quality_score, s.content_format AS slot_format
       FROM content_plan_slots s
       LEFT JOIN content_items c ON c.id = s.content_item_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY s.plan_date ASC,
         CASE s.slot WHEN 'morning' THEN 0 WHEN 'afternoon' THEN 1 ELSE 2 END ASC
       LIMIT 200`,
    )
    .bind(...binds)
    .all();
  return (results || []).map(mapSlot);
}

// --- generation -------------------------------------------------------------

/**
 * Generate (or top up) the plan for `days` days from `startDate` (Lagos).
 * deps: { createContentItem, generatePlanText, generatePost, rewritePost,
 *         imageConfigured, generateImageForPost }
 * Existing slots are always skipped; only missing future slots are planned.
 */
export async function generatePlan(env, deps, { days = 3, startDate = null, now = new Date() } = {}) {
  const db = env.DB;
  const owner = await getOwnerSettings(db);
  const settings = strategySettings(owner);
  const tz = settings.timezone;
  const start = startDate || dateInTimezone(now, tz);
  const wanted = slotSchedule(start, Math.min(Math.max(days, 1), 14), settings.postingTimes, tz)
    .filter((s) => new Date(s.scheduledAt).getTime() > now.getTime() + 5 * 60_000);

  const existing = new Set(
    (await listPlanSlots(db, { from: start, to: addDays(start, days) }))
      .map((s) => `${s.planDate}|${s.slot}`),
  );
  const missing = wanted.filter((s) => !existing.has(`${s.planDate}|${s.slot}`));
  if (!missing.length) {
    return { created: [], skipped: wanted.length, needsAttention: [], summary: '', opportunities: [] };
  }

  const knowledge = await getKnowledge(db);
  if (!knowledge.configured) {
    throw new ApiError(409, 'knowledge_not_configured',
      'Add your business knowledge profile in AI Strategy before generating a plan, so content is based on what you are actually building.');
  }
  const modes = await getCategoryModes(db);
  const categoryIds = Object.keys(modes);
  const recent = await recentContent(db);
  const prompt = buildStrategyPrompt({
    knowledge, brandVoice: owner?.brand_voice || '', recent, slots: missing, categoryIds,
  });
  // Throws ai_not_configured (503) when no provider key exists — honest.
  const planText = await deps.generatePlanText(env, prompt);
  const plan = parsePlanJson(planText);
  const assignedRaw = assignEntriesToSlots(plan.entries, missing);
  // Daily depth mix: at most two long-form posts per day.
  const mixed = enforceDailyFormatMix(
    [...assignedRaw.entries()].map(([key, e]) => {
      const [planDate, slot] = key.split('|');
      return { ...e, date: planDate, slot };
    }),
  );
  const assigned = new Map(mixed.map((e) => [`${e.date}|${e.slot}`, e]));
  const recentTexts = [...recent.published, ...recent.upcoming]
    .map((r) => `${r.topic || r.title || ''}\n${r.caption || ''}`);
  const plannedTexts = [];

  const created = [];
  const needsAttention = [];
  for (const slotDef of missing) {
    const key = `${slotDef.planDate}|${slotDef.slot}`;
    const entry = assigned.get(key);
    // Claim the slot first: UNIQUE(plan_date, slot) makes this idempotent
    // across cron restarts and overlapping runs.
    const slotId = newId('slot');
    const claim = await db
      .prepare(
        `INSERT INTO content_plan_slots (id, plan_date, slot, scheduled_at, status)
         VALUES (?, ?, ?, ?, 'planned')
         ON CONFLICT(plan_date, slot) DO NOTHING`,
      )
      .bind(slotId, slotDef.planDate, slotDef.slot, slotDef.scheduledAt)
      .run();
    if (!claim.meta || claim.meta.changes !== 1) continue; // another run owns it

    const flagAttention = async (reason) => {
      await db
        .prepare("UPDATE content_plan_slots SET status = 'needs_attention', rationale = ?, updated_at = ? WHERE id = ?")
        .bind(reason, nowIso(), slotId)
        .run();
      needsAttention.push({ planDate: slotDef.planDate, slot: slotDef.slot, reason });
      await notify(db, {
        type: 'strategy_attention',
        title: 'Content slot needs attention',
        message: `${slotDef.planDate} ${slotDef.slot} slot: ${reason}`,
      });
    };

    if (!entry) {
      await flagAttention('The AI could not produce a suitable non-repetitive post for this slot. Add one manually or regenerate.');
      continue;
    }
    if (isRepetitive(entry, [...recentTexts, ...plannedTexts])) {
      await flagAttention(`Planned topic "${entry.topic}" was too similar to recent content, so it was not scheduled.`);
      continue;
    }

    // Phase 2: write the full post (own Groq call, full token budget),
    // then deterministic quality control with at most ONE rewrite.
    const format = normalizeFormat(entry.format, entry.contentType);
    const target = formatTarget(format);
    let draft = entry.caption
      ? { title: sanitizeCaptionText(entry.title || ''), caption: sanitizeCaptionText(entry.caption), hashtags: entry.hashtags }
      : null;
    try {
      if (!draft) {
        if (!deps.generatePost) throw new Error('post writer not available');
        draft = await deps.generatePost(env, {
          entry: { ...entry, format }, knowledge,
          brandVoice: owner?.brand_voice || '',
          recentTexts: [...recentTexts, ...plannedTexts],
        });
      }
    } catch (err) {
      await flagAttention(`Writing the ${format} post for "${entry.topic}" failed (${err.code || err.message}); nothing was scheduled.`);
      continue;
    }
    let quality = evaluatePostQuality({
      caption: draft.caption, format, recentTexts: [...recentTexts, ...plannedTexts],
    });
    if (!quality.pass && deps.rewritePost) {
      try {
        const rewritten = await deps.rewritePost(env, {
          draft, format, topic: entry.topic, category: entry.category,
          brandVoice: owner?.brand_voice || '', knowledge,
          issues: quality.issues, avoidCaptions: [...recentTexts, ...plannedTexts],
        });
        const rewrittenQuality = evaluatePostQuality({
          caption: rewritten.caption, format, recentTexts: [...recentTexts, ...plannedTexts],
        });
        if (rewrittenQuality.score > quality.score) {
          draft = rewritten;
          quality = rewrittenQuality;
        }
      } catch (err) {
        await logEvent(db, {
          level: 'warn', event: 'strategy.rewrite_failed',
          message: `Quality rewrite failed for "${entry.topic}": ${err.message}`,
        }).catch(() => {});
      }
    }
    if (!quality.pass) {
      await flagAttention(
        `Generated ${format} post "${entry.topic}" did not pass quality control `
        + `(score ${quality.score}/100, ${quality.wordCount} words vs target `
        + `${target.minWords}–${target.maxWords}: ${quality.issues.join('; ')}), so it was not scheduled.`,
      );
      continue;
    }
    plannedTexts.push(`${entry.topic}\n${draft.caption}`);

    const category = categoryIds.includes(entry.category) ? entry.category : 'ai-education';
    const item = await deps.createContentItem(env, {
      title: draft.title || entry.title,
      topic: entry.topic,
      category,
      caption: draft.caption,
      hashtags: draft.hashtags?.length ? draft.hashtags : entry.hashtags,
      platforms: ['facebook'],
      scheduledAt: slotDef.scheduledAt,
      mediaRequirement: entry.media === 'video' ? 'video' : 'none',
      contentFormat: format,
      targetWordMin: target.minWords,
      targetWordMax: target.maxWords,
      wordCount: quality.wordCount,
      qualityScore: quality.score,
    }, { actor: 'strategy' });

    // Hybrid approval: promotional-type or APPROVAL-classified content waits
    // for the owner; routine educational content is scheduled automatically.
    const needsApproval = item.classification === 'APPROVAL' || PROMO_TYPES.has(entry.contentType);
    const status = needsApproval ? 'PENDING_APPROVAL' : 'SCHEDULED';
    await db
      .prepare(
        `UPDATE content_items SET status = ?,
           classification = CASE WHEN ? THEN 'APPROVAL' ELSE classification END,
           classification_reason = CASE WHEN ? AND classification != 'APPROVAL'
             THEN 'Promotional content planned by AI Strategy requires approval'
             ELSE classification_reason END,
           updated_at = ?
         WHERE id = ?`,
      )
      .bind(status, needsApproval ? 1 : 0, needsApproval ? 1 : 0, nowIso(), item.id)
      .run();
    if (needsApproval) {
      await notify(db, {
        type: 'approval_required',
        title: 'Approval required',
        message: `"${entry.title}" (${slotDef.planDate} ${slotDef.slot}) needs your approval before publishing.`,
        contentId: item.id,
      });
    }

    let imageAttached = false;
    if (entry.media === 'image' && deps.imageConfigured && await deps.imageConfigured(env)) {
      try {
        await deps.generateImageForPost(env, item.id, entry.imagePrompt || entry.topic);
        imageAttached = true;
      } catch (err) {
        // Honest fallback: publish text-only rather than fake an image.
        await logEvent(db, {
          level: 'warn', event: 'strategy.image_failed',
          message: `Image generation failed for planned post; continuing text-only: ${err.message}`,
          contentId: item.id,
        });
      }
    }

    const slotStatus = entry.media === 'video'
      ? 'video_required'
      : needsApproval ? 'pending_approval' : 'scheduled';
    await db
      .prepare(
        `UPDATE content_plan_slots SET topic = ?, rationale = ?, series_key = ?,
           content_type = ?, status = ?, content_item_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(entry.topic, entry.rationale, entry.seriesKey, entry.contentType,
        slotStatus, item.id, nowIso(), slotId)
      .run();
    // Long-form metadata (migration 0004); best-effort so a pre-migration
    // database never blocks scheduling.
    try {
      await db
        .prepare(
          `UPDATE content_plan_slots SET content_format = ?, target_word_min = ?,
             target_word_max = ?, word_count = ?, quality_score = ? WHERE id = ?`,
        )
        .bind(format, target.minWords, target.maxWords, quality.wordCount, quality.score, slotId)
        .run();
    } catch { /* pre-migration database: metadata is optional */ }
    created.push({
      planDate: slotDef.planDate, slot: slotDef.slot, scheduledAt: slotDef.scheduledAt,
      topic: entry.topic, contentType: entry.contentType, status,
      format, wordCount: quality.wordCount,
      targetWordMin: target.minWords, targetWordMax: target.maxWords,
      qualityScore: quality.score,
      contentItemId: item.id, imageAttached, videoRequired: entry.media === 'video',
    });
  }

  await logEvent(db, {
    event: 'strategy.plan_generated',
    message: `Planned ${created.length} post(s), ${needsAttention.length} slot(s) need attention`,
    metadata: { days, created: created.length, needsAttention: needsAttention.length },
  });
  return {
    created,
    skipped: wanted.length - missing.length,
    needsAttention,
    summary: plan.summary,
    opportunities: plan.opportunities.length
      ? plan.opportunities
      : deriveOpportunities(recent, categoryIds),
  };
}

/**
 * Cron hook: keep today + tomorrow planned when autonomous mode is on.
 * Emergency pause / autopilot off / missing AI key / missing knowledge all
 * skip quietly (logged) — planning never fabricates content.
 */
export async function ensureAutonomousPlan(env, deps, now = new Date()) {
  const db = env.DB;
  const owner = await getOwnerSettings(db);
  if (!owner?.username) return { skipped: 'owner_not_configured' };
  const settings = strategySettings(owner);
  if (!settings.autonomousEnabled) return { skipped: 'autonomous_disabled' };
  if (owner.autopilot_enabled === 0) return { skipped: 'autopilot_disabled' };
  if (owner.autopilot_paused === 1) return { skipped: 'autopilot_paused' };
  if (deps.aiConfigured && !(await deps.aiConfigured(env))) {
    return { skipped: 'ai_not_configured' };
  }
  const knowledge = await getKnowledge(db).catch(() => null);
  if (!knowledge?.configured) return { skipped: 'knowledge_not_configured' };
  try {
    const result = await generatePlan(env, deps, { days: 2, now });
    return { planned: result.created.length, needsAttention: result.needsAttention.length };
  } catch (err) {
    await logEvent(db, {
      level: 'error', event: 'strategy.plan_failed', message: err.message,
    }).catch(() => {});
    return { skipped: 'plan_failed', error: err.message };
  }
}

/** Strategy overview payload for the dashboard. */
export async function strategyOverview(env) {
  const db = env.DB;
  const owner = await getOwnerSettings(db);
  const settings = strategySettings(owner);
  const knowledge = await getKnowledge(db).catch(() => mapKnowledge(null));
  const today = dateInTimezone(new Date(), settings.timezone);
  const [plan, recent, modes] = await Promise.all([
    listPlanSlots(db, { from: addDays(today, -1), to: addDays(today, 13) }).catch(() => []),
    recentContent(db),
    getCategoryModes(db),
  ]);
  return {
    settings,
    knowledge,
    plan,
    recentPublished: recent.published.slice(0, 10).map((r) => ({
      title: r.title, topic: r.topic, category: r.category,
      caption: String(r.caption || '').slice(0, 280), publishedAt: r.published_at,
    })),
    opportunities: deriveOpportunities(recent, Object.keys(modes)),
    analyticsAvailable: recent.snapshots.length > 0,
  };
}

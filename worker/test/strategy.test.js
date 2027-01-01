import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

import worker from '../src/index.js';
import { hashToken } from '../src/auth/auth.js';
import { encryptSecret } from '../src/crypto.js';
import {
  assignEntriesToSlots, ensureAutonomousPlan, isRepetitive, normalizePostingTimes,
  parsePlanJson, slotSchedule, zonedTimeToUtcIso,
} from '../src/strategy/planner.js';

// Real schema 0001+0002+0003 on in-memory SQLite; AI + Meta are mocked
// fetch. No network, nothing published for real.
function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_media.sql', '0003_strategy.sql', '0004_longform.sql']) {
    sqlite.exec(readFileSync(new URL(`../../database/migrations/${f}`, import.meta.url), 'utf8'));
  }
  return {
    sqlite,
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      let args = [];
      const api = {
        bind(...a) { args = a.map((v) => (v === undefined ? null : v)); return api; },
        async first() { return stmt.get(...args) || null; },
        async all() { return { results: stmt.all(...args) }; },
        async run() {
          const r = stmt.run(...args);
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      };
      return api;
    },
  };
}

const TOKEN = 'test-session-token';
const CSRF = 'test-csrf-token';
let env; let db; let fetchCalls; let planEntries; const realFetch = globalThis.fetch;

async function makeEnv(overrides = {}) {
  db = makeDb();
  db.sqlite.prepare("UPDATE owner_settings SET username='owner' WHERE id=1").run();
  db.sqlite.prepare('INSERT INTO sessions (id, token_hash, csrf_token_hash, expires_at) VALUES (?,?,?,?)')
    .run('ses_1', await hashToken(TOKEN), await hashToken(CSRF),
      new Date(Date.now() + 86400e3).toISOString());
  return {
    DB: db,
    ALLOWED_ORIGIN: 'https://example.github.io',
    GROQ_API_KEY: 'test-ai-key',
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString('base64'),
    ...overrides,
  };
}

function entry(slot, overrides = {}) {
  const formats = { morning: 'deep_educational', afternoon: 'tutorial', night: 'engagement_question' };
  return {
    slot,
    topic: `Consistent characters part ${slot}`,
    title: `Consistent characters: ${slot}`,
    outline: `Hook about ${slot} character consistency; central idea; sections; example; conclusion and question.`,
    audience: 'Beginner AI creators',
    takeaway: 'Keep one character recognisable across scenes',
    hashtags: ['AivoraAcademy'],
    category: 'ai-education',
    contentType: slot === 'night' ? 'discussion' : 'educational',
    format: formats[slot],
    seriesKey: 'consistent-characters',
    rationale: 'Next logical step in the series',
    media: 'none',
    ...overrides,
  };
}

let postCounter = 0;
// Deterministic quality-passing caption at the requested target length,
// with enough unique vocabulary per call to stay non-repetitive.
function mockCaption(promptText) {
  postCounter += 1;
  const n = postCounter;
  const m = promptText.match(/Target length: (\d+)–(\d+) words/);
  const target = m ? Number(m[1]) + 40 : 200;
  const pools = [
    'character sheet reference pose expression wardrobe hairstyle continuity',
    'prompt wording lighting camera angle background mood colour palette',
    'scene planning storyboard dialogue emotion pacing audience attention',
    'practice routine review compare adjust refine publish learn repeat',
    'beginner creator phone laptop internet patience curiosity courage focus',
    'story family drama mystery dialogue tension kindness lesson memory',
  ];
  const paras = [`A recognisable character can carry an entire story, and part ${n} shows why consistency matters for beginners.`];
  let words = paras[0].split(/\s+/).length;
  let i = 0;
  while (words < target - 30) {
    const pool = pools[(i + n) % pools.length].split(' ');
    const uniquePool = pool.map((w) => `${w}${n}`).join(' ');
    const sent = `Step ${i + 1} for creator${n} explores ${uniquePool} with example${n}x${i} detail${n}y${i} practice${n}z${i} and a clear practical observation${n} about building${n} skill${n} gradually${n} over time${n}.`;
    paras.push(sent + ' ' + sent.replaceAll(`creator${n}`, `learner${n}`).replaceAll('Step', 'Stage'));
    words += paras[paras.length - 1].split(/\s+/).length;
    i += 1;
  }
  paras.push('Try this small step in your next scene today. What do you think — which detail will you fix first? Comment below and share your experience with other creators.');
  return paras.join('\n\n');
}

beforeEach(async () => {
  env = await makeEnv();
  fetchCalls = [];
  planEntries = [entry('morning'), entry('afternoon'), entry('night')];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: init.method || 'GET' });
    if (u.includes('/chat/completions')) {
      const bodyText = String(init.body || '');
      if (bodyText.includes('Write the full Facebook post') || bodyText.includes('revising a weak draft')) {
        return Response.json({
          choices: [{ message: { content: JSON.stringify({
            title: 'Generated post', caption: mockCaption(bodyText), hashtags: ['AivoraAcademy'],
          }) } }],
        });
      }
      return Response.json({
        choices: [{ message: { content: JSON.stringify({
          summary: 'A connected series.',
          opportunities: ['Try tutorials'],
          days: [{ slots: planEntries }],
        }) } }],
      });
    }
    if (u.includes('graph.facebook.com')) return Response.json({ id: 'page_123_post_1' });
    throw new Error(`Unexpected fetch in test: ${u}`);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

function req(method, path, body) {
  const headers = { Authorization: `Bearer ${TOKEN}`, 'X-CSRF-Token': CSRF };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(`https://worker.test${path}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
const call = (method, path, body) => worker.fetch(req(method, path, body), env);

async function saveKnowledge() {
  const res = await call('PUT', '/api/strategy/knowledge', {
    businessDescription: 'AIVORA teaches beginners AI creation and filmmaking.',
    goals: 'Grow the Academy', targetAudience: 'Beginner creators in Nigeria',
  });
  assert.equal(res.status, 200, await res.clone().text());
}

test('slot times convert Africa/Lagos to UTC correctly', () => {
  assert.equal(zonedTimeToUtcIso('2027-01-02', '08:00', 'Africa/Lagos'), '2027-01-02T07:00:00.000Z');
  assert.equal(zonedTimeToUtcIso('2027-01-02', '13:00', 'Africa/Lagos'), '2027-01-02T12:00:00.000Z');
  assert.equal(zonedTimeToUtcIso('2027-01-02', '19:00', 'Africa/Lagos'), '2027-01-02T18:00:00.000Z');
  const slots = slotSchedule('2027-01-02', 2, { morning: '09:30' });
  assert.equal(slots.length, 6);
  assert.equal(slots[0].scheduledAt, '2027-01-02T08:30:00.000Z');
  assert.deepEqual(slots.slice(0, 3).map((s) => s.slot), ['morning', 'afternoon', 'night']);
  assert.deepEqual(normalizePostingTimes({ morning: 'bad' }),
    { morning: '08:00', afternoon: '13:00', night: '19:00' });
});

test('plan parsing and morning/afternoon/night sequencing', () => {
  const plan = parsePlanJson(JSON.stringify({ days: [{ date: '2027-01-02', slots: planEntries }] }));
  assert.equal(plan.entries.length, 3);
  const slots = slotSchedule('2027-01-02', 1, {});
  const assigned = assignEntriesToSlots(plan.entries, slots);
  assert.equal(assigned.get('2027-01-02|morning').slot, 'morning');
  assert.equal(assigned.get('2027-01-02|night').slot, 'night');
  assert.throws(() => parsePlanJson('not json'), /unparseable/);
  assert.equal(isRepetitive(plan.entries[0], [`${plan.entries[0].topic}\n${plan.entries[0].outline}`]), true);
});

test('facebook-only: instagram stripped on create, rejected when alone', async () => {
  let res = await call('POST', '/api/content', {
    title: 'T', caption: 'Hello creators', category: 'ai-education',
    platforms: ['facebook', 'instagram'],
  });
  assert.equal(res.status, 201, await res.clone().text());
  assert.deepEqual((await res.json()).item.platforms, ['facebook']);
  res = await call('POST', '/api/content', {
    title: 'T2', caption: 'Hello', category: 'ai-education', platforms: ['instagram'],
  });
  assert.equal(res.status, 400);
  res = await call('POST', '/api/content', {
    title: 'T3', caption: 'Hello again creators', category: 'ai-education',
  });
  assert.deepEqual((await res.json()).item.platforms, ['facebook']);
});

test('legacy facebook+instagram failed post republishes to Facebook only', async () => {
  const encrypted = await encryptSecret(env, 'page-token');
  db.sqlite.prepare(
    `INSERT INTO social_accounts (id, platform, account_id, page_id, name, encrypted_token, is_connected)
     VALUES ('acc1','facebook','page_123','page_123','Aivora Ai Creator Academy',?,1)`,
  ).run(encrypted);
  db.sqlite.prepare(
    `INSERT INTO content_items (id, title, topic, category, platforms_json, caption, status,
       classification, error, retry_count)
     VALUES ('cnt_legacy','Test','Test','ai-education','["facebook","instagram"]',
       'Test post please ignore','FAILED','AUTO','instagram: No connected instagram account',1)`,
  ).run();
  const res = await call('POST', '/api/content/cnt_legacy/publish-now', {});
  assert.equal(res.status, 200, await res.clone().text());
  const data = await res.json();
  assert.equal(data.item.status, 'PUBLISHED');
  assert.deepEqual(data.item.platforms, ['facebook']);
  assert.ok(fetchCalls.some((c) => c.url.includes('/page_123/feed')));
  assert.ok(!fetchCalls.some((c) => c.url.includes('instagram') || c.url.includes('/media')));
  const row = db.sqlite.prepare("SELECT platforms_json FROM content_items WHERE id='cnt_legacy'").get();
  assert.equal(row.platforms_json, '["facebook"]');
});

test('knowledge profile + plan generation schedules routine, holds promo for approval', async () => {
  await saveKnowledge();
  planEntries = [
    entry('morning'),
    entry('afternoon', { topic: 'Apply character sheets', outline: 'Apply a character sheet step by step in your next scene today.' }),
    entry('night', {
      topic: 'Academy enrolment', title: 'Join the Academy',
      outline: 'Invite beginners to enrol and learn with us; only knowledge-base facts.',
      category: 'promotion', contentType: 'promotional', format: 'promotional',
    }),
    entry('morning', { topic: 'Prompt basics two', outline: 'Prompt basics for beginners: subject, action, lighting, mood.' }),
    entry('afternoon', { topic: 'Prompt practice two', outline: 'Practise one prompt change at a time and compare results carefully.' }),
    entry('night', { topic: 'Prompt discussion two', outline: 'Which prompt detail changed your image most? Share below.' }),
  ];
  const res = await call('POST', '/api/strategy/plan/generate', { days: 2 });
  assert.equal(res.status, 201, await res.clone().text());
  const data = await res.json();
  assert.ok(data.created.length >= 3, JSON.stringify(data));
  const rows = db.sqlite.prepare(
    `SELECT s.slot, s.status AS slot_status, c.status, c.classification, c.platforms_json
     FROM content_plan_slots s JOIN content_items c ON c.id = s.content_item_id
     ORDER BY s.scheduled_at`,
  ).all();
  assert.ok(rows.every((r) => r.platforms_json === '["facebook"]'));
  const promo = rows.find((r) => r.classification === 'APPROVAL');
  assert.ok(promo, 'promo classified APPROVAL: ' + JSON.stringify(data));
  assert.equal(promo.status, 'PENDING_APPROVAL');
  assert.equal(promo.slot_status, 'pending_approval');
  assert.ok(rows.some((r) => r.status === 'SCHEDULED' && r.classification === 'AUTO'));

  // Duplicate prevention: generating again creates nothing new for same slots.
  const before = db.sqlite.prepare('SELECT COUNT(*) AS n FROM content_items').get().n;
  const again = await call('POST', '/api/strategy/plan/generate', { days: 2 });
  assert.equal(again.status, 201);
  assert.equal((await again.json()).created.length, 0);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM content_items').get().n, before);

  const planRes = await call('GET', '/api/strategy/plan');
  const overview = await planRes.json();
  assert.equal(overview.knowledge.configured, true);
  assert.ok(overview.plan.length >= 3);
  assert.ok(overview.plan[0].rationale.length > 0);
});

test('video slot is VIDEO REQUIRED and never auto-generated', async () => {
  await saveKnowledge();
  planEntries = [entry('morning', { media: 'video', topic: 'Watch this workflow' }),
    entry('afternoon', { topic: 'Workflow steps', outline: 'Break the workflow into small repeatable steps for beginners.' }),
    entry('night', { topic: 'Workflow question', outline: 'Which workflow step slows you down most? Tell us below.' })];
  const res = await call('POST', '/api/strategy/plan/generate', { days: 2 });
  assert.equal(res.status, 201, await res.clone().text());
  const slot = db.sqlite.prepare(
    "SELECT * FROM content_plan_slots WHERE status='video_required'",
  ).get();
  assert.ok(slot, 'video_required slot exists');
  const item = db.sqlite.prepare('SELECT * FROM content_items WHERE id=?').get(slot.content_item_id);
  assert.equal(item.media_requirement, 'video');
  assert.equal(item.media_status, 'waiting_for_video');
  const note = db.sqlite.prepare(
    "SELECT COUNT(*) AS n FROM notifications WHERE type='video_required'",
  ).get();
  assert.ok(note.n >= 1);
});

test('repetitive planned post is flagged needs_attention, not scheduled', async () => {
  await saveKnowledge();
  const repeated = entry('morning');
  db.sqlite.prepare(
    `INSERT INTO content_items (id, title, topic, category, platforms_json, caption, status, published_at)
     VALUES ('cnt_pub', ?, ?, 'ai-education', '["facebook"]', ?, 'PUBLISHED', datetime('now'))`,
  ).run(repeated.title, repeated.topic, repeated.outline);
  planEntries = [repeated,
    entry('afternoon', { topic: 'Fresh angle on lighting', outline: 'Lighting choices that make AI scenes feel warm and real.' }),
    entry('night', { topic: 'Lighting discussion', outline: 'Do you prefer warm or cool lighting in family scenes?' })];
  const res = await call('POST', '/api/strategy/plan/generate', { days: 2 });
  assert.equal(res.status, 201, await res.clone().text());
  const data = await res.json();
  assert.ok(data.needsAttention.length >= 1);
  const flagged = db.sqlite.prepare(
    "SELECT COUNT(*) AS n FROM content_plan_slots WHERE status='needs_attention'",
  ).get();
  assert.ok(flagged.n >= 1);
});

test('planner refuses honestly when AI unconfigured; cron skips when paused/unconfigured', async () => {
  await saveKnowledge();
  env = { ...env, GROQ_API_KEY: '' };
  const res = await call('POST', '/api/strategy/plan/generate', { days: 1 });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, 'ai_not_configured');

  const deps = {
    createContentItem: async () => { throw new Error('must not be called'); },
    generatePlanText: async () => { throw new Error('must not be called'); },
    aiConfigured: async () => false,
    imageConfigured: async () => false,
    generateImageForPost: async () => {},
  };
  // Autonomous off by default.
  assert.equal((await ensureAutonomousPlan(env, deps)).skipped, 'autonomous_disabled');
  db.sqlite.prepare(
    `UPDATE owner_settings SET settings_json='{"autonomousEnabled":true}', autopilot_paused=1 WHERE id=1`,
  ).run();
  assert.equal((await ensureAutonomousPlan(env, deps)).skipped, 'autopilot_paused');
  db.sqlite.prepare('UPDATE owner_settings SET autopilot_paused=0 WHERE id=1').run();
  assert.equal((await ensureAutonomousPlan(env, deps)).skipped, 'ai_not_configured');
});

test('settings: autonomous toggle and posting times round-trip with validation', async () => {
  let res = await call('PUT', '/api/settings', {
    autonomousEnabled: true,
    postingTimes: { morning: '07:30', afternoon: '13:00', night: '20:00' },
  });
  assert.equal(res.status, 200, await res.clone().text());
  let data = await res.json();
  assert.equal(data.autonomousEnabled, true);
  assert.deepEqual(data.postingTimes, { morning: '07:30', afternoon: '13:00', night: '20:00' });
  assert.deepEqual(data.defaultPlatforms, ['facebook']);
  res = await call('PUT', '/api/settings', { postingTimes: { morning: '25:99' } });
  assert.equal(res.status, 400);
});

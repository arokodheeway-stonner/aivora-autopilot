import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../src/index.js';
import { hashToken } from '../src/auth/auth.js';

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_media.sql', '0003_strategy.sql', '0004_longform.sql']) {
    sqlite.exec(readFileSync(new URL(`../../database/migrations/${f}`, import.meta.url), 'utf8'));
  }
  return {
    sqlite,
    prepare(sql) {
      const stmt = sqlite.prepare(sql); let args = [];
      const api = {
        bind(...a) { args = a.map((v) => (v === undefined ? null : v)); return api; },
        async first() { return stmt.get(...args) || null; },
        async all() { return { results: stmt.all(...args) }; },
        async run() { const r = stmt.run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
      };
      return api;
    },
  };
}
const TOKEN = 'picker-session'; const CSRF = 'picker-csrf';
let env; let db;
beforeEach(async () => {
  db = makeDb();
  db.sqlite.prepare("UPDATE owner_settings SET username='owner' WHERE id=1").run();
  db.sqlite.prepare('INSERT INTO sessions (id, token_hash, csrf_token_hash, expires_at) VALUES (?,?,?,?)')
    .run('ses_1', await hashToken(TOKEN), await hashToken(CSRF), new Date(Date.now() + 86400e3).toISOString());
  const ins = db.sqlite.prepare(
    `INSERT INTO media_items (id, filename, url, media_type, source, storage_provider, storage_bucket, storage_path, upload_status)
     VALUES (?,?,?,?,?,?,?,?, 'ready')`);
  ins.run('med_img1', 'cover-one.png', null, 'image', 'upload', 'supabase', 'aivora-media', 'images/uploaded/cover-one.png');
  ins.run('med_img2', 'cover-two.png', null, 'image', 'generated', 'supabase', 'aivora-media', 'images/generated/cover-two.png');
  ins.run('med_vid1', 'my-clip.mp4', null, 'video', 'upload', 'supabase', 'aivora-media', 'videos/uploaded/my-clip.mp4');
  env = {
    DB: db, ALLOWED_ORIGIN: 'https://example.github.io',
    SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test',
    SUPABASE_BUCKET: 'aivora-media', SUPABASE_BUCKET_PUBLIC: 'false',
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
  };
});
function req(method, path, body) {
  return new Request(`https://worker.test${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'X-CSRF-Token': CSRF, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
const call = (m, p, b) => worker.fetch(req(m, p, b), env);
const base = { title: 'Picker post', topic: 'AI', caption: 'Hello', category: 'ai-education' };

test('select existing library image on create, preserved through schedule', async () => {
  const res = await call('POST', '/api/content', { ...base, mediaRequirement: 'image', mediaId: 'med_img1' });
  assert.equal(res.status, 201, await res.clone().text());
  const item = (await res.json()).item;
  assert.equal(item.mediaId, 'med_img1');
  assert.equal(item.mediaStatus, 'ready');
  const sched = await call('POST', `/api/content/${item.id}/schedule`,
    { scheduledAt: new Date(Date.now() + 3600e3).toISOString() });
  assert.equal(sched.status, 200, await sched.clone().text());
  const row = db.sqlite.prepare('SELECT media_id, status FROM content_items WHERE id=?').get(item.id);
  assert.equal(row.media_id, 'med_img1');
});

test('replace and remove attached media on edit', async () => {
  const created = (await (await call('POST', '/api/content',
    { ...base, mediaRequirement: 'image', mediaId: 'med_img1' })).json()).item;
  let res = await call('PUT', `/api/content/${created.id}`, { ...base, mediaRequirement: 'image', mediaId: 'med_img2' });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await res.json()).item.mediaId, 'med_img2');
  res = await call('PUT', `/api/content/${created.id}`, { ...base, mediaRequirement: 'image', mediaId: null });
  assert.equal(res.status, 200);
  const item = (await res.json()).item;
  assert.equal(item.mediaId, null);
  assert.equal(item.mediaStatus, 'waiting_for_image');
});

test('invalid media id and type mismatch are rejected', async () => {
  let res = await call('POST', '/api/content', { ...base, mediaRequirement: 'image', mediaId: 'med_nope' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /not found in your Media Library/);
  res = await call('POST', '/api/content', { ...base, mediaRequirement: 'image', mediaId: 'med_vid1' });
  assert.equal(res.status, 400);
  res = await call('POST', '/api/content', { ...base, mediaRequirement: 'video', mediaId: 'med_img1' });
  assert.equal(res.status, 400);
});

test('existing uploaded video can satisfy VIDEO REQUIRED', async () => {
  const res = await call('POST', '/api/content', { ...base, mediaRequirement: 'video', mediaId: 'med_vid1' });
  assert.equal(res.status, 201, await res.clone().text());
  const item = (await res.json()).item;
  assert.equal(item.mediaId, 'med_vid1');
  assert.equal(item.mediaStatus, 'ready');
  assert.equal(item.waitingForVideo, false);
});

test('composer contains Media Library picker UI', () => {
  const app = readFileSync(new URL('../../frontend/assets/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /Choose from Media Library/);
  assert.match(app, /openMediaPicker/);
  assert.match(app, /pickerSelectBtn/);
  assert.match(app, /removeMediaBtn/);
  const css = readFileSync(new URL('../../frontend/assets/css/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.picker-grid/);
  assert.match(css, /@media\(max-width:640px\)\{\.selected-media/);
});

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

import worker from '../src/index.js';
import { hashToken } from '../src/auth/auth.js';
import { isEligible } from '../src/scheduler/eligibility.js';
import { mediaStoragePath, isSupabaseConfigured } from '../src/media/supabase.js';

// Real D1 schema (0001 + 0002) on in-memory SQLite; Supabase + AI are
// mocked fetch. No network, no Meta, nothing published.
function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../../database/migrations/0001_init.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../../database/migrations/0002_media.sql', import.meta.url), 'utf8'));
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
let env; let db; let fetchCalls; let supabaseFail; const realFetch = globalThis.fetch;

async function makeEnv(overrides = {}) {
  db = makeDb();
  db.sqlite.prepare("UPDATE owner_settings SET username='owner' WHERE id=1").run();
  db.sqlite.prepare('INSERT INTO sessions (id, token_hash, csrf_token_hash, expires_at) VALUES (?,?,?,?)')
    .run('ses_1', await hashToken(TOKEN), await hashToken(CSRF),
      new Date(Date.now() + 86400e3).toISOString());
  return {
    DB: db,
    ALLOWED_ORIGIN: 'https://example.github.io',
    SUPABASE_URL: 'https://proj.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
    SUPABASE_BUCKET: 'aivora-media',
    AI_API_KEY: 'ai-test-key', // image provider only
    GROQ_API_KEY: 'groq-test-key',
    AI_IMAGE_MODEL: 'test-image-model',
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
    ...overrides,
  };
}

beforeEach(async () => {
  env = await makeEnv();
  fetchCalls = [];
  supabaseFail = false;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: init.method || 'GET', headers: init.headers || {} });
    if (u.includes('/images/generations')) {
      return Response.json({ data: [{ b64_json: Buffer.from('fake-png-bytes').toString('base64') }] });
    }
    if (u.includes('/storage/v1/object/sign/')) {
      return Response.json({ signedURL: '/object/sign/aivora-media/x?token=signed-token' });
    }
    if (u.includes('/storage/v1/object/')) {
      if (supabaseFail) return Response.json({ message: 'storage exploded' }, { status: 500 });
      return Response.json({ Key: 'ok' });
    }
    throw new Error(`Unexpected fetch in test: ${u}`);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

function req(method, path, { body, form, auth = true } = {}) {
  const headers = {};
  if (auth) { headers.Authorization = `Bearer ${TOKEN}`; headers['X-CSRF-Token'] = CSRF; }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(`https://worker.test${path}`, {
    method, headers,
    body: form || (body !== undefined ? JSON.stringify(body) : undefined),
  });
}
const call = (method, path, opts) => worker.fetch(req(method, path, opts), env);

async function createPost(body = {}) {
  const res = await call('POST', '/api/content', {
    body: { title: 'Lesson post', topic: 'AI characters', caption: 'Learn consistency', category: 'ai-education', ...body },
  });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).item;
}

test('storage paths are organised; unconfigured detection is honest', () => {
  assert.match(mediaStoragePath({ mediaType: 'image', source: 'generated', filename: 'My Graphic.png', id: 'u1' }),
    /^images\/generated\/u1-my-graphic\.png$/);
  assert.match(mediaStoragePath({ mediaType: 'video', source: 'upload', filename: 'clip.mp4', id: 'u2' }),
    /^videos\/uploaded\/u2-clip\.mp4$/);
  assert.match(mediaStoragePath({ mediaType: 'image', source: 'upload', filename: 'a.jpg', campaignId: 'Launch 1', id: 'u3' }),
    /^campaigns\/launch-1\/u3-a\.jpg$/);
  assert.equal(isSupabaseConfigured({}), false);
  assert.equal(isSupabaseConfigured(env), true);
});

test('AI image generation stores to Supabase and attaches to post', async () => {
  const post = await createPost({ mediaRequirement: 'image' });
  assert.equal(post.mediaStatus, 'waiting_for_image');
  const res = await call('POST', '/api/media/generate-image', {
    body: { prompt: 'Beginner creator at a desk', postId: post.id },
  });
  assert.equal(res.status, 201, await res.clone().text());
  const data = await res.json();
  assert.equal(data.item.source, 'generated');
  assert.match(data.item.storagePath, /^images\/generated\//);
  assert.equal(data.item.generationStatus, 'ready');
  assert.equal(data.post.mediaId, data.item.id);
  assert.equal(data.post.mediaStatus, 'ready');
  assert.ok(data.post.imageUrl.includes('token=signed-token'));
  const upload = fetchCalls.find((c) => c.url.includes('/storage/v1/object/aivora-media/images/generated/'));
  assert.ok(upload, 'uploaded to generated folder');
  assert.equal(upload.headers.Authorization, 'Bearer service-role-test-key');
  assert.ok(!JSON.stringify(data).includes('service-role-test-key'), 'key never in response');
});

test('image generation refuses honestly when AI or Supabase is unconfigured', async () => {
  env = await makeEnv({ SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' });
  let res = await call('POST', '/api/media/generate-image', { body: { prompt: 'x' } });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, 'media_storage_not_configured');

  env = await makeEnv({ AI_API_KEY: '', AI_IMAGE_MODEL: '' });
  res = await call('POST', '/api/media/generate-image', { body: { prompt: 'x' } });
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /ai_(not_configured|image_model_not_configured)/);
});

test('manual image upload + preview URL + usage', async () => {
  const form = new FormData();
  form.append('file', new File(['img'], 'cover.png', { type: 'image/png' }));
  const res = await call('POST', '/api/media/upload', { form });
  assert.equal(res.status, 201, await res.clone().text());
  const { item } = await res.json();
  assert.match(item.storagePath, /^images\/uploaded\//);
  assert.ok(item.previewUrl.includes('token=signed-token'));

  const urlRes = await call('GET', `/api/media/${item.id}/url`);
  assert.equal(urlRes.status, 200);
  assert.ok((await urlRes.json()).url.includes('token=signed-token'));

  const post = await createPost();
  const attach = await call('POST', `/api/content/${post.id}/attach-media`, { body: { mediaId: item.id } });
  assert.equal(attach.status, 200);
  const list = await (await call('GET', '/api/media?filter=uploaded-images')).json();
  assert.equal(list.items[0].usedBy[0].id, post.id);
});

test('VIDEO REQUIRED: notification, hard publish/approve block, upload clears it', async () => {
  const post = await createPost({ mediaRequirement: 'video', scheduledAt: '2020-01-01T00:00:00Z' });
  assert.equal(post.mediaStatus, 'waiting_for_video');
  assert.equal(post.waitingForVideo, true);

  const notifs = await (await call('GET', '/api/notifications')).json();
  assert.ok(notifs.items.some((n) => n.type === 'video_required' && /upload a video/i.test(n.message)));

  // Eligibility (scheduler) blocks it even when due + AUTO.
  const elig = isEligible(
    { ...post, status: 'SCHEDULED', classification: 'AUTO', approvedAt: new Date().toISOString() }, {});
  assert.equal(elig.eligible, false);
  assert.ok(elig.reasons.some((r) => /VIDEO REQUIRED/.test(r)));

  // Publish-now and approve are hard-blocked with video_required.
  for (const action of ['publish-now', 'approve']) {
    const res = await call('POST', `/api/content/${post.id}/${action}`, { body: {} });
    assert.equal(res.status, 409, action);
    assert.equal((await res.json()).error, 'video_required', action);
  }

  // Owner uploads the video -> attached, waiting cleared, preview available.
  const form = new FormData();
  form.append('file', new File(['vid'], 'my-video.mp4', { type: 'video/mp4' }));
  form.append('postId', post.id);
  const up = await call('POST', '/api/media/upload', { form });
  assert.equal(up.status, 201, await up.clone().text());
  const data = await up.json();
  assert.match(data.item.storagePath, /^videos\/uploaded\//);
  assert.equal(data.post.mediaStatus, 'ready');
  assert.equal(data.post.waitingForVideo, false);
  assert.ok(data.post.videoUrl.includes('token=signed-token'));
});

test('assistant video instruction creates VIDEO REQUIRED drafts, never generates video', async () => {
  // Caption generation is mocked through the same fetch stub shape:
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: init.method || 'GET' });
    if (u.includes('/chat/completions')) {
      return Response.json({ choices: [{ message: { content: JSON.stringify({ items: [{ title: 'Reel idea', caption: 'Watch this', hashtags: ['ai'] }] }) } }] });
    }
    throw new Error(`Unexpected fetch: ${u}`);
  };
  const res = await call('POST', '/api/assistant/tasks', {
    body: { instruction: 'Prepare 1 post about a video lesson on AI characters' },
  });
  assert.equal(res.status, 201, await res.clone().text());
  const { task } = await res.json();
  assert.match(task.resultText, /VIDEO REQUIRED/);
  assert.equal(task.data.items[0].mediaRequirement, 'video');
  assert.equal(task.data.items[0].mediaStatus, 'waiting_for_video');
  assert.ok(!fetchCalls.some((c) => /video.*generat|generations/.test(c.url)), 'no video generation call');
});

test('failed upload is recorded as failed and replace retries it', async () => {
  supabaseFail = true;
  const form = new FormData();
  form.append('file', new File(['vid'], 'retry.mp4', { type: 'video/mp4' }));
  const res = await call('POST', '/api/media/upload', { form });
  assert.equal(res.status, 502);
  const list = await (await call('GET', '/api/media?filter=videos')).json();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].uploadStatus, 'failed');
  assert.match(list.items[0].error, /storage exploded/);

  supabaseFail = false;
  const form2 = new FormData();
  form2.append('file', new File(['vid2'], 'retry.mp4', { type: 'video/mp4' }));
  const rep = await call('POST', `/api/media/${list.items[0].id}/replace`, { form: form2 });
  assert.equal(rep.status, 200, await rep.clone().text());
  assert.equal((await rep.json()).item.uploadStatus, 'ready');
});

test('owner-only: media endpoints reject unauthenticated requests', async () => {
  for (const [method, path, opts] of [
    ['GET', '/api/media', {}],
    ['POST', '/api/media/upload', { form: new FormData() }],
    ['POST', '/api/media/generate-image', { body: { prompt: 'x' } }],
    ['GET', '/api/media/med_x/url', {}],
    ['DELETE', '/api/media/med_x', {}],
  ]) {
    const res = await worker.fetch(req(method, path, { ...opts, auth: false }), env);
    assert.equal(res.status, 401, `${method} ${path}`);
  }
});

test('delete detaches media and returns VIDEO REQUIRED post to waiting', async () => {
  const post = await createPost({ mediaRequirement: 'video' });
  const form = new FormData();
  form.append('file', new File(['vid'], 'v.mp4', { type: 'video/mp4' }));
  form.append('postId', post.id);
  const { item } = await (await call('POST', '/api/media/upload', { form })).json();
  const del = await call('DELETE', `/api/media/${item.id}`);
  assert.equal(del.status, 200);
  assert.ok(fetchCalls.some((c) => c.method === 'DELETE' && c.url.includes('/storage/v1/object/aivora-media')));
  const after = (await (await call('GET', `/api/content/${post.id}`)).json()).item;
  assert.equal(after.mediaStatus, 'waiting_for_video');
  assert.equal(after.videoUrl, null);
});

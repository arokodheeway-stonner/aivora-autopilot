import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadToSupabase, createSignedUrl, isSupabaseConfigured } from '../src/media/supabase.js';

const realFetch = globalThis.fetch;
function mockFetch(capture) {
  globalThis.fetch = async (url, init) => {
    capture.push({ url, headers: init.headers });
    return Response.json({ signedURL: '/object/sign/aivora-media/x?token=t' });
  };
}

test('sb_secret key: apikey header only, no Authorization Bearer', async () => {
  const calls = []; mockFetch(calls);
  try {
    const env = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test', SUPABASE_BUCKET: 'aivora-media', SUPABASE_BUCKET_PUBLIC: 'false' };
    assert.equal(isSupabaseConfigured(env), true);
    await uploadToSupabase(env, { path: 'images/uploaded/x.png', body: new Uint8Array([1]), contentType: 'image/png' });
    assert.equal(calls[0].headers.apikey, 'sb_secret_test');
    assert.equal(calls[0].headers.Authorization, undefined);
    const signed = await createSignedUrl(env, 'images/uploaded/x.png', 3600);
    assert.match(signed.url, /\/storage\/v1\/object\/sign\//);
    assert.equal(calls[1].headers.Authorization, undefined);
  } finally { globalThis.fetch = realFetch; }
});

test('legacy service_role JWT: both apikey and Authorization headers', async () => {
  const calls = []; mockFetch(calls);
  try {
    const env = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'eyJlegacy.jwt.key', SUPABASE_BUCKET: 'aivora-media' };
    await uploadToSupabase(env, { path: 'videos/uploaded/x.mp4', body: new Uint8Array([1]), contentType: 'video/mp4' });
    assert.equal(calls[0].headers.apikey, 'eyJlegacy.jwt.key');
    assert.equal(calls[0].headers.Authorization, 'Bearer eyJlegacy.jwt.key');
  } finally { globalThis.fetch = realFetch; }
});

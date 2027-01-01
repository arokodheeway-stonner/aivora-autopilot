import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateCaptions, generateStrategyPlanText, getAiConfig, GROQ_DEFAULT_MODEL } from '../src/ai/provider.js';

const realFetch = globalThis.fetch;
const env = (extra = {}) => ({ GROQ_API_KEY: 'gsk_test_secret', ...extra });
const okJson = (content) => Response.json({ choices: [{ message: { content } }] });

test('Groq endpoint, auth header, default model, JSON mode', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return okJson(JSON.stringify({ items: [{ title: 'T', caption: 'Hello creators', hashtags: ['AI'] }] }));
  };
  try {
    const items = await generateCaptions(env(), { topic: 'AI images' });
    assert.equal(items[0].caption, 'Hello creators');
    assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer gsk_test_secret');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.model, GROQ_DEFAULT_MODEL);
    assert.equal(body.response_format.type, 'json_object');
    assert.ok(!calls[0].init.body.includes('gsk_test_secret'));
  } finally { globalThis.fetch = realFetch; }
});

test('GROQ_MODEL env override + strategy JSON text', async () => {
  let seenModel;
  globalThis.fetch = async (url, init) => {
    seenModel = JSON.parse(init.body).model;
    return okJson('{"days":[]}');
  };
  try {
    const text = await generateStrategyPlanText(env({ GROQ_MODEL: 'openai/gpt-oss-20b' }), { system: 's', user: 'u' });
    assert.equal(text, '{"days":[]}');
    assert.equal(seenModel, 'openai/gpt-oss-20b');
    const cfg = await getAiConfig(env({ GROQ_MODEL: 'openai/gpt-oss-20b' }));
    assert.equal(cfg.provider, 'groq');
    assert.equal(cfg.groqConfigured, true);
  } finally { globalThis.fetch = realFetch; }
});

test('missing GROQ_API_KEY -> ai_not_configured, no fetch', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return okJson('x'); };
  try {
    await assert.rejects(generateCaptions({}, { topic: 'x' }), (e) => e.code === 'ai_not_configured');
    assert.equal(called, false);
  } finally { globalThis.fetch = realFetch; }
});

test('429 retried once then ai_rate_limited; key never in error', async () => {
  let n = 0;
  globalThis.fetch = async () => {
    n += 1;
    return new Response(JSON.stringify({ error: { message: 'slow down gsk_test_secret' } }),
      { status: 429, headers: { 'retry-after': '0' } });
  };
  try {
    await assert.rejects(generateCaptions(env(), { topic: 'x' }),
      (e) => e.code === 'ai_rate_limited' && !e.message.includes('gsk_test_secret'));
    assert.equal(n, 2);
  } finally { globalThis.fetch = realFetch; }
});

test('empty completion -> error, never silent empty content', async () => {
  globalThis.fetch = async () => okJson('   ');
  try {
    await assert.rejects(generateCaptions(env(), { topic: 'x' }), (e) => e.code === 'ai_provider_error');
  } finally { globalThis.fetch = realFetch; }
});

test('no old text provider endpoint remains in worker source', () => {
  const src = readFileSync(new URL('../src/ai/provider.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('api.openai.com'));
  assert.ok(!src.includes('gpt-4o'));
  assert.ok(src.includes('api.groq.com/openai/v1'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';

import worker from '../src/index.js';

// In-memory D1 stand-in: every lookup finds nothing (no owner, no sessions),
// so any request that gets past the auth guard would fail differently.
// No network, no Meta calls — publishing/reply/delete handlers are never
// reached because requireAuth rejects first.
function mockEnv() {
  const statement = {
    bind() { return statement; },
    async first() { return null; },
    async all() { return { results: [] }; },
    async run() { return { success: true }; },
  };
  return {
    DB: { prepare() { return statement; } },
    ALLOWED_ORIGIN: 'https://example.github.io',
  };
}

const PROTECTED = [
  ['GET', '/api/dashboard'],
  ['GET', '/api/content'],
  ['POST', '/api/content'],
  ['GET', '/api/settings'],
  ['PUT', '/api/settings'],
  ['POST', '/api/content/abc123/approve'],
  ['POST', '/api/content/abc123/publish-now'],
  ['POST', '/api/content/abc123/reject'],
  ['DELETE', '/api/content/abc123'],
  ['POST', '/api/autopilot/pause'],
  ['POST', '/api/ai/generate'],
  ['GET', '/api/analytics'],
  ['GET', '/api/notifications'],
  ['POST', '/api/auth/change-password'],
  ['GET', '/api/strategy/knowledge'],
  ['PUT', '/api/strategy/knowledge'],
  ['GET', '/api/strategy/plan'],
  ['POST', '/api/strategy/plan/generate'],
];

function req(method, path, headers = {}) {
  return new Request(`https://worker.test${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
  });
}

test('protected routes reject requests with no token (401)', async () => {
  for (const [method, path] of PROTECTED) {
    const res = await worker.fetch(req(method, path), mockEnv());
    assert.equal(res.status, 401, `${method} ${path} should be 401 without a token`);
    const body = await res.json();
    assert.equal(body.error, 'unauthorized', `${method} ${path} error code`);
  }
});

test('protected routes reject requests with a bad token (401)', async () => {
  for (const [method, path] of PROTECTED) {
    const res = await worker.fetch(
      req(method, path, { Authorization: 'Bearer not-a-real-session-token', 'X-CSRF-Token': 'nope' }),
      mockEnv(),
    );
    assert.equal(res.status, 401, `${method} ${path} should be 401 with a bad token`);
  }
});

test('health and auth status stay public', async () => {
  const health = await worker.fetch(req('GET', '/api/health'), mockEnv());
  assert.equal(health.status, 200);
  const status = await worker.fetch(req('GET', '/api/auth/status'), mockEnv());
  assert.equal(status.status, 200);
  const body = await status.json();
  assert.equal(body.authenticated, false);
  assert.equal(body.setupRequired, true);
});

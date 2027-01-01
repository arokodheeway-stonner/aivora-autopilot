import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyContent, canTransition } from '../src/publishing/classify.js';
import { isEligible, nextRetryAt } from '../src/scheduler/eligibility.js';
import { hashPassword, verifyPassword, evaluateLockout } from '../src/auth/auth.js';
import { encryptSecret, decryptSecret } from '../src/crypto.js';
import { detectRepetition } from '../src/ai/provider.js';

test('educational content is AUTO, pricing forces APPROVAL', () => {
  assert.equal(classifyContent({ category: 'ai-education', caption: 'How prompts work' }).classification, 'AUTO');
  assert.equal(classifyContent({ category: 'ai-education', caption: 'Course fee is ₦10,000, register now' }).classification, 'APPROVAL');
  assert.equal(classifyContent({ category: 'promotion', caption: 'Hello creators' }).classification, 'APPROVAL');
});

test('approval gating in eligibility', () => {
  const base = { id: '1', status: 'SCHEDULED', scheduledAt: '2020-01-01T00:00:00Z', classification: 'APPROVAL', approvedAt: null };
  assert.equal(isEligible(base, {}).eligible, false);
  assert.equal(isEligible({ ...base, approvedAt: '2020-01-01T00:00:00Z' }, {}).eligible, true);
  assert.equal(isEligible({ ...base, classification: 'AUTO' }, { autopilotPaused: true }).eligible, false);
});

test('retry backoff and transitions', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  assert.equal(nextRetryAt(1, now), '2026-01-01T00:05:00.000Z');
  assert.equal(nextRetryAt(2, now), '2026-01-01T00:15:00.000Z');
  assert.equal(nextRetryAt(3, now), null);
  assert.equal(canTransition('PENDING_APPROVAL', 'approve'), true);
  assert.equal(canTransition('PENDING_APPROVAL', 'publish-now'), false);
});

test('password hashing and lockout', async () => {
  const hash = await hashPassword('correct horse battery');
  assert.equal(await verifyPassword('correct horse battery', hash), true);
  assert.equal(await verifyPassword('wrong password', hash), false);
  const now = new Date();
  const failures = Array.from({ length: 5 }, () => now.toISOString());
  assert.equal(evaluateLockout(failures, now).locked, true);
  assert.equal(evaluateLockout(failures.slice(0, 4), now).locked, false);
});

test('AES-GCM secret round-trip', async () => {
  const env = { TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') };
  const stored = await encryptSecret(env, 'secret-token-value');
  assert.ok(!stored.includes('secret-token-value'));
  assert.equal(await decryptSecret(env, stored), 'secret-token-value');
});

test('repetition detection', () => {
  const previous = ['Learn AI image prompts by describing subject lighting and camera angle clearly'];
  assert.equal(detectRepetition(previous[0], previous).repetitive, true);
  assert.equal(detectRepetition('A completely different post about video editing timelines', previous).repetitive, false);
});

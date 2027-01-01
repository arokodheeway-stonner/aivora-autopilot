// Contract tests for worker/src/publishing/classify.js
//
// classifyContent({ category, caption, topic }, categoryModes?)
//   -> { classification: 'AUTO' | 'APPROVAL', reasons: string[] }
// canTransition(status, action) -> boolean
// STATUSES: string[]
//
// Safety invariant under test: routine educational content may AUTO-publish,
// but pricing / discount / promotion / uncertain claims ALWAYS require
// owner approval, whatever the category says.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyContent,
  canTransition,
  STATUSES,
} from '../worker/src/publishing/classify.js';

const EDUCATIONAL = {
  category: 'ai-education',
  topic: 'AI image prompting basics',
  caption:
    'Three ways to write a clearer AI image prompt: name the subject, ' +
    'describe the lighting, and choose a camera angle. Try one today ' +
    'and compare the result.',
};

test('routine educational content is AUTO', () => {
  const result = classifyContent(EDUCATIONAL);
  assert.equal(result.classification, 'AUTO');
  assert.ok(Array.isArray(result.reasons));
  assert.ok(result.reasons.length > 0);
  assert.ok(result.reasons.every((r) => typeof r === 'string' && r.length > 0));
});

test('pricing language forces APPROVAL even in an educational category', () => {
  const result = classifyContent({
    category: 'ai-education',
    topic: 'Next class',
    caption:
      'Our next class costs ₦10,000. Send a bank transfer to register ' +
      'and secure your seat.',
  });
  assert.equal(result.classification, 'APPROVAL');
  assert.ok(result.reasons.length > 0);
});

test('discount / promotion language forces APPROVAL', () => {
  const result = classifyContent({
    category: 'ai-education',
    topic: 'Special week',
    caption: '50% off this week only — limited slots, hurry, last chance!',
  });
  assert.equal(result.classification, 'APPROVAL');
});

test('promotion category requires APPROVAL even with a clean caption', () => {
  const result = classifyContent({
    category: 'promotion',
    topic: 'Academy',
    caption: 'A look inside our latest training session with new creators.',
  });
  assert.equal(result.classification, 'APPROVAL');
});

test('uncertain / guaranteed claims force APPROVAL', () => {
  const result = classifyContent({
    category: 'ai-education',
    topic: 'Earning with AI',
    caption:
      'This secret method is guaranteed to make money fast, with 100% ' +
      'proven results and no risk.',
  });
  assert.equal(result.classification, 'APPROVAL');
});

test('unknown categories are treated cautiously (APPROVAL)', () => {
  const result = classifyContent({
    category: 'some-brand-new-category',
    topic: 'Hello',
    caption: 'A gentle introduction to what we are building.',
  });
  assert.equal(result.classification, 'APPROVAL');
});

test('custom category mode override can make an AUTO category require approval', () => {
  // Same educational content that is AUTO by default...
  assert.equal(classifyContent(EDUCATIONAL).classification, 'AUTO');
  // ...must require approval when the owner overrides the category mode.
  const overridden = classifyContent(EDUCATIONAL, {
    'ai-education': 'APPROVAL',
  });
  assert.equal(overridden.classification, 'APPROVAL');
  assert.ok(overridden.reasons.length > 0);
});

test('STATUSES includes the core lifecycle states', () => {
  assert.ok(Array.isArray(STATUSES));
  for (const status of [
    'DRAFT',
    'PENDING_APPROVAL',
    'APPROVED',
    'SCHEDULED',
    'PUBLISHED',
    'FAILED',
    'REJECTED',
    'CANCELLED',
  ]) {
    assert.ok(STATUSES.includes(status), `STATUSES should include ${status}`);
  }
});

// The publish action is spelled 'publish' in the original contract and
// 'publish-now' in the implementation; accept whichever the module uses.
const publishAction = canTransition('SCHEDULED', 'publish')
  ? 'publish'
  : 'publish-now';

test('allowed status transitions', () => {
  assert.equal(canTransition('DRAFT', 'submit'), true);
  assert.equal(canTransition('PENDING_APPROVAL', 'approve'), true);
  assert.equal(canTransition('PENDING_APPROVAL', 'reject'), true);
  assert.equal(canTransition('APPROVED', 'schedule'), true);
  assert.equal(canTransition('SCHEDULED', 'cancel'), true);
  assert.equal(canTransition('SCHEDULED', publishAction), true);
});

test('approval cannot be bypassed via transitions', () => {
  // Content still waiting for approval must not be publishable.
  assert.equal(canTransition('PENDING_APPROVAL', publishAction), false);
  // Only pending content can be approved/rejected.
  assert.equal(canTransition('DRAFT', 'approve'), false);
  assert.equal(canTransition('APPROVED', 'reject'), false);
  assert.equal(canTransition('PUBLISHED', 'approve'), false);
});

test('terminal / invalid transitions are refused', () => {
  assert.equal(canTransition('PUBLISHED', publishAction), false);
  assert.equal(canTransition('PUBLISHED', 'schedule'), false);
  assert.equal(canTransition('PUBLISHED', 'cancel'), false);
  assert.equal(canTransition('REJECTED', publishAction), false);
  assert.equal(canTransition('CANCELLED', publishAction), false);
  assert.equal(canTransition('NO_SUCH_STATUS', 'approve'), false);
  assert.equal(canTransition('DRAFT', 'no-such-action'), false);
});

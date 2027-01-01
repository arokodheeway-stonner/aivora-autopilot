// Contract tests for worker/src/scheduler/eligibility.js
//
// isEligible(item, { now, autopilotEnabled, autopilotPaused })
//   -> boolean | { eligible: boolean, reason?: string, reasons?: string[] }
// nextRetryAt(attempt, fromDate) -> Date | string | number | null
//   (or retryDelayMs(attempt) -> number, if that is what is exported)
// idempotencyKey(item) -> string (deterministic)
//
// Safety invariants under test: paused/disabled autopilot publishes
// nothing, future items wait, APPROVAL-class content without approval
// never publishes, and retries back off instead of hammering Meta.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as eligibility from '../worker/src/scheduler/eligibility.js';

const { isEligible, idempotencyKey } = eligibility;

const NOW = new Date('2026-12-31T18:00:00.000Z'); // 19:00 Africa/Lagos
const PAST = new Date(NOW.getTime() - 5 * 60_000);
const FUTURE = new Date(NOW.getTime() + 60 * 60_000);

function makeItem(overrides = {}) {
  const scheduledAt = overrides.scheduledAt ?? PAST;
  return {
    id: 'item-1',
    status: 'SCHEDULED',
    classification: 'AUTO',
    approved: true,
    approvedAt: PAST.toISOString(),
    platforms: ['facebook', 'instagram'],
    scheduledAt: scheduledAt instanceof Date ? scheduledAt.toISOString() : scheduledAt,
    scheduled_at: scheduledAt instanceof Date ? scheduledAt.toISOString() : scheduledAt,
    retryCount: 0,
    ...overrides,
  };
}

function eligibleOf(result) {
  if (typeof result === 'boolean') return result;
  assert.ok(result && typeof result === 'object', 'isEligible should return a boolean or an object');
  assert.equal(typeof result.eligible, 'boolean');
  return result.eligible;
}

function reasonsOf(result) {
  if (!result || typeof result !== 'object') return [];
  if (Array.isArray(result.reasons)) return result.reasons;
  if (typeof result.reason === 'string' && result.reason) return [result.reason];
  return [];
}

const ON = { now: NOW, autopilotEnabled: true, autopilotPaused: false };

test('due, approved AUTO item is eligible', () => {
  assert.equal(eligibleOf(isEligible(makeItem(), ON)), true);
});

test('due APPROVAL-class item WITH approval is eligible', () => {
  const item = makeItem({
    classification: 'APPROVAL',
    approved: true,
    approvedAt: PAST.toISOString(),
  });
  assert.equal(eligibleOf(isEligible(item, ON)), true);
});

test('paused autopilot blocks publishing', () => {
  const result = isEligible(makeItem(), { ...ON, autopilotPaused: true });
  assert.equal(eligibleOf(result), false);
  assert.ok(reasonsOf(result).length > 0, 'blocked result should explain why');
});

test('disabled autopilot blocks publishing', () => {
  const result = isEligible(makeItem(), { ...ON, autopilotEnabled: false });
  assert.equal(eligibleOf(result), false);
});

test('future-scheduled item is not yet eligible', () => {
  const item = makeItem({ scheduledAt: FUTURE });
  assert.equal(eligibleOf(isEligible(item, ON)), false);
});

test('unapproved APPROVAL-class item is never eligible, even when due', () => {
  const item = makeItem({
    classification: 'APPROVAL',
    approved: false,
    approvedAt: null,
  });
  const result = isEligible(item, ON);
  assert.equal(eligibleOf(result), false);
  assert.ok(reasonsOf(result).length > 0);
});

test('PENDING_APPROVAL and DRAFT items are not eligible', () => {
  assert.equal(
    eligibleOf(isEligible(makeItem({ status: 'PENDING_APPROVAL' }), ON)),
    false,
  );
  assert.equal(eligibleOf(isEligible(makeItem({ status: 'DRAFT' }), ON)), false);
  assert.equal(
    eligibleOf(isEligible(makeItem({ status: 'PUBLISHED' }), ON)),
    false,
  );
});

test('idempotencyKey is deterministic for the same item', () => {
  const item = makeItem();
  const first = idempotencyKey(item);
  assert.equal(typeof first, 'string');
  assert.ok(first.length > 0);
  assert.equal(idempotencyKey(item), first);
  // A reloaded copy of the same item (e.g. next cron tick) keys identically.
  assert.equal(idempotencyKey({ ...item }), first);
  // Platform order must not change the key.
  assert.equal(
    idempotencyKey({ ...item, platforms: ['instagram', 'facebook'] }),
    first,
  );
});

test('idempotencyKey differs per item', () => {
  const a = idempotencyKey(makeItem({ id: 'item-1' }));
  const b = idempotencyKey(makeItem({ id: 'item-2' }));
  assert.notEqual(a, b);
});

test('retry backoff increases with attempt number', () => {
  if (typeof eligibility.retryDelayMs === 'function') {
    const d1 = eligibility.retryDelayMs(1);
    const d2 = eligibility.retryDelayMs(2);
    const d3 = eligibility.retryDelayMs(3);
    assert.ok(d1 > 0, 'first retry delay should be positive');
    assert.ok(d2 > d1, `delay should grow: ${d1} -> ${d2}`);
    assert.ok(d3 > d2, `delay should grow: ${d2} -> ${d3}`);
    return;
  }

  assert.equal(
    typeof eligibility.nextRetryAt,
    'function',
    'expected nextRetryAt(attempt, fromDate) or retryDelayMs(attempt) to be exported',
  );
  const toMs = (value) =>
    value instanceof Date ? value.getTime() : new Date(value).getTime();

  const first = eligibility.nextRetryAt(1, NOW);
  const second = eligibility.nextRetryAt(2, NOW);
  assert.ok(first != null, 'first retry should be scheduled');
  assert.ok(second != null, 'second retry should be scheduled');
  assert.ok(toMs(first) > NOW.getTime(), 'retry must be in the future');
  assert.ok(
    toMs(second) > toMs(first),
    `backoff should increase: ${first} -> ${second}`,
  );

  // A later attempt either backs off further or is exhausted (null) —
  // it must never retry sooner than the previous attempt.
  const third = eligibility.nextRetryAt(3, NOW);
  assert.ok(
    third === null || toMs(third) > toMs(second),
    'third attempt must back off further or be exhausted',
  );
});

// Contract tests for repetition detection.
//
// The backend exports detectRepetition from worker/src/ai/provider.js
// (checked on disk; there is no worker/src/ai/repetition.js).
//
// detectRepetition(text, previousTexts)
//   -> { similar | repetitive: boolean, warning?: string, ... }
// The helper below accepts either field name so the test encodes the
// behaviour, not the exact spelling.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { detectRepetition } from '../worker/src/ai/provider.js';

function similarOf(result) {
  assert.ok(result && typeof result === 'object', 'detectRepetition should return an object');
  const value =
    result.similar ?? result.repetitive ?? result.isSimilar ?? result.isRepetitive;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value > 0.5; // similarity score shape
  assert.fail(`no boolean similar/repetitive field in ${JSON.stringify(result)}`);
}

const PREVIOUS = [
  'Learn how to write better AI image prompts by describing the subject, ' +
    'the lighting, and the camera angle clearly every single time.',
  'Mama Bisi locked the secret room door while Daniel listened from the ' +
    'staircase in complete silence.',
];

test('near-duplicate caption is flagged as repetitive', () => {
  const result = detectRepetition(
    'Learn how to write better AI image prompts by describing the subject, ' +
      'the lighting, and the camera angle clearly every time.',
    PREVIOUS,
  );
  assert.equal(similarOf(result), true);
  if ('warning' in result) {
    assert.ok(result.warning, 'near-duplicate should carry a warning');
  }
});

test('exact duplicate caption is flagged as repetitive', () => {
  assert.equal(similarOf(detectRepetition(PREVIOUS[0], PREVIOUS)), true);
});

test('distinct caption passes without a repetition flag', () => {
  const result = detectRepetition(
    'Five free tools for editing short drama videos on your phone, ' +
      'from trimming scenes to adding clean captions for Facebook.',
    PREVIOUS,
  );
  assert.equal(similarOf(result), false);
  if ('warning' in result) {
    assert.ok(!result.warning, 'distinct caption should not carry a warning');
  }
});

test('no previous captions means nothing to repeat', () => {
  assert.equal(similarOf(detectRepetition(PREVIOUS[0], [])), false);
});

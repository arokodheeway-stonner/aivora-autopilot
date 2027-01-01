import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTENT_FORMATS, buildWritingSystemPrompt, enforceDailyFormatMix,
  evaluatePostQuality, formatInstruction, maxTokensForFormat,
  normalizeFormat, wordCount,
} from '../src/ai/writing.js';
import { generateCaptions } from '../src/ai/provider.js';
import { buildStrategyPrompt, parsePlanJson } from '../src/strategy/planner.js';

const realFetch = globalThis.fetch;
const env = { GROQ_API_KEY: 'gsk_test_secret' };
const okJson = (content) => Response.json({ choices: [{ message: { content } }] });

function longCaption(words = 900, seed = 'alpha') {
  const paras = [`Why does ${seed} consistency decide whether viewers believe your AI story?`];
  let count = wordCount(paras[0]);
  let i = 0;
  while (count < words - 25) {
    const p = `Section ${i + 1} explains ${seed}${i} character${i} reference${i} wardrobe${i} lighting${i} expression${i} with a practical example${i} beginners can copy in their next scene today carefully.`;
    paras.push(p);
    count += wordCount(p);
    i += 1;
  }
  paras.push('Try this in your next scene today. What do you think — which detail will you fix first? Comment below.');
  return paras.join('\n\n');
}

test('format mapping and length targets', () => {
  assert.equal(normalizeFormat('deep-educational'), 'deep_educational');
  assert.equal(normalizeFormat('', 'educational'), 'deep_educational');
  assert.equal(normalizeFormat('', 'tutorial'), 'tutorial');
  assert.equal(normalizeFormat('', 'storytelling'), 'thought_leadership');
  assert.equal(normalizeFormat('', 'question'), 'engagement_question');
  assert.equal(normalizeFormat('', 'promotional'), 'promotional');
  assert.deepEqual(
    [CONTENT_FORMATS.deep_educational.minWords, CONTENT_FORMATS.deep_educational.maxWords],
    [800, 1300],
  );
  assert.deepEqual(
    [CONTENT_FORMATS.tutorial.minWords, CONTENT_FORMATS.tutorial.maxWords], [600, 1000]);
  assert.deepEqual(
    [CONTENT_FORMATS.thought_leadership.minWords, CONTENT_FORMATS.thought_leadership.maxWords],
    [700, 1200]);
  assert.ok(CONTENT_FORMATS.engagement_question.maxWords <= 220);
  assert.ok(maxTokensForFormat('deep_educational') >= 2200);
});

test('daily mix: at most two long-form posts, night downgraded', () => {
  const entries = [
    { date: '2027-01-02', slot: 'morning', format: 'deep_educational', contentType: 'educational' },
    { date: '2027-01-02', slot: 'afternoon', format: 'tutorial', contentType: 'tutorial' },
    { date: '2027-01-02', slot: 'night', format: 'thought_leadership', contentType: 'storytelling' },
    { date: '2027-01-03', slot: 'morning', format: 'deep_educational', contentType: 'educational' },
  ];
  const mixed = enforceDailyFormatMix(entries);
  assert.equal(mixed.filter((e) => e.date === '2027-01-02'
    && CONTENT_FORMATS[e.format].longForm).length, 2);
  assert.equal(mixed[2].format, 'engagement_question');
  assert.equal(mixed[3].format, 'deep_educational');
});

test('writing prompt carries analysis, structure, honesty and length rules', () => {
  const system = buildWritingSystemPrompt({ brandVoice: 'Warm teacher' });
  for (const phrase of [
    'BEFORE WRITING', 'target audience', 'logical outline', 'powerful hook',
    'one clear central idea', 'numbered steps', 'call to action',
    'Never invent offers, prices', 'No unsupported statistics',
    'No fake personal experiences', 'micro-dramas', 'Warm teacher',
  ]) assert.ok(system.includes(phrase), phrase);
  assert.ok(formatInstruction('deep_educational').includes('800–1300 words'));
  assert.ok(formatInstruction('engagement_question').includes('40–220 words'));
});

test('strategy prompt is outline-first with format mix rules', () => {
  const slots = [{ planDate: '2027-01-02', slot: 'morning', localTime: '08:00' }];
  const { system } = buildStrategyPrompt({
    knowledge: { businessDescription: 'Academy', brandVoiceNotes: '' },
    brandVoice: '', recent: { published: [], upcoming: [], snapshots: [] },
    slots, categoryIds: ['ai-education', 'promotion'],
  });
  assert.ok(system.includes('PLANNING ONLY'));
  assert.ok(system.includes('Do NOT write full captions'));
  assert.ok(system.includes('at most TWO long-form posts per day'));
  assert.ok(system.includes('deep_educational: 800–1300 words'));
  assert.ok(system.includes('"outline"'));
  const plan = parsePlanJson(JSON.stringify({
    days: [{ date: '2027-01-02', slots: [{
      slot: 'morning', topic: 'T', outline: 'hook; sections; CTA',
      contentType: 'educational', format: 'deep_educational',
    }] }],
  }));
  assert.equal(plan.entries[0].format, 'deep_educational');
  assert.equal(plan.entries[0].caption, '');
});

test('QC: strong long post passes; weak, fake-claim and emoji-spam fail', () => {
  const strong = evaluatePostQuality({ caption: longCaption(900), format: 'deep_educational' });
  assert.equal(strong.pass, true, JSON.stringify(strong));
  assert.ok(strong.wordCount >= 800 && strong.wordCount <= 1300);

  const weak = evaluatePostQuality({
    caption: 'AI is amazing. In today\'s fast-paced world, delve into this game-changer!',
    format: 'deep_educational',
  });
  assert.equal(weak.pass, false);
  assert.ok(weak.issues.some((i) => i.includes('word count')));
  assert.ok(weak.issues.some((i) => i.includes('generic AI phrase')));

  const fake = evaluatePostQuality({
    caption: `${longCaption(850, 'beta')}\n\nMy students earned ₦500,000 per month, guaranteed income for everyone.`,
    format: 'deep_educational',
  });
  assert.equal(fake.pass, false);
  assert.ok(fake.issues.some((i) => i.includes('earnings') || i.includes('guaranteed')));

  const spam = evaluatePostQuality({
    caption: '🚀🔥✨🎉💡📈🎬🌟 What do you think?',
    format: 'engagement_question',
  });
  assert.equal(spam.pass, false);

  const repeat = evaluatePostQuality({
    caption: longCaption(900, 'gamma'), format: 'deep_educational',
    recentTexts: [longCaption(900, 'gamma')],
  });
  assert.equal(repeat.pass, false);
});

test('manual generation: long caption intact, token budget, prompt rules', async () => {
  const calls = [];
  const caption = longCaption(950, 'delta');
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return okJson(JSON.stringify({ items: [{ title: 'T', caption, hashtags: ['AI'] }] }));
  };
  try {
    const items = await generateCaptions(env, { topic: 'Consistent characters' });
    assert.equal(items[0].caption, caption);
    assert.equal(items[0].format, 'deep_educational');
    assert.ok(items[0].wordCount >= 800);
    assert.equal(items[0].quality.pass, true);
    assert.ok(calls[0].max_tokens >= 2200, `max_tokens ${calls[0].max_tokens}`);
    const prompt = JSON.stringify(calls[0].messages);
    assert.ok(prompt.includes('800–1300 words'));
    assert.ok(prompt.includes('BEFORE WRITING'));
    assert.equal(calls.length, 1, 'no rewrite needed for a passing post');
  } finally { globalThis.fetch = realFetch; }
});

test('weak draft triggers exactly one QC rewrite', async () => {
  let n = 0;
  globalThis.fetch = async () => {
    n += 1;
    const caption = n === 1
      ? 'Short generic caption about AI tools for creators today.'
      : longCaption(900, 'epsilon');
    return okJson(JSON.stringify({ items: [{ title: 'T', caption, hashtags: [] }] }));
  };
  try {
    const items = await generateCaptions(env, { topic: 'AI tools' });
    assert.equal(n, 2, 'one original + one rewrite, bounded');
    assert.equal(items[0].quality.pass, true);
    assert.ok(items[0].wordCount >= 800);
  } finally { globalThis.fetch = realFetch; }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeCaptionText, buildWritingSystemPrompt, evaluatePostQuality } from '../src/ai/writing.js';
import { captionWithHashtags } from '../src/meta/meta.js';

test('bold and italic markdown stripped, text kept', () => {
  assert.equal(sanitizeCaptionText('**Step 1:** Start *today*, not _tomorrow_.'),
    'Step 1: Start today, not tomorrow.');
  assert.equal(sanitizeCaptionText('***Very important*** and __also bold__'),
    'Very important and also bold');
});

test('headings, bullets, rules, quotes, code and links cleaned', () => {
  const input = [
    '## The real lesson', '',
    '- First point', '* Second **bold** point', '+ Third point', '',
    '---', '',
    '> A quoted line', '',
    'Use `this tool` and read [the guide](https://example.com/guide).',
  ].join('\n');
  const out = sanitizeCaptionText(input);
  assert.match(out, /^The real lesson/);
  assert.match(out, /• First point/);
  assert.match(out, /• Second bold point/);
  assert.match(out, /• Third point/);
  assert.doesNotMatch(out, /---/);
  assert.match(out, /^A quoted line$/m);
  assert.match(out, /Use this tool and read the guide \(https:\/\/example\.com\/guide\)\./);
  assert.doesNotMatch(out, /[*#`>]/);
});

test('numbered lists, hashtags, emojis, naira and URLs preserved', () => {
  const input = 'Try this 🚀\n\n1. Open the app\n2. Pay ₦10,000 only if you choose\n3. Visit https://example.com/a_b_c\n\n#AivoraAcademy #AI';
  assert.equal(sanitizeCaptionText(input), input);
});

test('legitimate asterisks preserved', () => {
  assert.equal(sanitizeCaptionText('2*3 equals 6, and it is a 5* rating.'), '2*3 equals 6, and it is a 5* rating.');
  assert.equal(sanitizeCaptionText('A 5* hotel for ₦50,000.'), 'A 5* hotel for ₦50,000.');
});

test('stray asterisk artifacts removed', () => {
  assert.equal(sanitizeCaptionText('**Note: this matters**'), 'Note: this matters');
  assert.equal(sanitizeCaptionText('**Unclosed bold start'), 'Unclosed bold start');
  assert.equal(sanitizeCaptionText('Trailing artifact**'), 'Trailing artifact');
});

test('emoji unicode intact and not forced', () => {
  const withEmoji = sanitizeCaptionText('**Great work** 🎉🇳🇬 keep going 💪🏾');
  assert.equal(withEmoji, 'Great work 🎉🇳🇬 keep going 💪🏾');
  assert.equal(sanitizeCaptionText('Plain post, no emoji.'), 'Plain post, no emoji.');
});

test('sanitizer is idempotent and long-form structure intact', () => {
  const paras = Array.from({ length: 8 }, (_, i) =>
    `**Section ${i + 1}**\n\nThis is paragraph ${i + 1} with *emphasis* and enough words to read naturally on Facebook mobile today.`);
  const once = sanitizeCaptionText(paras.join('\n\n'));
  assert.equal(sanitizeCaptionText(once), once);
  assert.doesNotMatch(once, /\*/);
  assert.equal(once.split(/\n\s*\n/).length, 16);
});

test('publish-time captionWithHashtags strips legacy markdown', () => {
  const out = captionWithHashtags({ caption: '**Hello** *world* 🚀', hashtags: ['Aivora'] });
  assert.equal(out, 'Hello world 🚀\n\n#Aivora');
});

test('prompt forbids markdown; QC scores sanitized text', () => {
  const prompt = buildWritingSystemPrompt({});
  assert.match(prompt, /PLAIN TEXT ONLY/);
  assert.match(prompt, /no \*\*bold\*\*/);
  assert.match(prompt, /FACEBOOK DOES NOT RENDER MARKDOWN/);
  const q = evaluatePostQuality({
    caption: '**Short** post with a question for you today, what do you think about this idea please?',
    format: 'engagement_question',
  });
  assert.ok(q.wordCount > 10);
});

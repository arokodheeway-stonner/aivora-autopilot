// Long-form writing standards for AIVORA AUTOPILOT (shared by the strategy
// planner, manual caption generation and the assistant). Pure helpers only:
// prompts, format/length rules and deterministic quality control. The Groq
// calls themselves live in provider.js; scheduling decisions in planner.js.

// Word-set Jaccard similarity (kept here to avoid a provider<->writing cycle).
function wordSet(text) {
  return new Set(String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter((x) => x.length > 2));
}
export function captionSimilarity(a, b) {
  const setA = wordSet(a); const setB = wordSet(b);
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const word of setA) if (setB.has(word)) intersection += 1;
  return intersection / (setA.size + setB.size - intersection);
}

// --- formats & length targets ------------------------------------------------

export const CONTENT_FORMATS = {
  deep_educational: { label: 'Deep educational', minWords: 800, maxWords: 1300, longForm: true },
  tutorial: { label: 'Detailed tutorial', minWords: 600, maxWords: 1000, longForm: true },
  thought_leadership: { label: 'Thought leadership', minWords: 700, maxWords: 1200, longForm: true },
  announcement: { label: 'Announcement', minWords: 40, maxWords: 180, longForm: false },
  engagement_question: { label: 'Engagement question', minWords: 40, maxWords: 220, longForm: false },
  promotional: { label: 'Promotional', minWords: 250, maxWords: 900, longForm: false },
};
export const FORMAT_IDS = Object.keys(CONTENT_FORMATS);
export const MAX_LONG_FORM_PER_DAY = 2;

const FORMAT_BY_CONTENT_TYPE = {
  educational: 'deep_educational',
  tutorial: 'tutorial',
  tips: 'tutorial',
  storytelling: 'thought_leadership',
  question: 'engagement_question',
  discussion: 'engagement_question',
  promotional: 'promotional',
  promotion: 'promotional',
  announcement: 'announcement',
};

/** Resolve a valid format id from an explicit format or a content type. */
export function normalizeFormat(format, contentType) {
  const f = String(format || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (FORMAT_IDS.includes(f)) return f;
  const t = String(contentType || '').trim().toLowerCase();
  return FORMAT_BY_CONTENT_TYPE[t] || 'deep_educational';
}

export function formatTarget(format) {
  return CONTENT_FORMATS[normalizeFormat(format)];
}

export function isLongForm(format) {
  return formatTarget(format).longForm;
}

/**
 * Enforce the daily depth mix: at most MAX_LONG_FORM_PER_DAY long-form
 * posts per plan date. Extra long-form slots (latest in the day first —
 * the night example/discussion slot) are downgraded to a concise
 * engagement format so the day stays readable. Mutates copies, returns
 * the adjusted entries in the original order.
 */
export function enforceDailyFormatMix(entries) {
  const out = entries.map((e) => ({ ...e, format: normalizeFormat(e.format, e.contentType) }));
  const byDate = new Map();
  out.forEach((e, i) => {
    const key = e.date || e.planDate || 'undated';
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push(i);
  });
  const slotRank = { morning: 0, afternoon: 1, night: 2 };
  for (const indexes of byDate.values()) {
    const longIdx = indexes
      .filter((i) => isLongForm(out[i].format))
      .sort((a, b) => (slotRank[out[b].slot] ?? 1) - (slotRank[out[a].slot] ?? 1));
    for (const i of longIdx.slice(0, Math.max(0, longIdx.length - MAX_LONG_FORM_PER_DAY))) {
      out[i] = {
        ...out[i],
        format: 'engagement_question',
        contentType: ['question', 'discussion'].includes(out[i].contentType)
          ? out[i].contentType : 'discussion',
        formatAdjusted: true,
      };
    }
  }
  return out;
}

/**
 * Groq completion budget for one post. ~1.9 tokens/word covers English
 * plus JSON escaping overhead; long-form gets headroom so a 1,300-word
 * post is never truncated mid-sentence.
 */
export function maxTokensForFormat(format, count = 1) {
  const t = formatTarget(format);
  const perPost = Math.ceil(t.maxWords * 1.9) + 350;
  return Math.min(perPost * Math.max(1, count), 8000);
}

// --- word counting -----------------------------------------------------------

export function wordCount(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  return String(text || '').trim() ? words.length : 0;
}

// --- prompts -----------------------------------------------------------------

export const AIVORA_DIRECTION = [
  'AIVORA AI Creator Academy teaches beginners practical AI creation:',
  'AI education, AI image creation and editing, AI video creation, AI animation,',
  'AI storytelling and micro-dramas, AI tools and workflows, digital content',
  'creation, freelancing and creative business opportunities, and building',
  'skills that adapt as technology changes.',
].join(' ');

/**
 * Shared system prompt: persona, pre-writing analysis, structure, honesty
 * rules. Used by every caption-producing path so quality is consistent.
 */
export function buildWritingSystemPrompt({ brandVoice = '', knowledge = null } = {}) {
  const lines = [
    'You are the content writer for AIVORA AI Creator Academy on Facebook.',
    'Write like an experienced educator, marketer and storyteller explaining something important to beginners: warm, clear, natural Nigerian-friendly English, conversational but professional. Never sound like a generic AI caption generator.',
    AIVORA_DIRECTION,
    '',
    'BEFORE WRITING (do this analysis internally; never output it):',
    '1. Understand the topic and the one clear central idea.',
    '2. Identify the target audience and what they already know.',
    '3. Identify the problem, opportunity or question being addressed.',
    '4. Decide what readers should learn or do after reading.',
    '5. Build a logical outline before writing a single paragraph.',
    '6. Check the recent-post history provided and avoid repeating its topics, angles, openings or phrasing.',
    '',
    'STRUCTURE (for educational / tutorial / thought-leadership posts):',
    '- Open with a powerful hook that creates curiosity: a strong statement, a relatable situation, or a thought-provoking question. No throat-clearing.',
    '- Introduce one clear central idea early.',
    '- Explain in depth with natural, conversational language; break complex ideas into understandable sections separated by blank lines.',
    '- Develop the argument with practical, realistic examples and relatable situations (clearly illustrative, never presented as real events).',
    '- Use numbered steps with detailed explanations when teaching a process.',
    '- Use strong transitions so each section earns the next.',
    '- End with a meaningful conclusion and one relevant call to action (a question to answer, a small step to try, or an invitation to follow/learn more).',
    '',
    'HONESTY RULES (absolute):',
    '- Never invent offers, prices, discounts, registration links, dates or events. Use only facts given in the business knowledge provided; if a detail is not provided, do not state it.',
    '- No unsupported statistics, no "studies show", no invented research.',
    '- No fake personal experiences, testimonials, student results, earnings or business achievements. Never pretend the owner experienced something they did not provide.',
    '- No guaranteed-income or get-rich promises. Talk about skills and opportunities honestly.',
    '- Avoid generic AI phrases ("in today\'s fast-paced world", "delve into", "unlock the power", "game-changer", "revolutionize", "look no further", "it\'s important to note", "in conclusion"), repetitive motivational filler, empty paragraphs and padding. Every paragraph must add value; never stretch a post with repetition.',
    '- Emojis: none by default; at most one or two where they genuinely help, never forced into every post. Hashtags go in the hashtags field, not stuffed into the text.',
    '',
    'PLAIN TEXT ONLY — FACEBOOK DOES NOT RENDER MARKDOWN:',
    '- Never use Markdown syntax: no **bold**, no *italic* or _italic_, no # headings, no `code`, no [text](url) links, no --- rules, no > quotes. Facebook shows those symbols literally as asterisks and hashes.',
    '- Structure with blank lines between paragraphs and short section lines in plain words. Numbered steps as plain "1." "2." "3." lines. Bullets, if needed, as simple "•" lines.',
    '- For emphasis, use word choice and sentence rhythm; ALL-CAPS only sparingly for a short phrase if truly needed.',
    '- Write URLs out in full as plain text. Keep valid emojis as real emoji characters.',
    brandVoice ? `Brand voice: ${brandVoice}` : '',
    knowledge?.brandVoiceNotes ? `Brand voice notes: ${knowledge.brandVoiceNotes}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

export function formatInstruction(format) {
  const t = formatTarget(format);
  const id = normalizeFormat(format);
  const base = `Format: ${id} (${t.label}). Target length: ${t.minWords}–${t.maxWords} words.`;
  switch (id) {
    case 'deep_educational':
      return `${base} A detailed, thoughtful teaching post: hook, central idea, deep explanation with examples, sections, conclusion and CTA. Depth over brevity, but no padding.`;
    case 'tutorial':
      return `${base} A practical step-by-step tutorial: why it matters, numbered steps each explained in detail, common mistakes, a small practice task, conclusion and CTA.`;
    case 'thought_leadership':
      return `${base} A reflective, persuasive thought-leadership post: strong opening, honest storytelling, a clear point of view, lessons the reader can apply, conclusion and CTA.`;
    case 'announcement':
      return `${base} Concise and direct: what is happening, who it is for, what to do next. Only facts provided — invent nothing.`;
    case 'engagement_question':
      return `${base} Concise but meaningful: a short relatable setup (2–4 short paragraphs), then one genuine question that invites real answers. Do not write an essay.`;
    case 'promotional':
      return `${base} Persuasive and detailed where appropriate, honest about what is offered, who it helps and what readers will learn. Only use offer/price/link details explicitly provided; never invent them or promise income.`;
    default:
      return base;
  }
}

export function knowledgeBlock(knowledge) {
  if (!knowledge) return '';
  const lines = [
    '## Business knowledge (the ONLY source of business facts — invent nothing beyond this)',
    knowledge.businessDescription ? `Description: ${knowledge.businessDescription}` : '',
    knowledge.goals ? `Goals: ${knowledge.goals}` : '',
    knowledge.projects ? `Projects: ${knowledge.projects}` : '',
    knowledge.productsServices ? `Products/services: ${knowledge.productsServices}` : '',
    knowledge.targetAudience ? `Target audience: ${knowledge.targetAudience}` : '',
    knowledge.links ? `Links: ${knowledge.links}` : '',
    knowledge.materialsText ? `Owner materials:\n${String(knowledge.materialsText).slice(0, 4000)}` : '',
  ].filter(Boolean);
  return lines.length > 1 ? lines.join('\n') : '';
}

// --- plain-text sanitizer ----------------------------------------------------
// Facebook does not render Markdown: literal **bold**, *italic*, # headings
// etc. appear as asterisks/symbols in the published post. Groq returns
// Markdown despite instructions, so every generated caption is cleaned here
// before QC/save/schedule, and again at publish time for legacy rows.
// Idempotent. Preserves emojis, hashtags, numbered lists, URLs, ₦ amounts
// and legitimate asterisks (e.g. "2*3", "5* rating").

export function sanitizeCaptionText(value) {
  let text = String(value ?? '').replace(/\r\n?/g, '\n');
  if (!text) return '';
  // Protect escaped literal characters (\*, \_, \#, \`) from stripping.
  const ESCAPED = '\uE000';
  text = text.replace(/\\([*_#`])/g, `${ESCAPED}$1`);
  // Code fences: drop the fence lines, keep the content.
  text = text.replace(/^[ \t]*```[^\n]*$/gm, '');
  // Images ![alt](url) -> alt; links [text](url) -> text (url).
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/g,
    (m, label, url) => (label.trim() === url ? url : `${label} (${url})`));
  // Line-level Markdown: horizontal rules, headings, blockquotes, bullets.
  text = text
    .replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, '')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/^([ \t]*)[-*+][ \t]+/gm, '$1• ');
  // Inline emphasis. Bold first, then italic; delimiters must hug text so
  // spaced asterisks (multiplication, ratings) are left alone.
  text = text
    .replace(/\*\*\*([^\s*][^*]*?)\*\*\*/g, '$1')
    .replace(/___([^\s_][^_]*?)___/g, '$1')
    .replace(/\*\*([^\s*][^*]*?)\*\*/g, '$1')
    .replace(/__([^\s_][^_]*?)__/g, '$1')
    .replace(/~~([^\s~][^~]*?)~~/g, '$1')
    .replace(/(?<![\w*])\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?![\w*])/g, '$1')
    .replace(/(?<![\w])_([^\s_][^_]*?[^\s_]|[^\s_])_(?![\w])/g, '$1')
    .replace(/``([^`]+)``/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1');
  // Stray emphasis artifacts: leftover ** / __ pairs and lone * at line
  // edges. Single asterisks between digits/words (2*3, 5* rating) survive.
  text = text
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/^[ \t]*\*[ \t]*$/gm, '')
    .replace(/(\S)\*[ \t]*$/gm, (m, ch) => (/\d/.test(ch) ? m : ch))
    .replace(/^[ \t]*\*(\S)/gm, '$1');
  // Tidy whitespace: no trailing spaces, max one blank line between blocks.
  text = text
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.replace(new RegExp(`${ESCAPED}([*_#\`])`, 'g'), '$1');
}

// --- deterministic quality control -------------------------------------------

const GENERIC_PHRASES = [
  "in today's fast-paced world", 'in todays fast-paced world', 'delve into',
  'unlock the power', 'game-changer', 'game changer', 'revolutionize',
  'revolutionise', 'look no further', "it's important to note",
  'it is important to note', 'in conclusion', 'ever-evolving landscape',
  'digital landscape', 'take your content to the next level',
  'supercharge your', 'elevate your', 'harness the power',
  'the world of ai is', 'as we all know', 'needless to say',
];

const FAKE_CLAIM_PATTERNS = [
  { re: /\bguarantee[ds]?\b[^.]{0,40}\b(income|money|earnings?|results?|success)\b/i, label: 'guaranteed income/results claim' },
  { re: /\b(earn|make|making)\s+(₦|ngn|naira|\$|usd)?\s?[\d,]+(\.\d+)?\s*(k|m|million|thousand)?\b[^.]{0,30}\b(per|a|every)\s+(day|week|month)\b/i, label: 'specific earnings claim' },
  { re: /\b(my|our)\s+(student|students|client|clients)\b[^.]{0,60}\b(earned|made|achieved|got|now)\b/i, label: 'invented student/client result' },
  { re: /\bstudies show\b|\bresearch (shows|proves)\b|\bstatistics show\b|\baccording to (a|recent) (study|research|survey)\b/i, label: 'unsupported research/statistic claim' },
  { re: /\b\d{1,3}\s?%\s+of\s+(people|creators|businesses|nigerians|users)\b/i, label: 'unsupported percentage statistic' },
  { re: /\bget rich\b|\bpassive income on autopilot\b|\bmoney while you sleep\b/i, label: 'get-rich promise' },
  { re: /\bwhen i (started|was|first)\b[^.]{0,50}\b(i|we)\s+(earned|made|had|was broke|struggled)\b/i, label: 'invented personal experience' },
];

const CTA_PATTERN = /(\?|comment|share|save this|try (this|it)|start (today|now|with)|follow|join|tell (me|us)|what do you think|which|have you|drop your)/i;

export function countEmojis(text) {
  const matches = String(text || '').match(/\p{Extended_Pictographic}/gu);
  return matches ? matches.length : 0;
}

/**
 * Deterministic QC for a generated post. Returns
 * { pass, score (0-100), issues: [..], wordCount, target: {minWords,maxWords} }
 * Hard fails: far outside length target, fake-claim patterns, repetition,
 * emoji spam. Soft issues lower the score; pass needs score >= 70 and no
 * hard fail. The planner allows ONE Groq rewrite when this fails.
 */
export function evaluatePostQuality({ caption, format, recentTexts = [] } = {}) {
  const id = normalizeFormat(format);
  const target = CONTENT_FORMATS[id];
  const text = sanitizeCaptionText(caption);
  const words = wordCount(text);
  const issues = [];
  let hardFail = false;
  let score = 100;

  if (!text) {
    return { pass: false, score: 0, issues: ['empty caption'], wordCount: 0, target, format: id };
  }
  // Length: hard fail well outside range, soft penalty near the edges.
  if (words < target.minWords * 0.75 || words > target.maxWords * 1.25) {
    hardFail = true;
    issues.push(`word count ${words} is far outside the ${target.minWords}–${target.maxWords} target for ${id}`);
    score -= 40;
  } else if (words < target.minWords || words > target.maxWords) {
    issues.push(`word count ${words} is outside the ${target.minWords}–${target.maxWords} target for ${id}`);
    score -= 15;
  }
  const lower = text.toLowerCase();
  for (const phrase of GENERIC_PHRASES) {
    if (lower.includes(phrase)) {
      issues.push(`generic AI phrase: "${phrase}"`);
      score -= 12;
    }
  }
  for (const { re, label } of FAKE_CLAIM_PATTERNS) {
    if (re.test(text)) {
      hardFail = true;
      issues.push(`possible ${label} — remove unless the owner provided this fact`);
      score -= 35;
    }
  }
  const emojis = countEmojis(text);
  if (emojis > 3 || (words > 0 && emojis / words > 1 / 150)) {
    hardFail = emojis > 6;
    issues.push(`too many emojis (${emojis})`);
    score -= 15;
  }
  const paragraphs = text.split(/\n\s*\n/).filter((p) => p.trim());
  if (target.longForm && paragraphs.length < 5) {
    issues.push(`long-form post needs clear sections (only ${paragraphs.length} paragraph(s))`);
    score -= 15;
  }
  if (!target.longForm && id !== 'announcement' && paragraphs.length < 2 && words > 80) {
    issues.push('post is one dense block; break it into short paragraphs');
    score -= 8;
  }
  const hook = paragraphs[0] || '';
  if (target.longForm && (wordCount(hook) < 5 || wordCount(hook) > 90)) {
    issues.push('opening hook is missing or buried in a long first paragraph');
    score -= 10;
  }
  const tail = paragraphs.slice(-2).join('\n');
  if (!CTA_PATTERN.test(tail)) {
    issues.push('no clear call to action or closing question');
    score -= 12;
  }
  // Repetition vs recent/planned content.
  let maxSimilarity = 0;
  for (const recent of recentTexts) {
    maxSimilarity = Math.max(maxSimilarity, captionSimilarity(text, recent));
  }
  if (maxSimilarity >= 0.55) {
    hardFail = true;
    issues.push(`too similar to recent content (similarity ${maxSimilarity.toFixed(2)})`);
    score -= 35;
  } else if (maxSimilarity >= 0.4) {
    issues.push(`noticeably similar to recent content (similarity ${maxSimilarity.toFixed(2)})`);
    score -= 12;
  }
  score = Math.max(0, Math.min(100, score));
  return {
    pass: !hardFail && score >= 70,
    score,
    issues,
    wordCount: words,
    target,
    format: id,
    similarity: Number(maxSimilarity.toFixed(3)),
  };
}

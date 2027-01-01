// Text generation: Groq ONLY (official OpenAI-compatible endpoint).
// Key exclusively from the GROQ_API_KEY Worker secret; model from the
// GROQ_MODEL Worker variable (default below). The key is never returned
// to the frontend, logged, stored in the DB, or included in errors.
// Image generation is a SEPARATE integration (Groq has no image models):
// it keeps its existing provider config (Settings-stored key / legacy
// AI_API_KEY secret + image model) and is clearly separated below.

import { decryptSecret } from '../crypto.js';
import { ApiError } from '../http.js';
import {
  buildWritingSystemPrompt, captionSimilarity, evaluatePostQuality,
  formatInstruction, knowledgeBlock, maxTokensForFormat, normalizeFormat,
  sanitizeCaptionText,
} from './writing.js';
export { captionSimilarity } from './writing.js';

export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const GROQ_DEFAULT_MODEL = 'openai/gpt-oss-120b';
const GROQ_TIMEOUT_MS = 30_000;

export async function getAiConfig(env) {
  const row = env.DB
    ? await env.DB.prepare('SELECT * FROM ai_provider_config WHERE id = 1').first()
    : null;
  // Image-provider key only (separate integration, unchanged behaviour).
  let imageApiKey = null;
  if (row?.encrypted_api_key) {
    try { imageApiKey = await decryptSecret(env, row.encrypted_api_key); } catch { imageApiKey = null; }
  } else if (env.AI_API_KEY) {
    imageApiKey = env.AI_API_KEY;
  }
  const groqApiKey = env.GROQ_API_KEY || null;
  return {
    provider: 'groq',
    baseUrl: GROQ_BASE_URL,
    model: String(env.GROQ_MODEL || '').trim() || GROQ_DEFAULT_MODEL,
    groqConfigured: Boolean(groqApiKey),
    apiKey: groqApiKey, // internal only — never serialised (see settingsView)
    temperature: row?.temperature ?? 0.7,
    maxTokens: row?.max_tokens ?? 1200,
    // Separate image integration:
    imageBaseUrl: (row?.base_url || '').replace(/\/+$/, ''),
    imageModel: env.AI_IMAGE_MODEL || row?.image_model || '',
    imageApiKey,
    hasStoredKey: Boolean(row?.encrypted_api_key),
    hasSecretKey: Boolean(env.GROQ_API_KEY),
  };
}

function requireConfigured(config) {
  if (!config.groqConfigured) {
    throw new ApiError(
      503,
      'ai_not_configured',
      'Groq is not configured. Add the GROQ_API_KEY Worker secret in Cloudflare (Workers & Pages > aivora-autopilot > Settings > Variables and Secrets).',
    );
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function groqFetch(config, path, init = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(`${GROQ_BASE_URL}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
          ...(init.headers || {}),
        },
      });
    } catch (err) {
      clearTimeout(timer);
      if (err.name === 'AbortError') {
        throw new ApiError(504, 'ai_timeout', 'Groq request timed out. Please try again.');
      }
      lastError = new ApiError(502, 'ai_provider_unreachable', 'Could not reach Groq. Please try again.');
      if (attempt === 0) { await sleep(1000); continue; }
      throw lastError;
    }
    clearTimeout(timer);
    if (response.ok) return response;
    // Error bodies are never echoed (could contain sensitive detail);
    // status only.
    if (response.status === 429 || response.status >= 500) {
      if (attempt === 0) {
        const retryAfter = Number(response.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 5000)
          : 1500;
        await sleep(waitMs);
        continue;
      }
      if (response.status === 429) {
        throw new ApiError(429, 'ai_rate_limited',
          'Groq rate limit reached. Wait a moment and try again; nothing was published.');
      }
    }
    throw new ApiError(502, 'ai_provider_error',
      `Groq request failed (HTTP ${response.status}). Check GROQ_MODEL and the GROQ_API_KEY secret.`);
  }
  throw lastError || new ApiError(502, 'ai_provider_error', 'Groq request failed.');
}

async function chatCompletion(env, messages, { jsonMode = false, maxTokens } = {}) {
  const config = await getAiConfig(env);
  requireConfigured(config);
  const response = await groqFetch(config, '/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: config.model,
      messages,
      temperature: config.temperature,
      max_tokens: maxTokens || config.maxTokens,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
  });
  const data = await response.json().catch(() => null);
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiError(502, 'ai_provider_error', 'Groq returned no content; nothing was saved or published.');
  }
  return { content, model: config.model };
}

export async function testAiConnection(env) {
  const config = await getAiConfig(env);
  requireConfigured(config);
  await groqFetch(config, '/models', { method: 'GET' });
  return { ok: true, provider: 'groq', baseUrl: GROQ_BASE_URL, model: config.model };
}

function parseGeneratedJson(content) {
  const cleaned = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Last resort: extract the outermost JSON object/array.
    const start = Math.min(...['{', '['].map((c) => {
      const i = cleaned.indexOf(c);
      return i === -1 ? Infinity : i;
    }));
    const end = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'));
    if (!Number.isFinite(start) || end <= start) {
      throw new ApiError(502, 'ai_invalid_response', 'AI provider returned unparseable output');
    }
    try {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      throw new ApiError(502, 'ai_invalid_response', 'AI provider returned unparseable output');
    }
  }
  const list = Array.isArray(parsed) ? parsed : parsed.items || parsed.posts || [parsed];
  return list
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      title: sanitizeCaptionText(item.title || ''),
      caption: sanitizeCaptionText(item.caption || item.text || ''),
      hashtags: normalizeHashtags(item.hashtags),
    }))
    .filter((item) => item.caption);
}

export function normalizeHashtags(value) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[\s,]+/);
  const tags = [];
  for (const entry of raw) {
    const tag = String(entry).trim().replace(/^#+/, '');
    if (tag && !tags.some((t) => t.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  return tags.slice(0, 30);
}

/**
 * Generate one or more caption drafts with the long-form writing standard.
 * Returns [{ title, caption, hashtags, format, wordCount, quality }].
 * Format defaults by category (promotion -> promotional, announcement ->
 * announcement, otherwise deep_educational); callers may pass format /
 * contentType explicitly. One bounded QC rewrite is attempted when a
 * single draft fails deterministic quality control.
 */
export async function generateCaptions(env, {
  topic, category, platform, tone, count = 1, brandVoice = '',
  avoidCaptions = [], format, contentType, knowledge = null,
}) {
  const resolvedFormat = normalizeFormat(
    format,
    contentType || (category === 'promotion' ? 'promotional'
      : category === 'announcement' ? 'announcement' : 'educational'),
  );
  const system = [
    buildWritingSystemPrompt({ brandVoice, knowledge }),
    formatInstruction(resolvedFormat),
    'Respond with JSON only: {"items":[{"title":"...","caption":"the full post text with paragraph breaks","hashtags":["tag1","tag2"]}]}',
  ].join('\n');
  const user = [
    `Write ${count} distinct Facebook post(s) in full. Do not output your analysis or outline.`,
    topic ? `Topic: ${topic}` : '',
    category ? `Category: ${category}` : '',
    platform ? `Platform: ${platform}` : 'Platform: Facebook',
    tone ? `Tone: ${tone}` : '',
    knowledgeBlock(knowledge),
    avoidCaptions.length
      ? `Recent posts — do not repeat or closely paraphrase these topics, angles or openings:\n${avoidCaptions.slice(0, 10).map((c) => `- ${String(c).slice(0, 300)}`).join('\n')}`
      : '',
  ].filter(Boolean).join('\n');

  const { content } = await chatCompletion(
    env,
    [{ role: 'system', content: system }, { role: 'user', content: user }],
    { jsonMode: true, maxTokens: maxTokensForFormat(resolvedFormat, count) },
  );
  let items = parseGeneratedJson(content);
  if (!items.length) throw new ApiError(502, 'ai_invalid_response', 'AI provider returned no usable drafts');
  items = items.slice(0, count).map((item) => ({
    ...item,
    format: resolvedFormat,
    quality: evaluatePostQuality({ caption: item.caption, format: resolvedFormat, recentTexts: avoidCaptions }),
  }));
  // One bounded rewrite for a single failing draft (manual/assistant path).
  if (items.length === 1 && !items[0].quality.pass) {
    const rewritten = await rewritePost(env, {
      draft: items[0], format: resolvedFormat, topic, category, brandVoice,
      knowledge, issues: items[0].quality.issues, avoidCaptions,
    }).catch(() => null);
    if (rewritten && rewritten.quality.score > items[0].quality.score) items = [rewritten];
  }
  return items.map((item) => ({ ...item, wordCount: item.quality.wordCount }));
}

/**
 * Write ONE full post for a planned slot (phase 2 of strategy planning:
 * the plan call returns outlines only, so each long post gets its own
 * Groq call with a full token budget instead of sharing one JSON blob).
 * entry: { topic, title, contentType, format, outline, audience, takeaway,
 *          seriesKey, rationale, category }
 */
export async function generateLongFormPost(env, {
  entry, knowledge = null, brandVoice = '', recentTexts = [],
}) {
  const format = normalizeFormat(entry.format, entry.contentType);
  const system = [
    buildWritingSystemPrompt({ brandVoice, knowledge }),
    formatInstruction(format),
    'Respond with JSON only: {"title":"...","caption":"the full post text with paragraph breaks","hashtags":["tag1","tag2"]}',
  ].join('\n');
  const user = [
    'Write the full Facebook post now. Do not output your analysis or outline.',
    `Topic: ${entry.topic}`,
    entry.title ? `Working title: ${entry.title}` : '',
    entry.contentType ? `Content type: ${entry.contentType}` : '',
    entry.category ? `Category: ${entry.category}` : '',
    entry.seriesKey ? `Series: ${entry.seriesKey} (keep continuity with the series, do not repeat earlier parts)` : '',
    entry.audience ? `Audience focus: ${entry.audience}` : '',
    entry.takeaway ? `Reader takeaway/action: ${entry.takeaway}` : '',
    entry.outline ? `Planned outline to develop:\n${entry.outline}` : '',
    entry.rationale ? `Why this topic now: ${entry.rationale}` : '',
    knowledgeBlock(knowledge),
    recentTexts.length
      ? `Recent/planned posts — do not repeat their topics, angles or openings:\n${recentTexts.slice(0, 12).map((c) => `- ${String(c).slice(0, 300)}`).join('\n')}`
      : '',
  ].filter(Boolean).join('\n');
  const { content } = await chatCompletion(
    env,
    [{ role: 'system', content: system }, { role: 'user', content: user }],
    { jsonMode: true, maxTokens: maxTokensForFormat(format) },
  );
  const items = parseGeneratedJson(content);
  if (!items.length) throw new ApiError(502, 'ai_invalid_response', 'Groq returned no usable post');
  const item = items[0];
  const quality = evaluatePostQuality({ caption: item.caption, format, recentTexts });
  return { ...item, format, quality, wordCount: quality.wordCount };
}

/** One QC-driven rewrite of a weak draft. Bounded: callers invoke at most once. */
export async function rewritePost(env, {
  draft, format, topic = '', category = '', brandVoice = '',
  knowledge = null, issues = [], avoidCaptions = [],
}) {
  const resolvedFormat = normalizeFormat(format, draft?.contentType);
  const system = [
    buildWritingSystemPrompt({ brandVoice, knowledge }),
    formatInstruction(resolvedFormat),
    'You are revising a weak draft. Fix every listed quality issue, keep the same topic and central idea, and write the complete improved post.',
    'Respond with JSON only: {"title":"...","caption":"the full revised post text","hashtags":["tag1","tag2"]}',
  ].join('\n');
  const user = [
    topic ? `Topic: ${topic}` : '',
    category ? `Category: ${category}` : '',
    `Quality issues to fix:\n${issues.map((i) => `- ${i}`).join('\n') || '- Improve depth, hook and clarity.'}`,
    knowledgeBlock(knowledge),
    `Draft to revise:\n${String(draft?.caption || '').slice(0, 12000)}`,
  ].filter(Boolean).join('\n');
  const { content } = await chatCompletion(
    env,
    [{ role: 'system', content: system }, { role: 'user', content: user }],
    { jsonMode: true, maxTokens: maxTokensForFormat(resolvedFormat) },
  );
  const items = parseGeneratedJson(content);
  if (!items.length) throw new ApiError(502, 'ai_invalid_response', 'Groq returned no usable rewrite');
  const item = items[0];
  const quality = evaluatePostQuality({ caption: item.caption, format: resolvedFormat, recentTexts: avoidCaptions });
  return { ...item, format: resolvedFormat, quality, wordCount: quality.wordCount };
}

export async function suggestCommentReply(env, { comment, platform, brandVoice = '' }) {
  const { content } = await chatCompletion(env, [
    {
      role: 'system',
      content: [
        'You draft short, warm replies to social media comments for AIVORA.',
        brandVoice ? `Brand voice: ${brandVoice}` : '',
        'Never promise prices, discounts, results, or anything not stated. Plain text only: Facebook does not render Markdown, so no **bold**, *italic*, # headings or `code`. Reply with the reply text only.',
      ].filter(Boolean).join('\n'),
    },
    { role: 'user', content: `Platform: ${platform}\nComment: ${comment}\nDraft one reply.` },
  ], { maxTokens: 200 });
  return sanitizeCaptionText(content);
}

// --- Repetition detection (pure) -------------------------------------------

/**
 * detectRepetition(caption, existingCaptions, threshold=0.6)
 * -> { repetitive, maxSimilarity, mostSimilarIndex }
 */
export function detectRepetition(caption, existingCaptions = [], threshold = 0.6) {
  let maxSimilarity = 0;
  let mostSimilarIndex = -1;
  existingCaptions.forEach((existing, index) => {
    const similarity = captionSimilarity(caption, existing);
    if (similarity > maxSimilarity) {
      maxSimilarity = similarity;
      mostSimilarIndex = index;
    }
  });
  return { repetitive: maxSimilarity >= threshold, maxSimilarity, mostSimilarIndex };
}

// --- Image generation (IMAGES ONLY — this platform never generates video) ---

export const BRAND_IMAGE_STYLE = [
  'Design a premium social media graphic for AIVORA AI Creator Academy.',
  'Official palette only: warm cream #FFF8F0 background, ocean teal #159EAA,',
  'soft coral #E58B73, deep plum #49364A text, butter gold #F2D58A accents.',
  'Clean modern composition, generous spacing, friendly and educational.',
  'Do not render any text, letters, logos or watermarks unless explicitly requested below.',
].join(' ');

/**
 * generateImage(env, { prompt, size }) -> { bytes, mimeType, model, revisedPrompt }
 * OpenAI-compatible POST {baseUrl}/images/generations. Honest 503 when the
 * provider key or image model is not configured — never a fake image.
 */
export async function generateImage(env, { prompt, size = '1024x1024' } = {}) {
  const config = await getAiConfig(env);
  if (!config.imageApiKey || !config.imageBaseUrl) {
    throw new ApiError(503, 'ai_not_configured',
      'Image generation is not configured. Groq does not generate images; configure a separate image provider (base URL + key) in Settings.');
  }
  if (!config.imageModel) {
    throw new ApiError(503, 'ai_image_model_not_configured',
      'No image model is configured. Set an image model in Settings (image provider) or the AI_IMAGE_MODEL Worker variable.');
  }
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) throw new ApiError(400, 'validation_error', 'prompt is required');
  let response;
  try {
    response = await fetch(`${config.imageBaseUrl}/images/generations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.imageApiKey}` },
      body: JSON.stringify({
        model: config.imageModel,
        prompt: `${BRAND_IMAGE_STYLE}\n\nImage brief: ${cleanPrompt}`,
        n: 1,
        size,
        response_format: 'b64_json',
      }),
    });
  } catch (err) {
    throw new ApiError(502, 'ai_provider_unreachable', `AI image request failed: ${err.message}`);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(502, 'ai_provider_error',
      `AI image provider error: ${data?.error?.message || `HTTP ${response.status}`}`);
  }
  const first = data?.data?.[0];
  if (first?.b64_json) {
    const binary = atob(first.b64_json);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return { bytes, mimeType: 'image/png', model: config.imageModel, revisedPrompt: first.revised_prompt || null };
  }
  if (first?.url) {
    const img = await fetch(first.url).catch((err) => {
      throw new ApiError(502, 'ai_provider_error', `Could not download generated image: ${err.message}`);
    });
    if (!img.ok) throw new ApiError(502, 'ai_provider_error', `Could not download generated image (HTTP ${img.status})`);
    return {
      bytes: new Uint8Array(await img.arrayBuffer()),
      mimeType: img.headers.get('content-type') || 'image/png',
      model: config.imageModel,
      revisedPrompt: first.revised_prompt || null,
    };
  }
  throw new ApiError(502, 'ai_invalid_response', 'AI image provider returned no image');
}

/**
 * Raw JSON-mode completion for the content strategist. Throws
 * ai_not_configured (503) when no provider key exists — never fabricates
 * a plan. Parsing/validation lives in strategy/planner.js.
 */
export async function generateStrategyPlanText(env, { system, user }) {
  const { content } = await chatCompletion(
    env,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { jsonMode: true, maxTokens: 3000 }, // outline-only plan; posts written per-slot
  );
  return content;
}

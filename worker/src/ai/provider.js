// OpenAI-compatible AI provider. Configuration comes from ai_provider_config
// (API key AES-GCM encrypted at rest) or the AI_API_KEY secret. When no key is
// configured this module throws ai_not_configured (503) — it never fabricates
// generated content.

import { decryptSecret } from '../crypto.js';
import { ApiError } from '../http.js';

export async function getAiConfig(env) {
  const row = env.DB
    ? await env.DB.prepare('SELECT * FROM ai_provider_config WHERE id = 1').first()
    : null;
  let apiKey = null;
  if (row?.encrypted_api_key) {
    apiKey = await decryptSecret(env, row.encrypted_api_key);
  } else if (env.AI_API_KEY) {
    apiKey = env.AI_API_KEY;
  }
  return {
    provider: row?.provider || 'openai-compatible',
    baseUrl: (row?.base_url || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    model: row?.model || 'gpt-4o-mini',
    imageModel: env.AI_IMAGE_MODEL || row?.image_model || '',
    temperature: row?.temperature ?? 0.7,
    maxTokens: row?.max_tokens ?? 1200,
    apiKey,
    hasStoredKey: Boolean(row?.encrypted_api_key),
    hasSecretKey: Boolean(env.AI_API_KEY),
  };
}

function requireConfigured(config) {
  if (!config.apiKey) {
    throw new ApiError(
      503,
      'ai_not_configured',
      'AI provider is not configured. Add an API key in Settings or set the AI_API_KEY secret.',
    );
  }
  if (!config.baseUrl || !config.model) {
    throw new ApiError(503, 'ai_not_configured', 'AI provider base URL and model must be configured.');
  }
}

async function chatCompletion(env, messages, { jsonMode = false, maxTokens } = {}) {
  const config = await getAiConfig(env);
  requireConfigured(config);
  let response;
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: config.temperature,
        max_tokens: maxTokens || config.maxTokens,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
  } catch (err) {
    throw new ApiError(502, 'ai_provider_unreachable', `AI provider request failed: ${err.message}`);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.error?.message || `HTTP ${response.status}`;
    throw new ApiError(502, 'ai_provider_error', `AI provider error: ${detail}`);
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiError(502, 'ai_provider_error', 'AI provider returned no content');
  }
  return { content, model: config.model };
}

export async function testAiConnection(env) {
  const config = await getAiConfig(env);
  requireConfigured(config);
  let response;
  try {
    response = await fetch(`${config.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${config.apiKey}` },
    });
  } catch (err) {
    throw new ApiError(502, 'ai_provider_unreachable', `AI provider request failed: ${err.message}`);
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiError(502, 'ai_provider_error', `AI provider error: ${data?.error?.message || `HTTP ${response.status}`}`);
  }
  return { ok: true, provider: config.provider, baseUrl: config.baseUrl, model: config.model };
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
      title: String(item.title || '').trim(),
      caption: String(item.caption || item.text || '').trim(),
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
 * Generate one or more caption drafts. Returns
 * [{ title, caption, hashtags }] straight from the provider.
 */
export async function generateCaptions(env, { topic, category, platform, tone, count = 1, brandVoice = '', avoidCaptions = [] }) {
  const system = [
    'You write Facebook Page captions for AIVORA, an AI creator education brand.',
    brandVoice ? `Brand voice: ${brandVoice}` : '',
    'Write honest educational content. Never invent prices, discounts, guarantees, results, or announcements.',
    'Respond with JSON only: {"items":[{"title":"...","caption":"...","hashtags":["tag1","tag2"]}]}',
  ].filter(Boolean).join('\n');
  const user = [
    `Create ${count} distinct post draft(s).`,
    topic ? `Topic: ${topic}` : '',
    category ? `Category: ${category}` : '',
    platform ? `Platform: ${platform}` : 'Platform: Facebook',
    tone ? `Tone: ${tone}` : '',
    avoidCaptions.length
      ? `Do not repeat or closely paraphrase these recent captions:\n${avoidCaptions.slice(0, 10).map((c) => `- ${String(c).slice(0, 200)}`).join('\n')}`
      : '',
  ].filter(Boolean).join('\n');

  const { content } = await chatCompletion(
    env,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { jsonMode: true },
  );
  const items = parseGeneratedJson(content);
  if (!items.length) throw new ApiError(502, 'ai_invalid_response', 'AI provider returned no usable drafts');
  return items.slice(0, count);
}

export async function suggestCommentReply(env, { comment, platform, brandVoice = '' }) {
  const { content } = await chatCompletion(env, [
    {
      role: 'system',
      content: [
        'You draft short, warm replies to social media comments for AIVORA.',
        brandVoice ? `Brand voice: ${brandVoice}` : '',
        'Never promise prices, discounts, results, or anything not stated. Reply with the reply text only.',
      ].filter(Boolean).join('\n'),
    },
    { role: 'user', content: `Platform: ${platform}\nComment: ${comment}\nDraft one reply.` },
  ], { maxTokens: 200 });
  return content.trim();
}

// --- Repetition detection (pure) -------------------------------------------

function wordSet(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2),
  );
}

/** Jaccard similarity of word sets, 0..1. */
export function captionSimilarity(a, b) {
  const setA = wordSet(a);
  const setB = wordSet(b);
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const word of setA) if (setB.has(word)) intersection += 1;
  return intersection / (setA.size + setB.size - intersection);
}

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
  if (!config.apiKey) {
    throw new ApiError(503, 'ai_not_configured',
      'AI provider is not configured. Add an API key in Settings or set the AI_API_KEY secret before generating images.');
  }
  if (!config.imageModel) {
    throw new ApiError(503, 'ai_image_model_not_configured',
      'No image model is configured. Set an image model in Settings (AI provider) or the AI_IMAGE_MODEL Worker variable.');
  }
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) throw new ApiError(400, 'validation_error', 'prompt is required');
  let response;
  try {
    response = await fetch(`${config.baseUrl}/images/generations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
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
    { jsonMode: true, maxTokens: 4000 },
  );
  return content;
}

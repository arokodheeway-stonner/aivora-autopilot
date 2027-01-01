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
    'You write social media captions for AIVORA, an AI creator education brand.',
    brandVoice ? `Brand voice: ${brandVoice}` : '',
    'Write honest educational content. Never invent prices, discounts, guarantees, results, or announcements.',
    'Respond with JSON only: {"items":[{"title":"...","caption":"...","hashtags":["tag1","tag2"]}]}',
  ].filter(Boolean).join('\n');
  const user = [
    `Create ${count} distinct post draft(s).`,
    topic ? `Topic: ${topic}` : '',
    category ? `Category: ${category}` : '',
    platform ? `Platform: ${platform}` : 'Platforms: Facebook and Instagram',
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

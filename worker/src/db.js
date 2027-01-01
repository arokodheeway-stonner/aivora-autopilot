// D1 helpers and row mappers (snake_case storage -> camelCase API).
import { sanitizeCaptionText } from './ai/writing.js';

export function nowIso() {
  return new Date().toISOString();
}

export function newId(prefix = '') {
  return prefix ? `${prefix}_${crypto.randomUUID()}` : crypto.randomUUID();
}

export function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export async function getOwnerSettings(db) {
  return db.prepare('SELECT * FROM owner_settings WHERE id = 1').first();
}

export async function getCategoryModes(db) {
  const { results } = await db.prepare('SELECT id, mode FROM content_categories WHERE is_active = 1').all();
  return Object.fromEntries((results || []).map((row) => [row.id, row.mode]));
}

export async function logEvent(db, { level = 'info', event, message = '', contentId = null, metadata = {} }) {
  try {
    await db
      .prepare('INSERT INTO automation_logs (id, level, event, message, content_id, metadata_json) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(newId('log'), level, event, message, contentId, JSON.stringify(metadata))
      .run();
  } catch {
    // Logging must never break the operation being logged.
  }
}

export async function notify(db, { type = 'info', title, message = '', contentId = null }) {
  try {
    await db
      .prepare('INSERT INTO notifications (id, type, title, message, content_id) VALUES (?, ?, ?, ?, ?)')
      .bind(newId('ntf'), type, title, message, contentId)
      .run();
  } catch {
    // Notifications must never break the operation being reported.
  }
}

export function mapContent(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    topic: row.topic,
    category: row.category,
    // Facebook only: legacy rows may still list instagram; never surface it.
    platforms: parseJson(row.platforms_json, []).filter((p) => p === 'facebook'),
    caption: row.caption ? sanitizeCaptionText(row.caption) : row.caption,
    hashtags: parseJson(row.hashtags_json, []),
    imageUrl: row.image_url,
    videoUrl: row.video_url,
    mediaId: row.media_id || null,
    mediaRequirement: row.media_requirement || 'none',
    mediaStatus: row.media_status || 'ready',
    waitingForVideo: (row.media_requirement === 'video' && !row.video_url && !row.media_id)
      || row.media_status === 'waiting_for_video',
    status: row.status,
    scheduledAt: row.scheduled_at,
    publishedAt: row.published_at,
    contentFormat: row.content_format || '',
    targetWordMin: row.target_word_min ?? null,
    targetWordMax: row.target_word_max ?? null,
    wordCount: row.word_count ?? (row.caption
      ? String(row.caption).trim().split(/\s+/).filter(Boolean).length : 0),
    qualityScore: row.quality_score ?? null,
    classification: row.classification,
    classificationReason: row.classification_reason,
    approvedAt: row.approved_at,
    error: row.error,
    retryCount: row.retry_count,
    nextRetryAt: row.next_retry_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapAccount(row) {
  if (!row) return null;
  return {
    id: row.id,
    platform: row.platform,
    accountId: row.account_id,
    pageId: row.page_id,
    name: row.name,
    username: row.username,
    connected: row.is_connected === 1,
    hasToken: Boolean(row.encrypted_token),
    tokenExpiresAt: row.token_expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMedia(row) {
  if (!row) return null;
  return {
    id: row.id,
    filename: row.filename,
    url: row.url,
    storageKey: row.storage_key,
    mimeType: row.mime_type,
    mediaType: row.media_type,
    sizeBytes: row.size_bytes,
    source: row.source,
    storageProvider: row.storage_provider || 'url',
    storageBucket: row.storage_bucket || null,
    storagePath: row.storage_path || null,
    uploadStatus: row.upload_status || 'ready',
    generationStatus: row.generation_status || null,
    generationPrompt: row.generation_prompt || null,
    postId: row.post_id || null,
    campaignId: row.campaign_id || null,
    width: row.width ?? null,
    height: row.height ?? null,
    durationSeconds: row.duration_seconds ?? null,
    error: row.error || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
  };
}

export function mapNotification(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message,
    read: row.is_read === 1,
    contentId: row.content_id,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

export function mapTask(row) {
  return {
    id: row.id,
    instruction: row.instruction,
    intent: row.intent,
    status: row.status,
    result: row.result_text,
    resultText: row.result_text,
    data: parseJson(row.result_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapComment(row) {
  return {
    id: row.id,
    platform: row.platform,
    externalCommentId: row.external_comment_id,
    externalPostId: row.external_post_id,
    authorName: row.author_name,
    message: row.message,
    commentedAt: row.commented_at,
    repliedAt: row.replied_at,
    replyText: row.reply_text,
    createdAt: row.created_at,
  };
}

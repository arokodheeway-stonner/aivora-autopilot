// Scheduled publishing engine.
//
// Guarantees:
// - Approval gating: APPROVAL content without approvedAt is never published.
// - An item becomes PUBLISHED only when Meta returns a post/media id for
//   every requested platform (recorded in published_posts).
// - Duplicate prevention: atomic claim (UPDATE ... WHERE status IN (...)),
//   UNIQUE(content_id, platform) in published_posts, per-platform skip when a
//   published_posts row already exists, deterministic idempotency keys.
// - Retries: max 3 attempts with exponential backoff; partial success keeps
//   the successful platform and only retries the rest.

import { getOwnerSettings, logEvent, mapContent, newId, notify, nowIso } from '../db.js';
import { decryptSecret } from '../crypto.js';
import { publishToFacebook } from '../meta/meta.js';
import { isEligible, nextRetryAt, idempotencyKey, MAX_PUBLISH_ATTEMPTS } from './eligibility.js';
import { createSignedUrl, isSupabaseConfigured, SIGNED_URL_PUBLISH_SECONDS } from '../media/supabase.js';

/** Refresh expiring signed URLs from Supabase just before Meta fetches media. */
async function resolvePublishMediaUrls(env, item) {
  if (!item.mediaId) return item;
  const media = await env.DB.prepare('SELECT * FROM media_items WHERE id = ?').bind(item.mediaId).first();
  if (!media?.storage_path || !isSupabaseConfigured(env)) return item;
  const signed = await createSignedUrl(env, media.storage_path, SIGNED_URL_PUBLISH_SECONDS);
  const resolved = { ...item };
  if (media.media_type === 'video') resolved.videoUrl = signed.url;
  else resolved.imageUrl = signed.url;
  await env.DB
    .prepare('UPDATE content_items SET image_url = ?, video_url = ?, updated_at = ? WHERE id = ?')
    .bind(resolved.imageUrl || null, resolved.videoUrl || null, nowIso(), item.id)
    .run();
  return resolved;
}

async function connectedAccount(db, platform) {
  return db
    .prepare('SELECT * FROM social_accounts WHERE platform = ? AND is_connected = 1 ORDER BY updated_at DESC LIMIT 1')
    .bind(platform)
    .first();
}

async function publishPlatform(env, item, platform) {
  const db = env.DB;
  const existing = await db
    .prepare('SELECT * FROM published_posts WHERE content_id = ? AND platform = ?')
    .bind(item.id, platform)
    .first();
  if (existing) return { platform, externalPostId: existing.external_post_id, alreadyPublished: true };

  const account = await connectedAccount(db, platform);
  if (!account) throw new Error(`No connected ${platform} account`);
  if (!account.encrypted_token) throw new Error(`Connected ${platform} account has no stored token`);
  const token = await decryptSecret(env, account.encrypted_token);

  // Facebook only (owner decision). Instagram publishing is never attempted.
  const result = await publishToFacebook(env, { pageId: account.account_id, pageToken: token, item });

  await db
    .prepare(
      `INSERT OR IGNORE INTO published_posts
         (id, content_id, platform, account_id, external_post_id, external_url, published_at, raw_response_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      newId('pub'), item.id, platform, account.account_id, result.externalPostId,
      `https://www.facebook.com/${result.externalPostId}`,
      nowIso(), JSON.stringify(result.raw || {}),
    )
    .run();
  return { platform, externalPostId: result.externalPostId, alreadyPublished: false };
}

async function upsertQueueRow(db, item, platform, status, error = null) {
  const key = `${idempotencyKey(item)}:${platform}`;
  await db
    .prepare(
      `INSERT INTO publishing_queue (id, content_id, platform, status, scheduled_at, idempotency_key, locked_at, last_error, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(content_id, platform) DO UPDATE SET
         status = excluded.status, locked_at = excluded.locked_at,
         last_error = excluded.last_error, updated_at = excluded.updated_at,
         attempt_count = publishing_queue.attempt_count + (CASE WHEN excluded.status = 'PUBLISHING' THEN 1 ELSE 0 END)`,
    )
    .bind(newId('que'), item.id, platform, status, item.scheduledAt, key, status === 'PUBLISHING' ? nowIso() : null, error, nowIso())
    .run();
}

/**
 * Publish one content item now (used by the scheduler and publish-now).
 * options: { forceDue, ignoreAutopilot } for explicit manual publish.
 * Returns { status, published: [{platform, externalPostId}], failures: [{platform, error}] }
 * Throws ApiError-like {status, code} when the item is not eligible at all.
 */
export async function publishContentItem(env, contentId, options = {}) {
  const db = env.DB;
  const row = await db.prepare('SELECT * FROM content_items WHERE id = ?').bind(contentId).first();
  if (!row) {
    const err = new Error('Content item not found');
    err.status = 404; err.code = 'not_found';
    throw err;
  }
  let item = mapContent(row);
  // Legacy items may still list instagram; strip it so republishing such an
  // item publishes to Facebook only instead of failing on a platform the
  // owner no longer uses.
  const facebookOnly = (item.platforms || []).filter((p) => p === 'facebook');
  if (String(row.platforms_json || '') !== JSON.stringify(facebookOnly)) {
    item = { ...item, platforms: facebookOnly };
    await db.prepare('UPDATE content_items SET platforms_json = ?, updated_at = ? WHERE id = ?')
      .bind(JSON.stringify(facebookOnly), nowIso(), contentId).run();
  }
  if (!item.platforms.length) {
    const err = new Error('This post has no Facebook platform set and cannot publish');
    err.status = 400; err.code = 'validation_error';
    throw err;
  }
  const settings = await getOwnerSettings(db);
  const eligibility = isEligible(item, {
    now: new Date(),
    autopilotEnabled: options.ignoreAutopilot ? true : settings?.autopilot_enabled !== 0,
    autopilotPaused: options.ignoreAutopilot ? false : settings?.autopilot_paused === 1,
    forceDue: options.forceDue === true,
  });
  if (!eligibility.eligible) {
    const err = new Error(`Content is not eligible to publish: ${eligibility.reasons.join('; ')}`);
    err.status = 403; err.code = 'not_eligible';
    err.reasons = eligibility.reasons;
    throw err;
  }

  item = await resolvePublishMediaUrls(env, item);

  // Atomic claim: only one runner can move the item into PUBLISHING.
  const claim = await db
    .prepare(
      `UPDATE content_items SET status = 'PUBLISHING', error = NULL, updated_at = ?
       WHERE id = ? AND status IN ('APPROVED', 'SCHEDULED', 'FAILED')`,
    )
    .bind(nowIso(), contentId)
    .run();
  if (!claim.meta || claim.meta.changes !== 1) {
    const err = new Error('Content is already being published or is no longer publishable');
    err.status = 409; err.code = 'already_publishing';
    throw err;
  }

  const published = [];
  const failures = [];
  for (const platform of item.platforms) {
    await upsertQueueRow(db, item, platform, 'PUBLISHING');
    try {
      const result = await publishPlatform(env, item, platform);
      published.push(result);
      await upsertQueueRow(db, item, platform, 'PUBLISHED');
    } catch (err) {
      failures.push({ platform, error: err.message });
      await upsertQueueRow(db, item, platform, 'FAILED', err.message);
    }
  }

  if (failures.length === 0 && published.length === item.platforms.length && item.platforms.length > 0) {
    await db
      .prepare(
        `UPDATE content_items SET status = 'PUBLISHED', published_at = ?, error = NULL,
           next_retry_at = NULL, updated_at = ? WHERE id = ?`,
      )
      .bind(nowIso(), nowIso(), contentId)
      .run();
    await logEvent(db, {
      event: 'content.published',
      message: `Published "${item.title || item.topic || item.id}" to ${item.platforms.join(', ')}`,
      contentId,
      metadata: { published },
    });
    await notify(db, {
      type: 'published',
      title: 'Post published',
      message: `"${item.title || item.topic || 'Untitled'}" was published to ${item.platforms.join(' and ')}.`,
      contentId,
    });
    return { status: 'PUBLISHED', published, failures };
  }

  const attempt = (item.retryCount || 0) + 1;
  const retryAt = nextRetryAt(attempt);
  const errorText = failures.map((f) => `${f.platform}: ${f.error}`).join('; ')
    || 'No platforms were published';
  await db
    .prepare(
      `UPDATE content_items SET status = 'FAILED', error = ?, retry_count = ?,
         next_retry_at = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(errorText, attempt, retryAt, nowIso(), contentId)
    .run();
  await logEvent(db, {
    level: 'error',
    event: 'content.publish_failed',
    message: errorText,
    contentId,
    metadata: { attempt, retryAt, published, failures },
  });
  await notify(db, {
    type: 'publish_failed',
    title: attempt >= MAX_PUBLISH_ATTEMPTS ? 'Publishing failed (no more retries)' : 'Publishing failed, will retry',
    message: `"${item.title || item.topic || 'Untitled'}": ${errorText}`,
    contentId,
  });
  return { status: 'FAILED', published, failures, attempt, nextRetryAt: retryAt };
}

/** Cron entry point: publish every due, eligible item. */
export async function runScheduler(env) {
  const db = env.DB;
  const settings = await getOwnerSettings(db);
  if (!settings || !settings.username) return { skipped: 'owner_not_configured', processed: 0 };
  if (settings.autopilot_enabled === 0 || settings.autopilot_paused === 1) {
    return { skipped: settings.autopilot_paused === 1 ? 'autopilot_paused' : 'autopilot_disabled', processed: 0 };
  }

  const now = nowIso();
  const { results } = await db
    .prepare(
      `SELECT id FROM content_items
       WHERE retry_count < ?
         AND (
           (status IN ('SCHEDULED', 'APPROVED') AND (scheduled_at IS NULL OR scheduled_at <= ?))
           OR (status = 'FAILED' AND next_retry_at IS NOT NULL AND next_retry_at <= ?)
         )
         AND (classification = 'AUTO' OR approved_at IS NOT NULL)
         AND media_status != 'waiting_for_video'
         AND NOT (media_requirement = 'video' AND video_url IS NULL AND media_id IS NULL)
       ORDER BY COALESCE(scheduled_at, next_retry_at, created_at) ASC
       LIMIT 20`,
    )
    .bind(MAX_PUBLISH_ATTEMPTS, now, now)
    .all();

  const outcomes = [];
  for (const row of results || []) {
    try {
      const result = await publishContentItem(env, row.id);
      outcomes.push({ id: row.id, status: result.status });
    } catch (err) {
      // Not eligible / already claimed by another run: skip quietly, log others.
      if (err.code !== 'not_eligible' && err.code !== 'already_publishing') {
        await logEvent(db, { level: 'error', event: 'scheduler.error', message: err.message, contentId: row.id });
      }
      outcomes.push({ id: row.id, status: 'SKIPPED', reason: err.message });
    }
  }
  if (outcomes.length) {
    await logEvent(db, {
      event: 'scheduler.run',
      message: `Processed ${outcomes.length} item(s)`,
      metadata: { outcomes },
    });
  }
  return { processed: outcomes.length, outcomes };
}

// Pure publishing-eligibility rules. No I/O.

export const MAX_PUBLISH_ATTEMPTS = 3;

/**
 * Exponential retry backoff: attempt 1 -> +5m, 2 -> +15m, 3 -> +45m.
 * Returns an ISO timestamp, or null once attempts are exhausted.
 */
export function nextRetryAt(attempt, now = new Date()) {
  const n = Number(attempt) || 0;
  if (n < 1 || n >= MAX_PUBLISH_ATTEMPTS) return null;
  const minutes = 5 * 3 ** (n - 1);
  return new Date(new Date(now).getTime() + minutes * 60_000).toISOString();
}

/** Deterministic idempotency key for a content item (per-platform keys append :platform). */
export function idempotencyKey(item) {
  const platforms = [...(item.platforms || [])].sort().join(',');
  return `content:${item.id}:${platforms}:${item.scheduledAt || item.createdAt || ''}`;
}

function time(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * isEligible(item, { now, autopilotEnabled, autopilotPaused, forceDue })
 * -> { eligible: boolean, reasons: string[] }
 *
 * Approval gating is absolute: APPROVAL-classified content without approvedAt
 * is never eligible, and PENDING_APPROVAL is never eligible.
 */
export function isEligible(item, options = {}) {
  const reasons = [];
  const now = options.now ? new Date(options.now).getTime() : Date.now();
  const forceDue = options.forceDue === true;

  if (options.autopilotEnabled === false) reasons.push('Autopilot is disabled');
  if (options.autopilotPaused === true) reasons.push('Autopilot is paused');

  // VIDEO REQUIRED hard block: videos are always supplied by the owner.
  // A post waiting for its video can never publish, whatever its status.
  const mediaRequirement = item.mediaRequirement ?? item.media_requirement ?? 'none';
  const mediaStatus = item.mediaStatus ?? item.media_status ?? 'ready';
  const hasVideo = Boolean(item.videoUrl ?? item.video_url ?? item.mediaId ?? item.media_id);
  if ((mediaRequirement === 'video' && !hasVideo) || mediaStatus === 'waiting_for_video') {
    reasons.push('VIDEO REQUIRED: waiting for the owner to upload a video');
  }
  if (mediaStatus === 'waiting_for_image' && !(item.imageUrl ?? item.image_url ?? item.mediaId ?? item.media_id)) {
    reasons.push('Waiting for an image to be attached');
  }

  if (item.classification === 'APPROVAL' && !item.approvedAt) {
    reasons.push('Content requires approval and has not been approved');
  }

  const retryCount = Number(item.retryCount ?? item.retry_count ?? 0);
  if (retryCount >= MAX_PUBLISH_ATTEMPTS) reasons.push('Maximum publish attempts reached');

  const status = item.status;
  if (status === 'SCHEDULED' || status === 'APPROVED') {
    const due = time(item.scheduledAt ?? item.scheduled_at);
    if (!forceDue && due !== null && due > now) reasons.push('Scheduled time has not arrived');
  } else if (status === 'FAILED') {
    const retryAt = time(item.nextRetryAt ?? item.next_retry_at);
    if (retryAt === null) reasons.push('No retry is scheduled for this failed item');
    else if (!forceDue && retryAt > now) reasons.push('Retry backoff has not elapsed');
  } else {
    reasons.push(`Status ${status} is not publishable`);
  }

  return { eligible: reasons.length === 0, reasons };
}

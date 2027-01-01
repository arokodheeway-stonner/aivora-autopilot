// Meta Graph API integration: OAuth, Pages, Instagram business accounts,
// publishing, insights and comments. Tokens are AES-GCM encrypted at rest
// (see ../crypto.js); plaintext tokens never touch the database or responses.

import { ApiError } from '../http.js';
import { sanitizeCaptionText } from '../ai/writing.js';

export { encryptSecret as encryptToken, decryptSecret as decryptToken } from '../crypto.js';

// Facebook Pages ONLY for now (owner decision 2027-01-01). Instagram
// scopes are intentionally excluded; re-adding them requires the
// Instagram use case on the Meta app first, or Meta returns
// "Invalid Scopes".
export const META_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'read_insights',
];

export function graphVersion(env) {
  return env.META_GRAPH_VERSION || 'v21.0';
}

export function requireMetaConfig(env) {
  const missing = ['META_APP_ID', 'META_APP_SECRET', 'META_REDIRECT_URI'].filter((key) => !env[key]);
  if (missing.length) {
    throw new ApiError(503, 'meta_not_configured', `Meta integration is not configured. Missing secret(s): ${missing.join(', ')}`);
  }
}

export function buildOAuthUrl(env, state) {
  requireMetaConfig(env);
  const params = new URLSearchParams({
    client_id: env.META_APP_ID,
    redirect_uri: env.META_REDIRECT_URI,
    state,
    scope: META_SCOPES.join(','),
    response_type: 'code',
  });
  return `https://www.facebook.com/${graphVersion(env)}/dialog/oauth?${params.toString()}`;
}

async function graphRequest(env, path, { method = 'GET', token, params = {}, body } = {}) {
  const url = new URL(`https://graph.facebook.com/${graphVersion(env)}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  const headers = {};
  let payload;
  if (body) {
    payload = new URLSearchParams();
    for (const [key, value] of Object.entries(body)) {
      if (value !== undefined && value !== null) payload.set(key, String(value));
    }
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }
  if (token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(url.toString(), { method, headers, body: payload });
  } catch (err) {
    throw new ApiError(502, 'meta_unreachable', `Meta Graph API request failed: ${err.message}`);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    const detail = data?.error?.message || `HTTP ${response.status}`;
    const err = new ApiError(502, 'meta_api_error', `Meta Graph API error: ${detail}`);
    err.metaError = data?.error || null;
    throw err;
  }
  return data;
}

export async function exchangeCodeForToken(env, code) {
  requireMetaConfig(env);
  const data = await graphRequest(env, '/oauth/access_token', {
    params: {
      client_id: env.META_APP_ID,
      client_secret: env.META_APP_SECRET,
      redirect_uri: env.META_REDIRECT_URI,
      code,
    },
  });
  if (!data.access_token) throw new ApiError(502, 'meta_api_error', 'Meta did not return an access token');
  return data; // { access_token, token_type, expires_in? }
}

export async function exchangeForLongLivedToken(env, shortLivedToken) {
  requireMetaConfig(env);
  const data = await graphRequest(env, '/oauth/access_token', {
    params: {
      grant_type: 'fb_exchange_token',
      client_id: env.META_APP_ID,
      client_secret: env.META_APP_SECRET,
      fb_exchange_token: shortLivedToken,
    },
  });
  if (!data.access_token) throw new ApiError(502, 'meta_api_error', 'Meta did not return a long-lived token');
  return data;
}

/** Pages the user manages, each with its page access token and linked IG account if any. */
export async function fetchPages(env, userToken) {
  const data = await graphRequest(env, '/me/accounts', {
    token: userToken,
    params: { fields: 'id,name,access_token', limit: 100 },
  });
  return data.data || [];
}

/** Discover the Instagram business/creator account linked to a Page. */
export async function fetchInstagramAccount(env, pageId, pageToken) {
  const data = await graphRequest(env, `/${pageId}`, {
    token: pageToken,
    params: { fields: 'id,name,instagram_business_account{id,username}' },
  });
  return data.instagram_business_account || null;
}

export function captionWithHashtags(item) {
  const tags = (item.hashtags || []).map((t) => `#${String(t).replace(/^#+/, '')}`).join(' ');
  // Publish-time safety: strip any Markdown from legacy stored captions
  // (Facebook shows it literally). Idempotent for already-clean text.
  return [sanitizeCaptionText(item.caption), tags].filter(Boolean).join('\n\n').trim();
}

/** Publish to a Facebook Page. Returns { externalPostId, raw }. */
export async function publishToFacebook(env, { pageId, pageToken, item }) {
  const message = captionWithHashtags(item);
  let data;
  if (item.videoUrl) {
    data = await graphRequest(env, `/${pageId}/videos`, {
      method: 'POST',
      token: pageToken,
      body: { file_url: item.videoUrl, description: message, title: item.title || undefined },
    });
  } else if (item.imageUrl) {
    data = await graphRequest(env, `/${pageId}/photos`, {
      method: 'POST',
      token: pageToken,
      body: { url: item.imageUrl, caption: message },
    });
  } else {
    data = await graphRequest(env, `/${pageId}/feed`, {
      method: 'POST',
      token: pageToken,
      body: { message },
    });
  }
  const externalPostId = data.post_id || data.id;
  if (!externalPostId) throw new ApiError(502, 'meta_api_error', 'Meta did not return a post id for the Facebook publish');
  return { externalPostId: String(externalPostId), raw: data };
}

async function waitForContainer(env, containerId, token, attempts = 10, delayMs = 3000) {
  for (let i = 0; i < attempts; i += 1) {
    const data = await graphRequest(env, `/${containerId}`, {
      token,
      params: { fields: 'status_code,status' },
    });
    if (data.status_code === 'FINISHED') return;
    if (data.status_code === 'ERROR' || data.status_code === 'EXPIRED') {
      throw new ApiError(502, 'meta_api_error', `Instagram media container failed: ${data.status || data.status_code}`);
    }
    if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new ApiError(502, 'meta_api_error', 'Instagram media container was not ready in time; it was not published');
}

/** Publish to Instagram via media container + media_publish. Returns { externalPostId, raw }. */
export async function publishToInstagram(env, { igAccountId, token, item }) {
  if (!item.imageUrl && !item.videoUrl) {
    throw new ApiError(400, 'validation_error', 'Instagram publishing requires an image or video URL');
  }
  const caption = captionWithHashtags(item);
  const containerBody = item.videoUrl
    ? { media_type: 'REELS', video_url: item.videoUrl, caption }
    : { image_url: item.imageUrl, caption };
  const container = await graphRequest(env, `/${igAccountId}/media`, {
    method: 'POST',
    token,
    body: containerBody,
  });
  if (!container.id) throw new ApiError(502, 'meta_api_error', 'Meta did not return an Instagram media container id');
  if (item.videoUrl) await waitForContainer(env, container.id, token);
  const published = await graphRequest(env, `/${igAccountId}/media_publish`, {
    method: 'POST',
    token,
    body: { creation_id: container.id },
  });
  if (!published.id) throw new ApiError(502, 'meta_api_error', 'Meta did not return a media id for the Instagram publish');
  return { externalPostId: String(published.id), raw: published };
}

/**
 * Best-effort insights. Returns { metrics: {followers,reach,impressions,engagement,...}|nulls,
 * unavailable: string[] } — metrics Meta does not return stay null, never invented.
 */
export async function fetchInsights(env, account, token) {
  const metrics = {
    followers: null, reach: null, impressions: null, engagement: null,
    likes: null, comments: null, shares: null, views: null,
  };
  const unavailable = [];
  const id = account.account_id;

  const applyInsightSeries = (series) => {
    for (const entry of series || []) {
      const value = entry.values?.[entry.values.length - 1]?.value;
      if (typeof value !== 'number') continue;
      if (entry.name === 'page_impressions' || entry.name === 'impressions') metrics.impressions = value;
      if (entry.name === 'page_impressions_unique' || entry.name === 'reach') metrics.reach = value;
      if (entry.name === 'page_engaged_users' || entry.name === 'accounts_engaged' || entry.name === 'total_interactions') metrics.engagement = value;
      if (entry.name === 'page_fans' || entry.name === 'follower_count') metrics.followers = value;
      if (entry.name === 'page_views_total' || entry.name === 'profile_views') metrics.views = value;
    }
  };

  try {
    if (account.platform === 'facebook') {
      const page = await graphRequest(env, `/${id}`, { token, params: { fields: 'followers_count,fan_count' } });
      if (typeof page.followers_count === 'number') metrics.followers = page.followers_count;
      else if (typeof page.fan_count === 'number') metrics.followers = page.fan_count;
      const insights = await graphRequest(env, `/${id}/insights`, {
        token,
        params: { metric: 'page_impressions,page_impressions_unique,page_engaged_users,page_views_total', period: 'day' },
      });
      applyInsightSeries(insights.data);
    } else {
      const profile = await graphRequest(env, `/${id}`, { token, params: { fields: 'followers_count,media_count' } });
      if (typeof profile.followers_count === 'number') metrics.followers = profile.followers_count;
      const insights = await graphRequest(env, `/${id}/insights`, {
        token,
        params: { metric: 'reach,impressions,profile_views', period: 'day' },
      });
      applyInsightSeries(insights.data);
    }
  } catch (err) {
    unavailable.push(`${account.platform}: ${err.message}`);
  }
  for (const [key, value] of Object.entries(metrics)) {
    if (value === null) unavailable.push(`${account.platform}.${key}`);
  }
  return { metrics, unavailable };
}

/** Recent comments across recent posts/media. Returns normalised comment objects. */
export async function fetchComments(env, account, token) {
  const comments = [];
  if (account.platform === 'facebook') {
    const posts = await graphRequest(env, `/${account.account_id}/posts`, {
      token,
      params: {
        fields: 'id,created_time,comments.limit(25){id,message,from{name},created_time}',
        limit: 10,
      },
    });
    for (const post of posts.data || []) {
      for (const comment of post.comments?.data || []) {
        comments.push({
          platform: 'facebook',
          externalCommentId: String(comment.id),
          externalPostId: String(post.id),
          authorName: comment.from?.name || null,
          message: comment.message || '',
          commentedAt: comment.created_time || null,
        });
      }
    }
  } else {
    const media = await graphRequest(env, `/${account.account_id}/media`, {
      token,
      params: { fields: 'id,timestamp,comments.limit(25){id,text,username,timestamp}', limit: 10 },
    });
    for (const item of media.data || []) {
      for (const comment of item.comments?.data || []) {
        comments.push({
          platform: 'instagram',
          externalCommentId: String(comment.id),
          externalPostId: String(item.id),
          authorName: comment.username || null,
          message: comment.text || '',
          commentedAt: comment.timestamp || null,
        });
      }
    }
  }
  return comments;
}

/** Post a reply to a comment. Only ever called from the explicit reply endpoint. */
export async function replyToComment(env, { platform, externalCommentId, token, message }) {
  const path = platform === 'instagram'
    ? `/${externalCommentId}/replies`
    : `/${externalCommentId}/comments`;
  const data = await graphRequest(env, path, { method: 'POST', token, body: { message } });
  return { externalReplyId: data.id ? String(data.id) : null, raw: data };
}

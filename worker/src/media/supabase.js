// Supabase Storage (private bucket by default) via its REST API.
// The service-role key lives ONLY in Worker secrets and is never returned
// to the frontend. The Worker performs every privileged storage operation;
// Meta and the dashboard receive time-limited signed URLs.
import { ApiError } from '../http.js';

export const SIGNED_URL_PUBLISH_SECONDS = 7 * 24 * 60 * 60; // 7 days for Meta fetch
export const SIGNED_URL_PREVIEW_SECONDS = 60 * 60; // 1 hour dashboard preview

export function supabaseConfig(env) {
  const url = String(env?.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  // Preferred: newer sb_secret_ key in SUPABASE_SECRET_KEY. Legacy
  // service_role JWT in SUPABASE_SERVICE_ROLE_KEY remains supported.
  const serviceRoleKey = env?.SUPABASE_SECRET_KEY || env?.SUPABASE_SERVICE_ROLE_KEY || '';
  const bucket = String(env?.SUPABASE_BUCKET || 'aivora-media').trim() || 'aivora-media';
  const bucketPublic = String(env?.SUPABASE_BUCKET_PUBLIC || '').toLowerCase() === 'true';
  return { url, serviceRoleKey, bucket, bucketPublic };
}

export function isSupabaseConfigured(env) {
  const c = supabaseConfig(env);
  return Boolean(c.url && c.serviceRoleKey && /^https:\/\//.test(c.url));
}

export function requireSupabase(env) {
  const c = supabaseConfig(env);
  if (!c.url || !/^https:\/\//.test(c.url)) {
    throw new ApiError(503, 'media_storage_not_configured',
      'Supabase Storage is not configured: set the SUPABASE_URL Worker variable (see docs/SUPABASE_SETUP.md).');
  }
  if (!c.serviceRoleKey) {
    throw new ApiError(503, 'media_storage_not_configured',
      'Supabase Storage is not configured: set the SUPABASE_SECRET_KEY Worker secret (sb_secret_ key; legacy SUPABASE_SERVICE_ROLE_KEY also works — see docs/SUPABASE_SETUP.md).');
  }
  return c;
}

export function slugify(name, fallback = 'media') {
  const slug = String(name || '').toLowerCase().replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return slug || fallback;
}

const EXT_BY_MIME = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-m4v': 'm4v',
};

export function extensionFor(filename, mimeType) {
  const m = String(filename || '').match(/\.([a-z0-9]{2,5})$/i);
  if (m) return m[1].toLowerCase();
  return EXT_BY_MIME[String(mimeType || '').toLowerCase()] || 'bin';
}

/** Organised object path: images/generated|uploaded, videos/uploaded, campaigns/<id>, thumbnails. */
export function mediaStoragePath({ mediaType, source, filename, mimeType, campaignId, id }) {
  const unique = id || crypto.randomUUID();
  const file = `${unique}-${slugify(filename, mediaType === 'video' ? 'video' : 'image')}.${extensionFor(filename, mimeType)}`;
  if (campaignId) return `campaigns/${slugify(campaignId, 'campaign')}/${file}`;
  if (mediaType === 'video') return `videos/uploaded/${file}`;
  return source === 'generated' ? `images/generated/${file}` : `images/uploaded/${file}`;
}

function encodePath(path) {
  return String(path).split('/').map(encodeURIComponent).join('/');
}

async function storageFetch(env, path, init = {}) {
  const c = requireSupabase(env);
  let response;
  try {
    response = await fetch(`${c.url}/storage/v1${path}`, {
      ...init,
      headers: {
        // New sb_secret_/sb_publishable_ keys are not JWTs: Supabase
        // requires them on the apikey header ONLY (Bearer -> Invalid JWT).
        // Legacy service_role JWTs go on both headers.
        apikey: c.serviceRoleKey,
        ...(/^sb_(secret|publishable)_/.test(c.serviceRoleKey)
          ? {}
          : { Authorization: `Bearer ${c.serviceRoleKey}` }),
        ...(init.headers || {}),
      },
    });
  } catch (err) {
    throw new ApiError(502, 'media_storage_unreachable', `Supabase Storage request failed: ${err.message}`);
  }
  return { response, config: c };
}

async function storageError(response, action) {
  const data = await response.json().catch(() => null);
  const detail = data?.message || data?.error || `HTTP ${response.status}`;
  // Never echo credentials; Supabase error bodies do not contain the key.
  return new ApiError(502, 'media_storage_error', `Supabase Storage ${action} failed: ${detail}`);
}

export async function uploadToSupabase(env, { path, body, contentType }) {
  const c = requireSupabase(env);
  const { response } = await storageFetch(env, `/object/${encodeURIComponent(c.bucket)}/${encodePath(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': contentType || 'application/octet-stream', 'x-upsert': 'true', 'cache-control': '3600' },
    body,
  });
  if (!response.ok) throw await storageError(response, 'upload');
  return { bucket: c.bucket, path };
}

export async function deleteFromSupabase(env, path) {
  const c = requireSupabase(env);
  const { response } = await storageFetch(env, `/object/${encodeURIComponent(c.bucket)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [path] }),
  });
  if (!response.ok) throw await storageError(response, 'delete');
  return { ok: true };
}

export function publicUrl(env, path) {
  const c = supabaseConfig(env);
  if (!c.url) return null;
  return `${c.url}/storage/v1/object/public/${encodeURIComponent(c.bucket)}/${encodePath(path)}`;
}

export async function createSignedUrl(env, path, expiresIn = SIGNED_URL_PREVIEW_SECONDS) {
  const c = requireSupabase(env);
  if (c.bucketPublic) return { url: publicUrl(env, path), expiresIn: null, public: true };
  const { response } = await storageFetch(env, `/object/sign/${encodeURIComponent(c.bucket)}/${encodePath(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expiresIn }),
  });
  if (!response.ok) throw await storageError(response, 'signed URL');
  const data = await response.json().catch(() => null);
  const signed = data?.signedURL || data?.signedUrl || data?.url;
  if (!signed) throw new ApiError(502, 'media_storage_error', 'Supabase Storage did not return a signed URL');
  const url = /^https?:\/\//.test(signed)
    ? signed
    : `${c.url}/storage/v1${signed.startsWith('/') ? signed : `/${signed}`}`;
  return { url, expiresIn, public: false };
}

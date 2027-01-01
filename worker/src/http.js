// Small HTTP helpers shared by the router and route handlers.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = env?.ALLOWED_ORIGIN;
  const headers = { Vary: 'Origin' };
  if (origin && allowed && origin === allowed) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type, X-CSRF-Token';
    headers['Access-Control-Max-Age'] = '86400';
  }
  return headers;
}

export function json(request, env, data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(request, env),
      ...extraHeaders,
    },
  });
}

export function errorResponse(request, env, err) {
  const status = err?.status || 500;
  const code = err?.code || (status === 500 ? 'internal_error' : 'error');
  const message = status === 500 && !err?.code ? 'Internal server error' : err.message || 'Request failed';
  return json(request, env, { error: code, code, message }, status);
}

export async function readJson(request) {
  const text = await request.text();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ApiError(400, 'validation_error', 'Request body must be a JSON object');
    }
    return parsed;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(400, 'validation_error', 'Request body is not valid JSON');
  }
}

export function requireString(body, field, { min = 1, max = 10_000 } = {}) {
  const value = typeof body?.[field] === 'string' ? body[field].trim() : '';
  if (value.length < min) throw new ApiError(400, 'validation_error', `${field} is required`);
  if (value.length > max) throw new ApiError(400, 'validation_error', `${field} is too long`);
  return value;
}

export function optionalString(body, field, max = 10_000) {
  if (body?.[field] === undefined || body?.[field] === null) return undefined;
  if (typeof body[field] !== 'string') throw new ApiError(400, 'validation_error', `${field} must be a string`);
  const value = body[field].trim();
  if (value.length > max) throw new ApiError(400, 'validation_error', `${field} is too long`);
  return value;
}

export function parseLimitOffset(url, defaultLimit = 50, maxLimit = 200) {
  const rawLimit = Number(url.searchParams.get('limit'));
  const rawOffset = Number(url.searchParams.get('offset'));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), maxLimit) : defaultLimit;
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  return { limit, offset };
}

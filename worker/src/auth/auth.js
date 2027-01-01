// Owner authentication: PBKDF2-SHA256 password hashing (WebCrypto),
// opaque session tokens stored only as SHA-256 hashes, CSRF tokens, lockout.

import { bytesToBase64, base64ToBytes, randomToken, sha256Hex, timingSafeEqual } from '../crypto.js';

// Cloudflare Workers WebCrypto caps PBKDF2 at 100,000 iterations.
export const PBKDF2_ITERATIONS = 100_000;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_LOGIN_FAILURES = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;

const encoder = new TextEncoder();

async function pbkdf2(password, salt, iterations) {
  const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    keyMaterial,
    256,
  );
  return new Uint8Array(bits);
}

/** Returns "pbkdf2-sha256$<iterations>$<base64 salt>$<base64 hash>". */
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(hash)}`;
}

export async function verifyPassword(password, stored) {
  if (!stored) return false;
  const parts = String(stored).split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 100_000) return false;
  let salt;
  let expected;
  try {
    salt = base64ToBytes(parts[2]);
    expected = base64ToBytes(parts[3]);
  } catch {
    return false;
  }
  const actual = await pbkdf2(password, salt, iterations);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

export function generateSessionToken() {
  return randomToken(32);
}

export function generateCsrfToken() {
  return randomToken(32);
}

export async function hashToken(token) {
  return sha256Hex(token);
}

export async function verifyCsrfToken(presented, storedHash) {
  if (!presented || !storedHash) return false;
  return timingSafeEqual(await sha256Hex(presented), storedHash);
}

/**
 * Pure lockout evaluation.
 * failureTimestamps: ISO strings / epoch ms of recent failed attempts
 * (since the last successful login). Locked once MAX_LOGIN_FAILURES failures
 * fall inside the trailing LOCKOUT_MS window; unlocks LOCKOUT_MS after the
 * most recent failure.
 */
export function evaluateLockout(failureTimestamps, now = new Date()) {
  const nowMs = new Date(now).getTime();
  const recent = (failureTimestamps || [])
    .map((t) => new Date(t).getTime())
    .filter((t) => !Number.isNaN(t) && t <= nowMs && nowMs - t < LOCKOUT_MS)
    .sort((a, b) => a - b);
  if (recent.length < MAX_LOGIN_FAILURES) {
    return { locked: false, failures: recent.length, retryAfterSeconds: 0, lockedUntil: null };
  }
  const lockedUntilMs = recent[recent.length - 1] + LOCKOUT_MS;
  return {
    locked: lockedUntilMs > nowMs,
    failures: recent.length,
    retryAfterSeconds: Math.max(0, Math.ceil((lockedUntilMs - nowMs) / 1000)),
    lockedUntil: new Date(lockedUntilMs).toISOString(),
  };
}

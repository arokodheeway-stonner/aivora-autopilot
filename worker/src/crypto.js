// WebCrypto helpers: AES-GCM encryption for tokens/API keys at rest.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToBase64(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(String(base64).trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(byteLength = 32) {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(value)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a, b) {
  const left = encoder.encode(String(a));
  const right = encoder.encode(String(b));
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

async function encryptionKey(env) {
  const raw = env?.TOKEN_ENCRYPTION_KEY;
  if (!raw) {
    const err = new Error('TOKEN_ENCRYPTION_KEY secret is not configured');
    err.code = 'encryption_not_configured';
    err.status = 503;
    throw err;
  }
  let keyBytes;
  try {
    keyBytes = base64ToBytes(raw);
  } catch {
    keyBytes = encoder.encode(String(raw));
  }
  if (keyBytes.length !== 32) {
    // Accept any passphrase-like secret by deriving a 32-byte key from it.
    keyBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', keyBytes));
  }
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Returns "v1.<base64 iv>.<base64 ciphertext>". */
export async function encryptSecret(env, plaintext) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(String(plaintext)));
  return `v1.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptSecret(env, stored) {
  if (!stored) return null;
  const parts = String(stored).split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    const err = new Error('Stored secret has an unrecognised format');
    err.code = 'decrypt_failed';
    err.status = 500;
    throw err;
  }
  const key = await encryptionKey(env);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(parts[1]) },
    key,
    base64ToBytes(parts[2]),
  );
  return decoder.decode(plaintext);
}

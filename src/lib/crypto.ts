const encoder = new TextEncoder();
const decoder = new TextDecoder();

const PBKDF2_ITERATIONS = 310_000;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buf = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function randomSaltBase64(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64(bytes);
}

export function randomSessionId(): string {
  return `ses_${randomToken(12)}`;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(value));
  return bytesToHex(new Uint8Array(digest));
}

export interface DerivedRoomCrypto {
  key: CryptoKey;
  passwordVerifier: string;
  fingerprint: string;
}

/**
 * Derives a non-extractable AES-256-GCM encryption key and a domain-separated
 * password verification hash from the user's room password and public room salt.
 * The raw password never leaves the device.
 */
export async function deriveRoomCrypto(
  password: string,
  saltBase64: string,
  options?: { extractable?: boolean }
): Promise<DerivedRoomCrypto> {
  const extractable = options?.extractable ?? false;
  const saltBytes = base64ToBytes(saltBase64);
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey', 'deriveBits']
  );

  // Key for AES-GCM encryption
  const key = await globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    extractable,
    ['encrypt', 'decrypt']
  );

  // Separate domain-separated verifier hash so password check never exposes the encryption key
  const verifySalt = encoder.encode(`${saltBase64}:sessiz-verify-v1`);
  const verifyBits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: verifySalt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  const passwordVerifier = bytesToHex(new Uint8Array(verifyBits));

  // Public short fingerprint derived from SHA-256(verifier) for out-of-band check
  const fpHash = await sha256Hex(`fp:${passwordVerifier}`);
  const fingerprint = `${fpHash.slice(0, 4)}-${fpHash.slice(4, 8)}-${fpHash.slice(8, 12)}`.toUpperCase();

  return { key, passwordVerifier, fingerprint };
}

export async function exportRoomKeyJwk(key: CryptoKey): Promise<JsonWebKey> {
  return globalThis.crypto.subtle.exportKey('jwk', key);
}

export async function importRoomKeyJwk(
  jwk: JsonWebKey,
  extractable = true
): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'AES-GCM', length: 256 },
    extractable,
    ['encrypt', 'decrypt']
  );
}

export async function encryptText(
  key: CryptoKey,
  plaintext: string
): Promise<{ ciphertext: string; iv: string }> {
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(plaintext)
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
    iv: bytesToBase64(iv),
  };
}

export async function decryptText(
  key: CryptoKey,
  ciphertextBase64: string,
  ivBase64: string
): Promise<string> {
  const iv = base64ToBytes(ivBase64);
  const data = base64ToBytes(ciphertextBase64);
  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    data
  );
  return decoder.decode(decrypted);
}

export async function encryptBytes(
  key: CryptoKey,
  plainBytes: ArrayBuffer
): Promise<{ encryptedBase64: string; iv: string }> {
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plainBytes
  );
  return {
    encryptedBase64: bytesToBase64(new Uint8Array(encrypted)),
    iv: bytesToBase64(iv),
  };
}

export async function decryptBytes(
  key: CryptoKey,
  encryptedBase64: string,
  ivBase64: string
): Promise<ArrayBuffer> {
  const iv = base64ToBytes(ivBase64);
  const data = base64ToBytes(encryptedBase64);
  return globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
}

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

  // Derive AES-GCM key and domain-separated verifier hash concurrently
  const verifySalt = encoder.encode(`${saltBase64}:sessiz-verify-v1`);
  const [key, verifyBits] = await Promise.all([
    globalThis.crypto.subtle.deriveKey(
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
    ),
    globalThis.crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: verifySalt,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    ),
  ]);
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

export async function encryptBytesRaw(
  key: CryptoKey,
  plainBytes: ArrayBuffer
): Promise<{ encryptedBytes: Uint8Array<ArrayBuffer>; iv: string }> {
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plainBytes
  );
  return {
    encryptedBytes: new Uint8Array(encrypted),
    iv: bytesToBase64(iv),
  };
}

export async function decryptBytesRaw(
  key: CryptoKey,
  encryptedBytes: ArrayBuffer | Uint8Array<ArrayBuffer>,
  ivBase64: string
): Promise<ArrayBuffer> {
  const iv = base64ToBytes(ivBase64);
  return globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, encryptedBytes);
}

export async function encryptBytes(
  key: CryptoKey,
  plainBytes: ArrayBuffer
): Promise<{ encryptedBase64: string; iv: string }> {
  const { encryptedBytes, iv } = await encryptBytesRaw(key, plainBytes);
  return {
    encryptedBase64: bytesToBase64(encryptedBytes),
    iv,
  };
}

export async function decryptBytes(
  key: CryptoKey,
  encryptedBase64: string,
  ivBase64: string
): Promise<ArrayBuffer> {
  const data = base64ToBytes(encryptedBase64);
  return decryptBytesRaw(key, data, ivBase64);
}

export interface PublicJoinKeyEnvelope {
  keyJwk: JsonWebKey;
  fingerprint: string;
  roomTitle: string;
}

/**
 * Generates an ephemeral ECDH P-256 keypair for passwordless public-room
 * join requests. The private key stays strictly on the requester's device.
 */
export async function generateJoinKeyPair(): Promise<{
  publicKeyJwk: string;
  privateKeyJwk: JsonWebKey;
}> {
  const pair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey']
  );
  const [pub, priv] = await Promise.all([
    globalThis.crypto.subtle.exportKey('jwk', pair.publicKey),
    globalThis.crypto.subtle.exportKey('jwk', pair.privateKey),
  ]);
  return {
    publicKeyJwk: JSON.stringify({ kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }),
    privateKeyJwk: priv,
  };
}

/**
 * Admin-side: wraps the room AES-256-GCM key and metadata for an approved
 * public join applicant using a fresh ephemeral ECDH P-256 keypair.
 */
export async function wrapRoomKeyForRequester(
  roomKey: CryptoKey,
  meta: { fingerprint: string; roomTitle: string },
  requesterPubkeyJson: string
): Promise<{
  encryptedRoomKey: string;
  keyWrapIv: string;
  approverPubkey: string;
}> {
  const parsedPub = JSON.parse(requesterPubkeyJson) as JsonWebKey;
  if (parsedPub.kty !== 'EC' || parsedPub.crv !== 'P-256' || !parsedPub.x || !parsedPub.y) {
    throw new Error('Invalid applicant public key.');
  }

  const requesterPub = await globalThis.crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: parsedPub.x, y: parsedPub.y, ext: true },
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const approverPair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey']
  );

  const wrappingKey = await globalThis.crypto.subtle.deriveKey(
    { name: 'ECDH', public: requesterPub },
    approverPair.privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );

  const roomKeyJwk = await exportRoomKeyJwk(roomKey);
  const envelope: PublicJoinKeyEnvelope = {
    keyJwk: roomKeyJwk,
    fingerprint: meta.fingerprint,
    roomTitle: meta.roomTitle,
  };
  const { ciphertext, iv } = await encryptText(wrappingKey, JSON.stringify(envelope));
  const approverPubJwk = await globalThis.crypto.subtle.exportKey('jwk', approverPair.publicKey);

  return {
    encryptedRoomKey: ciphertext,
    keyWrapIv: iv,
    approverPubkey: JSON.stringify({
      kty: approverPubJwk.kty,
      crv: approverPubJwk.crv,
      x: approverPubJwk.x,
      y: approverPubJwk.y,
    }),
  };
}

/**
 * Requester-side: unwraps the room AES-256-GCM key delivered by an admin
 * upon approval of a public join request.
 */
export async function unwrapRoomKeyForRequester(
  encryptedRoomKey: string,
  keyWrapIv: string,
  approverPubkeyJson: string,
  requesterPrivateKeyJwk: JsonWebKey
): Promise<{ key: CryptoKey; fingerprint: string; roomTitle: string }> {
  const parsedApproverPub = JSON.parse(approverPubkeyJson) as JsonWebKey;
  if (
    parsedApproverPub.kty !== 'EC' ||
    parsedApproverPub.crv !== 'P-256' ||
    !parsedApproverPub.x ||
    !parsedApproverPub.y
  ) {
    throw new Error('Invalid approver public key.');
  }

  const [approverPub, requesterPriv] = await Promise.all([
    globalThis.crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x: parsedApproverPub.x, y: parsedApproverPub.y, ext: true },
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    ),
    globalThis.crypto.subtle.importKey(
      'jwk',
      requesterPrivateKeyJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveKey']
    ),
  ]);

  const wrappingKey = await globalThis.crypto.subtle.deriveKey(
    { name: 'ECDH', public: approverPub },
    requesterPriv,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  const decryptedJson = await decryptText(wrappingKey, encryptedRoomKey, keyWrapIv);
  const envelope = JSON.parse(decryptedJson) as PublicJoinKeyEnvelope;
  const key = await importRoomKeyJwk(envelope.keyJwk, true);

  return {
    key,
    fingerprint: envelope.fingerprint,
    roomTitle: envelope.roomTitle,
  };
}

/**
 * Serializes a room key envelope for public rooms where admin approval is turned off.
 * Only used when both isPublic === true and requireApproval === false.
 */
export async function serializePublicKeyEnvelope(
  roomKey: CryptoKey,
  meta: { fingerprint: string; roomTitle: string }
): Promise<string> {
  const keyJwk = await exportRoomKeyJwk(roomKey);
  const envelope: PublicJoinKeyEnvelope = {
    keyJwk,
    fingerprint: meta.fingerprint,
    roomTitle: meta.roomTitle,
  };
  return JSON.stringify(envelope);
}

/**
 * Parses a public instant-join key envelope returned by the server for an open public room.
 */
export async function parsePublicKeyEnvelope(
  envelopeJson: string,
  extractable = true
): Promise<{ key: CryptoKey; fingerprint: string; roomTitle: string }> {
  const parsed = JSON.parse(envelopeJson) as Partial<PublicJoinKeyEnvelope>;
  if (!parsed || !parsed.keyJwk || parsed.keyJwk.kty !== 'oct' || typeof parsed.keyJwk.k !== 'string') {
    throw new Error('Invalid public room key envelope.');
  }
  const key = await importRoomKeyJwk(parsed.keyJwk, extractable);
  return {
    key,
    fingerprint: typeof parsed.fingerprint === 'string' && parsed.fingerprint ? parsed.fingerprint : 'Public',
    roomTitle: typeof parsed.roomTitle === 'string' ? parsed.roomTitle : '',
  };
}


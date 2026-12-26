import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptBytes,
  decryptText,
  deriveRoomCrypto,
  encryptBytes,
  encryptText,
  generateJoinKeyPair,
  randomSaltBase64,
  randomToken,
  sha256Hex,
  unwrapRoomKeyForRequester,
  wrapRoomKeyForRequester,
} from './crypto';

test('E2E encryption round-trips UTF-8 text and rejects wrong password', async () => {
  const salt = randomSaltBase64();
  const alice = await deriveRoomCrypto('secret-group-password-99', salt);
  const bob = await deriveRoomCrypto('secret-group-password-99', salt);
  const eve = await deriveRoomCrypto('wrong-password-00', salt);

  assert.equal(alice.passwordVerifier, bob.passwordVerifier);
  assert.equal(alice.fingerprint, bob.fingerprint);
  assert.notEqual(alice.passwordVerifier, eve.passwordVerifier);

  const plaintext = 'Hello! This message is end-to-end encrypted — auto-deletes after 24 hours.';
  const { ciphertext, iv } = await encryptText(alice.key, plaintext);
  assert.notEqual(ciphertext, plaintext);

  const decrypted = await decryptText(bob.key, ciphertext, iv);
  assert.equal(decrypted, plaintext);

  await assert.rejects(() => decryptText(eve.key, ciphertext, iv));
});

test('E2E binary encryption round-trips file bytes', async () => {
  const salt = randomSaltBase64();
  const cryptoCtx = await deriveRoomCrypto('file-password-2026', salt);
  const sample = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 42]);
  const { encryptedBase64, iv } = await encryptBytes(cryptoCtx.key, sample.buffer);
  const decryptedBuf = await decryptBytes(cryptoCtx.key, encryptedBase64, iv);
  assert.deepEqual(new Uint8Array(decryptedBuf), sample);
});

test('randomToken and sha256Hex produce deterministic hex digests', async () => {
  const t1 = randomToken(32);
  const t2 = randomToken(32);
  assert.equal(t1.length, 64);
  assert.notEqual(t1, t2);
  const h1 = await sha256Hex('quite');
  const h2 = await sha256Hex('quite');
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);
});

test('public join ECDH key wrap/unwrap securely delivers room key and metadata', async () => {
  const salt = randomSaltBase64();
  const roomCrypto = await deriveRoomCrypto('public-room-secret-key-2026', salt, {
    extractable: true,
  });
  const requester = await generateJoinKeyPair();
  const wrongRequester = await generateJoinKeyPair();

  const wrapped = await wrapRoomKeyForRequester(
    roomCrypto.key,
    { fingerprint: roomCrypto.fingerprint, roomTitle: 'Open Lounge' },
    requester.publicKeyJwk
  );

  const unwrapped = await unwrapRoomKeyForRequester(
    wrapped.encryptedRoomKey,
    wrapped.keyWrapIv,
    wrapped.approverPubkey,
    requester.privateKeyJwk
  );

  assert.equal(unwrapped.fingerprint, roomCrypto.fingerprint);
  assert.equal(unwrapped.roomTitle, 'Open Lounge');

  const { ciphertext, iv } = await encryptText(roomCrypto.key, 'Welcome to public E2E room');
  assert.equal(await decryptText(unwrapped.key, ciphertext, iv), 'Welcome to public E2E room');

  await assert.rejects(() =>
    unwrapRoomKeyForRequester(
      wrapped.encryptedRoomKey,
      wrapped.keyWrapIv,
      wrapped.approverPubkey,
      wrongRequester.privateKeyJwk
    )
  );
});


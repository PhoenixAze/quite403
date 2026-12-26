import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBytes,
  formatRoomId,
  generateRoomId,
  getPasswordStrength,
  isSafeHttpUrl,
  MAX_JOIN_NOTE_LENGTH,
  normalizeServerUrl,
  sanitizeFileName,
  sanitizeJoinNote,
  validateNick,
  validatePassword,
  validateRoomId,
} from './validation';
import { formatRemainingTtl, isExpired, isExpiringSoon } from './ttl';

test('validateRoomId enforces exactly 10 numeric digits', () => {
  assert.equal(validateRoomId('4829103745').valid, true);
  assert.equal(validateRoomId('482 910 3745').cleaned, '4829103745');
  assert.equal(validateRoomId('12345').valid, false);
  assert.equal(validateRoomId('482910374a').valid, false);
  assert.equal(validateRoomId('').valid, false);
});

test('generateRoomId always returns 10 digits without leading zero', () => {
  for (let i = 0; i < 20; i++) {
    const id = generateRoomId();
    assert.match(id, /^[1-9]\d{9}$/);
  }
});

test('formatRoomId groups digits cleanly', () => {
  assert.equal(formatRoomId('4829103745'), '482 910 3745');
});

test('normalizeServerUrl detects supabase vs local relay mode', () => {
  const sb = normalizeServerUrl('https://abcxyz.supabase.co/');
  assert.equal(sb.valid, true);
  assert.equal(sb.mode, 'supabase');
  assert.equal(sb.url, 'https://abcxyz.supabase.co');

  const local = normalizeServerUrl('http://localhost:3000', 'http://localhost:3000');
  assert.equal(local.valid, true);
  assert.equal(local.mode, 'relay');

  const bad = normalizeServerUrl('javascript:alert(1)');
  assert.equal(bad.valid, false);
});

test('validateNick and validatePassword enforce boundaries', () => {
  assert.equal(validateNick('A').valid, false);
  assert.equal(validateNick('  Guest  ').cleaned, 'Guest');
  assert.equal(validateNick('x'.repeat(25)).valid, false);
  assert.equal(validatePassword('12345').valid, false);
  assert.equal(validatePassword('123456789').valid, false);
  assert.equal(validatePassword('secret-pass-2026').valid, true);
  assert.equal(getPasswordStrength('123456').level, 'weak');
  assert.equal(getPasswordStrength('hello12345').level, 'medium');
  assert.equal(getPasswordStrength('Secret!Group#2026').level, 'strong');
});

test('sanitizeFileName removes path traversal and control chars', () => {
  assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFileName('doc\n.pdf'), 'doc.pdf');
});

test('isSafeHttpUrl blocks javascript and data schemes', () => {
  assert.equal(isSafeHttpUrl('https://supabase.com'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>'), false);
});

test('formatBytes returns human-readable sizes', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2.00 MB');
});

test('TTL helpers accurately track 24h expiry', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const in24h = new Date(now + 24 * 3600 * 1000).toISOString();
  const in30m = new Date(now + 30 * 60 * 1000).toISOString();
  const past = new Date(now - 5000).toISOString();

  assert.equal(isExpired(in24h, now), false);
  assert.equal(isExpired(past, now), true);
  assert.equal(isExpiringSoon(in30m, now), true);
  assert.equal(isExpiringSoon(in24h, now), false);
  assert.equal(formatRemainingTtl(in24h, now), '24h 00m');
  assert.equal(formatRemainingTtl(past, now), 'expired');
});

test('normalizeNickKey and getNickInitials handle whitespace and casing', async () => {
  const { normalizeNickKey, getNickInitials } = await import('./validation');
  assert.equal(normalizeNickKey('  Alice   Smith '), 'alice smith');
  assert.equal(normalizeNickKey('ALICE smith'), normalizeNickKey('alice  smith'));
  assert.equal(getNickInitials('Alice Smith'), 'AS');
  assert.equal(getNickInitials('tux'), 'TU');
});

test('sanitizeJoinNote trims, strips unsafe control chars, preserves newlines, and caps length', () => {
  assert.equal(sanitizeJoinNote('  Hello\u0000\u0007 world\nLine 2  '), 'Hello world\nLine 2');
  assert.equal(sanitizeJoinNote('   '), '');
  const overlong = 'a'.repeat(MAX_JOIN_NOTE_LENGTH + 40);
  assert.equal(sanitizeJoinNote(overlong).length, MAX_JOIN_NOTE_LENGTH);
});


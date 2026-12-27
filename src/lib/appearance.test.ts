import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPEARANCE_STORAGE_KEY,
  CHAT_PALETTES,
  DEFAULT_APPEARANCE,
  loadAppearance,
  saveAppearance,
} from './appearance';
import { sanitizeEmoji } from './emojis';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return mockStorage;
}

test('appearance preferences round-trip cleanly and sanitize invalid stored values', () => {
  const storage = installMemoryLocalStorage();

  // Empty storage yields defaults
  assert.deepEqual(loadAppearance(), DEFAULT_APPEARANCE);

  // Valid round-trip
  saveAppearance({
    paletteId: 'pine',
    fontFamily: 'lora',
    fontSize: 'lg',
    density: 'relaxed',
    bubbleRadius: 'round',
    liquidGlass: false,
    showAvatars: false,
    showTtl: false,
  });
  assert.deepEqual(loadAppearance(), {
    paletteId: 'pine',
    fontFamily: 'lora',
    fontSize: 'lg',
    density: 'relaxed',
    bubbleRadius: 'round',
    liquidGlass: false,
    showAvatars: false,
    showTtl: false,
  });

  // Invalid keys fall back gracefully to defaults
  storage.setItem(
    APPEARANCE_STORAGE_KEY,
    JSON.stringify({
      paletteId: 'neon-pink',
      fontFamily: 'comic-sans',
      fontSize: 'huge',
      density: 'chaos',
      bubbleRadius: 'triangle',
      liquidGlass: 'shiny',
      showAvatars: 'yes',
      showTtl: false,
    })
  );
  assert.deepEqual(loadAppearance(), {
    ...DEFAULT_APPEARANCE,
    showTtl: false,
  });
});

test('all chat palettes have unique ids and valid hex canvas/surface/text tokens', () => {
  const ids = new Set(CHAT_PALETTES.map((p) => p.id));
  assert.equal(ids.size, CHAT_PALETTES.length);
  assert.ok(CHAT_PALETTES.length >= 6);
  for (const palette of CHAT_PALETTES) {
    assert.match(palette.vars.canvas, /^#[0-9a-fA-F]{6}$/);
    assert.match(palette.vars.surface, /^#[0-9a-fA-F]{6}$/);
    assert.match(palette.vars.ink, /^#[0-9a-fA-F]{6}$/);
  }
});

test('sanitizeEmoji extracts a single trimmed emoji sequence safely', () => {
  assert.equal(sanitizeEmoji('  🔥  '), '🔥');
  assert.equal(sanitizeEmoji('👍❤️'), '👍');
  assert.equal(sanitizeEmoji('   '), '');
});

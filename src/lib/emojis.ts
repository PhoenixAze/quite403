export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥'] as const;

export const NATIVE_EMOJI_GROUPS: Array<{ label: string; emojis: string[] }> = [
  {
    label: 'Smileys',
    emojis: [
      '😀', '😄', '😁', '😂', '🤣', '😊', '🙂', '😉',
      '😍', '😘', '😎', '🤔', '🤨', '😐', '😑', '🙄',
      '😮', '😲', '😳', '🥺', '😢', '😭', '😤', '😡',
      '🤯', '😴', '🤫', '🤭', '🫠', '🫡', '😬', '🤝',
    ],
  },
  {
    label: 'Gestures',
    emojis: [
      '👍', '👎', '👏', '🙌', '🙏', '✌️', '👌', '🤌',
      '🤞', '🫶', '💪', '👀', '🧠', '💯', '✅', '❌',
    ],
  },
  {
    label: 'Symbols & Objects',
    emojis: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍',
      '🔥', '⭐', '✨', '🎉', '🚀', '☕', '🔒', '📌',
    ],
  },
];

export function sanitizeEmoji(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Take at most one grapheme-like sequence (handles ZWJ / skin-tone / variation selectors)
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const first = seg.segment(trimmed)[Symbol.iterator]().next();
    if (first.done || !first.value) return '';
    return first.value.segment.slice(0, 16);
  }
  return Array.from(trimmed).slice(0, 4).join('').slice(0, 16);
}

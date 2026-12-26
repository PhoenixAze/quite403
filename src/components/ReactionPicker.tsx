import { useEffect, useRef, useState } from 'react';
import { Plus, Send } from 'lucide-react';
import { NATIVE_EMOJI_GROUPS, QUICK_REACTIONS, sanitizeEmoji } from '../lib/emojis';

interface ReactionPickerProps {
  align: 'left' | 'right';
  onPick: (emoji: string) => void;
  onClose: () => void;
}

export function ReactionPicker({ align, onPick, onClose }: ReactionPickerProps) {
  const [expanded, setExpanded] = useState(false);
  const [customEmoji, setCustomEmoji] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = sanitizeEmoji(customEmoji);
    if (!cleaned) return;
    onPick(cleaned);
    setCustomEmoji('');
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Add emoji reaction"
      className={`absolute bottom-full mb-1.5 z-30 rounded-xl border border-[var(--q-border-strong)] bg-[var(--q-surface)] shadow-xl ${
        align === 'right' ? 'right-0' : 'left-0'
      }`}
    >
      {/* Quick reactions bar */}
      <div className="flex items-center gap-0.5 p-1">
        {QUICK_REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => onPick(emoji)}
            aria-label={`React with ${emoji}`}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-base font-emoji hover:bg-[var(--q-elevated)] transition-colors"
          >
            {emoji}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-label="More emojis"
          title="More emojis"
          className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
            expanded
              ? 'bg-[var(--q-elevated)] text-[var(--q-ink)]'
              : 'text-[var(--q-ink-secondary)] hover:bg-[var(--q-elevated)] hover:text-[var(--q-ink)]'
          }`}
        >
          <Plus className={`w-4 h-4 transition-transform ${expanded ? 'rotate-45' : ''}`} />
        </button>
      </div>

      {/* Expandable native OS emoji grid + custom input */}
      {expanded && (
        <div className="w-[272px] border-t border-[var(--q-border)] p-2 space-y-2.5">
          <form onSubmit={handleCustomSubmit} className="flex items-center gap-1.5">
            <input
              type="text"
              value={customEmoji}
              onChange={(e) => setCustomEmoji(e.target.value)}
              placeholder="Paste or use OS emoji key..."
              aria-label="Custom system emoji"
              title="Tip: Windows (Win + .), macOS (Ctrl + Cmd + Space), Linux (Ctrl + .)"
              className="flex-1 min-w-0 h-8 px-2.5 rounded-md border border-[var(--q-border)] bg-[var(--q-canvas)] text-xs text-[var(--q-ink)] placeholder:text-[var(--q-ink-muted)] font-emoji focus:border-[var(--q-border-strong)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!sanitizeEmoji(customEmoji)}
              aria-label="Send custom emoji reaction"
              className="h-8 w-8 rounded-md bg-[var(--q-accent)] text-[var(--q-accent-text)] disabled:opacity-40 inline-flex items-center justify-center shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>

          <div className="max-h-48 overflow-y-auto space-y-2 pr-0.5">
            {NATIVE_EMOJI_GROUPS.map((group) => (
              <div key={group.label} className="space-y-1">
                <p className="px-1 text-[10px] font-medium uppercase tracking-wider text-[var(--q-ink-muted)]">
                  {group.label}
                </p>
                <div className="grid grid-cols-8 gap-0.5">
                  {group.emojis.map((emoji) => (
                    <button
                      key={`${group.label}-${emoji}`}
                      type="button"
                      onClick={() => onPick(emoji)}
                      aria-label={`React with ${emoji}`}
                      className="w-8 h-8 rounded-md flex items-center justify-center text-base font-emoji hover:bg-[var(--q-elevated)] transition-colors"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <p className="px-1 text-[10px] text-[var(--q-ink-muted)] leading-snug">
            Uses your device&apos;s emoji pack. Tip: press{' '}
            <kbd className="font-mono text-[var(--q-ink-secondary)]">Win+.</kbd> /{' '}
            <kbd className="font-mono text-[var(--q-ink-secondary)]">⌃⌘Space</kbd> for more.
          </p>
        </div>
      )}
    </div>
  );
}

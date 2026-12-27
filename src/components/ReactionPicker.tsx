import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Send } from 'lucide-react';
import { NATIVE_EMOJI_GROUPS, QUICK_REACTIONS, sanitizeEmoji } from '../lib/emojis';

interface ReactionPickerProps {
  align: 'left' | 'right';
  openDown?: boolean;
  onPick: (emoji: string) => void;
  onClose: () => void;
}

export function ReactionPicker({ align, openDown = false, onPick, onClose }: ReactionPickerProps) {
  const [expanded, setExpanded] = useState(false);
  const [customEmoji, setCustomEmoji] = useState('');
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (target.closest('[data-reaction-picker], [data-reaction-trigger]')) return;
      onClose();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleaned = sanitizeEmoji(customEmoji);
    if (!cleaned) return;
    onPick(cleaned);
    setCustomEmoji('');
  };

  const panel = (
    <div
      ref={rootRef}
      data-reaction-picker="panel"
      role="dialog"
      aria-label="Add emoji reaction"
      onClick={(e) => e.stopPropagation()}
      className={
        isMobile
          ? 'q-glass-modal fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-50 rounded-xl border max-h-[70dvh] overflow-y-auto'
          : `q-glass-modal absolute z-50 rounded-xl border ${
              openDown ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
            } ${align === 'right' ? 'right-0' : 'left-0'}`
      }
    >
        {/* Quick reactions bar */}
        <div className="flex items-center justify-between sm:justify-start gap-0.5 p-1.5 sm:p-1">
          {QUICK_REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onPick(emoji);
              }}
              aria-label={`React with ${emoji}`}
              className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-lg sm:text-base font-emoji hover:bg-[var(--q-elevated)] active:bg-[var(--q-elevated)] active:scale-90 transition-transform"
            >
              {emoji}
            </button>
          ))}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((prev) => !prev);
            }}
            aria-expanded={expanded}
            aria-label="More emojis"
            title="More emojis"
            className={`w-10 h-10 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center transition-colors ${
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
          <div className="w-full sm:w-[272px] border-t border-[var(--q-border)] p-2.5 sm:p-2 space-y-2.5">
            <form onSubmit={handleCustomSubmit} className="flex items-center gap-1.5">
              <input
                type="text"
                value={customEmoji}
                onChange={(e) => setCustomEmoji(e.target.value)}
                placeholder="Paste or type emoji..."
                aria-label="Custom system emoji"
                title="Tip: Windows (Win + .), macOS (Ctrl + Cmd + Space), Linux (Ctrl + .)"
                className="flex-1 min-w-0 h-9 sm:h-8 px-2.5 rounded-md border border-[var(--q-border)] bg-[var(--q-canvas)] text-sm sm:text-xs text-[var(--q-ink)] placeholder:text-[var(--q-ink-muted)] font-emoji focus:border-[var(--q-border-strong)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!sanitizeEmoji(customEmoji)}
                aria-label="Send custom emoji reaction"
                className="h-9 w-9 sm:h-8 sm:w-8 rounded-md bg-[var(--q-accent)] text-[var(--q-accent-text)] disabled:opacity-40 inline-flex items-center justify-center shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>

            <div className="max-h-52 sm:max-h-48 overflow-y-auto space-y-2 pr-0.5">
              {NATIVE_EMOJI_GROUPS.map((group) => (
                <div key={group.label} className="space-y-1">
                  <p className="px-1 text-[10px] font-medium text-[var(--q-ink-muted)]">
                    {group.label}
                  </p>
                  <div className="grid grid-cols-7 sm:grid-cols-8 gap-0.5">
                    {group.emojis.map((emoji) => (
                      <button
                        key={`${group.label}-${emoji}`}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPick(emoji);
                        }}
                        aria-label={`React with ${emoji}`}
                        className="w-9 h-9 sm:w-8 sm:h-8 rounded-md flex items-center justify-center text-lg sm:text-base font-emoji hover:bg-[var(--q-elevated)] active:bg-[var(--q-elevated)] active:scale-90 transition-transform"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <p className="hidden sm:block px-1 text-[10px] text-[var(--q-ink-muted)] leading-snug">
              Uses your device&apos;s emoji pack. Tip: press{' '}
              <kbd className="font-mono text-[var(--q-ink-secondary)]">Win+.</kbd> /{' '}
              <kbd className="font-mono text-[var(--q-ink-secondary)]">⌃⌘Space</kbd> for more.
            </p>
          </div>
        )}
      </div>
  );

  if (isMobile && typeof document !== 'undefined') {
    return createPortal(
      <>
        <div
          aria-hidden="true"
          data-reaction-picker="backdrop"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="q-glass-backdrop fixed inset-0 z-40"
        />
        {panel}
      </>,
      document.body
    );
  }

  return panel;
}

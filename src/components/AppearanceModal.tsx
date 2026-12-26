import { useEffect } from 'react';
import { Check, Palette, RotateCcw, Type, X, LayoutList } from 'lucide-react';
import {
  CHAT_PALETTES,
  DEFAULT_APPEARANCE,
  DENSITY_OPTIONS,
  FONT_OPTIONS,
  FONT_SIZE_OPTIONS,
  getFontById,
  getFontSizeById,
  getRadiusById,
  RADIUS_OPTIONS,
  type AppearancePreferences,
} from '../lib/appearance';

interface AppearanceModalProps {
  open: boolean;
  preferences: AppearancePreferences;
  onChange: (next: AppearancePreferences) => void;
  onClose: () => void;
}

export function AppearanceModal({
  open,
  preferences,
  onChange,
  onClose,
}: AppearanceModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const activeFont = getFontById(preferences.fontFamily);
  const activeSize = getFontSizeById(preferences.fontSize);
  const activeRadius = getRadiusById(preferences.bubbleRadius);

  const previewGapClass =
    preferences.density === 'compact'
      ? 'space-y-1.5'
      : preferences.density === 'relaxed'
        ? 'space-y-3.5'
        : 'space-y-2.5';

  const previewPadClass =
    preferences.density === 'compact'
      ? 'px-3 py-1.5'
      : preferences.density === 'relaxed'
        ? 'px-4 py-3'
        : 'px-3.5 py-2.5';

  const update = <K extends keyof AppearancePreferences>(
    key: K,
    value: AppearancePreferences[K]
  ) => {
    onChange({ ...preferences, [key]: value });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Appearance settings"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-xl border border-[var(--q-border-strong)] bg-[var(--q-surface)] text-[var(--q-ink)] overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[var(--q-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <Palette className="w-4 h-4 text-[var(--q-ink-secondary)]" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--q-ink)]">Appearance</h2>
              <p className="text-xs text-[var(--q-ink-muted)]">
                Saved locally on this device. Applies to all your chats.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChange(DEFAULT_APPEARANCE)}
              className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-[var(--q-border)] text-xs text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Reset
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close appearance settings"
              className="p-1.5 rounded-md text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:bg-[var(--q-elevated)] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 sm:py-5 space-y-5 sm:space-y-6">
          {/* Live chat preview */}
          <section
            aria-label="Live preview"
            className={`rounded-xl border border-[var(--q-border)] bg-[var(--q-canvas)] p-4 ${previewGapClass}`}
          >
            <div className="flex items-end gap-2">
              {preferences.showAvatars && (
                <span className="w-7 h-7 rounded-full bg-[var(--q-elevated)] border border-[var(--q-border)] text-[10px] font-semibold text-[var(--q-ink-secondary)] flex items-center justify-center shrink-0">
                  AL
                </span>
              )}
              <div className="space-y-1 max-w-[82%]">
                <span className="block px-1 text-[11px] font-semibold text-[var(--q-ink-secondary)]">
                  alice
                </span>
                <div
                  className={`${previewPadClass} border border-[var(--q-other-border)] bg-[var(--q-other-bg)] text-[var(--q-other-text)]`}
                  style={{
                    borderRadius: `${activeRadius.radius} ${activeRadius.radius} ${activeRadius.radius} ${activeRadius.tail}`,
                    fontFamily: activeFont.stack,
                    fontSize: activeSize.px,
                    lineHeight: activeSize.lineHeight,
                  }}
                >
                  <p>Did you check the new encrypted group layout?</p>
                  <div className="mt-1.5 flex items-center justify-end gap-1.5 text-[10px] font-mono tabular-nums text-[var(--q-ink-muted)]">
                    <span>14:22</span>
                    {preferences.showTtl && (
                      <>
                        <span>·</span>
                        <span>23h 58m</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1 px-1">
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-[var(--q-border)] bg-[var(--q-elevated)] text-[11px] text-[var(--q-ink-secondary)]">
                    <span className="font-emoji">👍</span>
                    <span className="font-mono tabular-nums">2</span>
                  </span>
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <div
                className={`${previewPadClass} max-w-[82%] bg-[var(--q-self-bg)] text-[var(--q-self-text)] border border-[var(--q-self-border)]`}
                style={{
                  borderRadius: `${activeRadius.radius} ${activeRadius.radius} ${activeRadius.tail} ${activeRadius.radius}`,
                  fontFamily: activeFont.stack,
                  fontSize: activeSize.px,
                  lineHeight: activeSize.lineHeight,
                }}
              >
                <div className="mb-1.5 pl-2 border-l-2 border-current/35 text-[11px] opacity-80 leading-snug">
                  <span className="font-semibold block">alice</span>
                  <span className="line-clamp-1">Did you check the new encrypted group layout?</span>
                </div>
                <p>Yes — dark palette feels much calmer on the eyes.</p>
                <div
                  className="mt-1.5 flex items-center justify-end gap-1.5 text-[10px] font-mono tabular-nums"
                  style={{ color: 'var(--q-self-muted)' }}
                >
                  <span>14:23</span>
                  {preferences.showTtl && (
                    <>
                      <span>·</span>
                      <span>23h 59m</span>
                    </>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Dark theme palettes */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Palette className="w-3.5 h-3.5 text-[var(--q-ink-muted)]" aria-hidden="true" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--q-ink-secondary)]">
                Dark color palette
              </h3>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {CHAT_PALETTES.map((palette) => {
                const selected = preferences.paletteId === palette.id;
                return (
                  <button
                    key={palette.id}
                    type="button"
                    onClick={() => update('paletteId', palette.id)}
                    aria-pressed={selected}
                    className={`group relative rounded-lg p-2.5 text-left border transition-colors ${
                      selected
                        ? 'border-[var(--q-accent)] bg-[var(--q-elevated)]'
                        : 'border-[var(--q-border)] bg-[var(--q-canvas)] hover:border-[var(--q-border-strong)]'
                    }`}
                  >
                    <div className="flex items-center gap-1 mb-2.5">
                      {palette.swatches.map((hex, i) => (
                        <span
                          key={i}
                          className="h-4 flex-1 rounded-sm border border-white/10"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-[var(--q-ink)] truncate">
                        {palette.name}
                      </span>
                      {selected && (
                        <Check
                          className="w-3.5 h-3.5 shrink-0 text-[var(--q-accent)]"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <span className="block text-[10px] text-[var(--q-ink-muted)] truncate mt-0.5">
                      {palette.description}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Typography */}
          <section className="space-y-4">
            <div className="flex items-center gap-2">
              <Type className="w-3.5 h-3.5 text-[var(--q-ink-muted)]" aria-hidden="true" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--q-ink-secondary)]">
                Typography
              </h3>
            </div>

            <div className="space-y-2">
              <label className="text-xs text-[var(--q-ink-secondary)]">Font family</label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {FONT_OPTIONS.map((font) => {
                  const selected = preferences.fontFamily === font.id;
                  return (
                    <button
                      key={font.id}
                      type="button"
                      onClick={() => update('fontFamily', font.id)}
                      aria-pressed={selected}
                      className={`px-3 py-2.5 rounded-lg border text-left transition-colors ${
                        selected
                          ? 'border-[var(--q-accent)] bg-[var(--q-elevated)] text-[var(--q-ink)]'
                          : 'border-[var(--q-border)] bg-[var(--q-canvas)] text-[var(--q-ink-secondary)] hover:border-[var(--q-border-strong)] hover:text-[var(--q-ink)]'
                      }`}
                    >
                      <span
                        className="block text-sm font-medium leading-tight"
                        style={{ fontFamily: font.stack }}
                      >
                        {font.label}
                      </span>
                      <span className="block text-[11px] text-[var(--q-ink-muted)] mt-0.5">
                        {font.sample}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs text-[var(--q-ink-secondary)]">Message text size</label>
                <span className="text-xs font-mono tabular-nums text-[var(--q-ink-muted)]">
                  {activeSize.px}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {FONT_SIZE_OPTIONS.map((opt) => {
                  const selected = preferences.fontSize === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => update('fontSize', opt.id)}
                      aria-pressed={selected}
                      className={`h-9 rounded-lg border text-xs font-medium transition-colors flex items-center justify-center gap-1.5 ${
                        selected
                          ? 'border-[var(--q-accent)] bg-[var(--q-accent)] text-[var(--q-accent-text)]'
                          : 'border-[var(--q-border)] bg-[var(--q-canvas)] text-[var(--q-ink-secondary)] hover:border-[var(--q-border-strong)] hover:text-[var(--q-ink)]'
                      }`}
                    >
                      <span>{opt.label}</span>
                      <span className="font-mono text-[10px] opacity-75">{opt.px}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Layout & visibility */}
          <section className="space-y-4">
            <div className="flex items-center gap-2">
              <LayoutList className="w-3.5 h-3.5 text-[var(--q-ink-muted)]" aria-hidden="true" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--q-ink-secondary)]">
                Chat layout
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-xs text-[var(--q-ink-secondary)]">Message spacing</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {DENSITY_OPTIONS.map((opt) => {
                    const selected = preferences.density === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => update('density', opt.id)}
                        aria-pressed={selected}
                        className={`h-8 rounded-md border text-xs font-medium transition-colors ${
                          selected
                            ? 'border-[var(--q-accent)] bg-[var(--q-elevated)] text-[var(--q-ink)]'
                            : 'border-[var(--q-border)] bg-[var(--q-canvas)] text-[var(--q-ink-secondary)] hover:border-[var(--q-border-strong)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-xs text-[var(--q-ink-secondary)]">Bubble corners</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {RADIUS_OPTIONS.map((opt) => {
                    const selected = preferences.bubbleRadius === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => update('bubbleRadius', opt.id)}
                        aria-pressed={selected}
                        className={`h-8 rounded-md border text-xs font-medium transition-colors ${
                          selected
                            ? 'border-[var(--q-accent)] bg-[var(--q-elevated)] text-[var(--q-ink)]'
                            : 'border-[var(--q-border)] bg-[var(--q-canvas)] text-[var(--q-ink-secondary)] hover:border-[var(--q-border-strong)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--q-border)] bg-[var(--q-canvas)] px-3.5 py-2.5 cursor-pointer hover:border-[var(--q-border-strong)] transition-colors">
                <div>
                  <span className="block text-xs font-medium text-[var(--q-ink)]">
                    Show member avatars
                  </span>
                  <span className="block text-[11px] text-[var(--q-ink-muted)]">
                    Initials beside incoming messages
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.showAvatars}
                  onChange={(e) => update('showAvatars', e.target.checked)}
                  className="h-4 w-4 accent-[var(--q-accent)] rounded"
                />
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--q-border)] bg-[var(--q-canvas)] px-3.5 py-2.5 cursor-pointer hover:border-[var(--q-border-strong)] transition-colors">
                <div>
                  <span className="block text-xs font-medium text-[var(--q-ink)]">
                    Show 24h countdown
                  </span>
                  <span className="block text-[11px] text-[var(--q-ink-muted)]">
                    Remaining time until auto-delete
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.showTtl}
                  onChange={(e) => update('showTtl', e.target.checked)}
                  className="h-4 w-4 accent-[var(--q-accent)] rounded"
                />
              </label>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-[var(--q-border)] flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="h-9 sm:h-8 px-4 rounded-md bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-xs font-semibold transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

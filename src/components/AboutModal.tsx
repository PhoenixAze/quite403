import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

interface AboutModalProps {
  open: boolean;
  onClose: () => void;
}

const SPECS = [
  { label: 'Encryption', value: 'Local AES-256-GCM' },
  { label: 'Entry policy', value: 'Private or public with approval' },
  { label: 'Key exchange', value: 'ECDH P-256 for public rooms' },
  { label: 'Retention', value: '24-hour automatic purge' },
  { label: 'Identity', value: 'Temporary nickname only' },
  { label: 'Direct messages', value: 'Disabled (group rooms only)' },
  { label: 'Session storage', value: 'Local device or RAM-only' },
];

export function AboutModal({ open, onClose }: AboutModalProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleKeyDown);
    closeBtnRef.current?.focus();

    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 sm:p-6"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-modal-title"
        aria-describedby="about-modal-subtitle"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[480px] max-h-[86vh] flex flex-col rounded-xl border border-[var(--q-border-strong)] bg-[var(--q-surface)] text-[var(--q-ink)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[var(--q-border)] shrink-0">
          <div className="space-y-0.5">
            <h2
              id="about-modal-title"
              className="text-base font-semibold tracking-tight text-[var(--q-ink)]"
            >
              About Quite
            </h2>
            <p id="about-modal-subtitle" className="text-xs text-[var(--q-ink-secondary)]">
              Anonymous, end-to-end encrypted group rooms.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close about dialog"
            className="p-1.5 rounded-md text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:bg-[var(--q-elevated)] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-sm leading-relaxed text-[var(--q-ink-secondary)]">
          <p>
            Quite creates temporary group rooms that clear themselves automatically after 24 hours.
            There are no accounts, no phone numbers, and no direct messages. Share a 10-digit room
            ID, approve every member who asks to enter, and encrypt every message and file locally
            on your device before it is sent.
          </p>

          <dl className="divide-y divide-[var(--q-border)] border-t border-b border-[var(--q-border)] text-xs">
            {SPECS.map((item) => (
              <div key={item.label} className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-[var(--q-ink-muted)] shrink-0">{item.label}</dt>
                <dd className="text-[var(--q-ink)] font-medium text-right tabular-nums">
                  {item.value}
                </dd>
              </div>
            ))}
          </dl>

          <div className="space-y-1.5 text-xs text-[var(--q-ink-muted)]">
            <p>
              <span className="text-[var(--q-ink-secondary)] font-medium">Private rooms</span>{' '}
              require both the shared password and admin approval.
            </p>
            <p>
              <span className="text-[var(--q-ink-secondary)] font-medium">Public rooms</span> let
              anyone with the 10-digit ID request entry with a nickname and optional note; approved
              members receive the encryption key directly via ECDH P-256.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end px-5 py-3.5 border-t border-[var(--q-border)] bg-[var(--q-canvas)] shrink-0">
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-lg bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-xs font-semibold transition-colors whitespace-nowrap"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

interface ReadmeModalProps {
  open: boolean;
  acknowledged: boolean;
  onAcknowledge: () => void;
  onClose: () => void;
}

export function ReadmeModal({ open, acknowledged, onAcknowledge, onClose }: ReadmeModalProps) {
  const acknowledgeBtnRef = useRef<HTMLButtonElement | null>(null);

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
    acknowledgeBtnRef.current?.focus();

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
        aria-labelledby="readme-modal-title"
        aria-describedby="readme-modal-subtitle"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[600px] max-h-[86vh] flex flex-col rounded-xl border border-[var(--q-border-strong)] bg-[var(--q-surface)] text-[var(--q-ink)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-[var(--q-border)] shrink-0">
          <div className="space-y-1">
            <h2
              id="readme-modal-title"
              className="text-lg font-semibold tracking-tight text-[var(--q-ink)]"
            >
              READ ME ! — Important Notice &amp; Disclaimer
            </h2>
            <p id="readme-modal-subtitle" className="text-xs text-[var(--q-ink-secondary)]">
              Please read this notice carefully before accessing Quite.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close notice"
            className="p-1.5 rounded-md text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:bg-[var(--q-elevated)] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 text-sm leading-relaxed text-[var(--q-ink-secondary)]">
          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              1. Purpose of the Application
            </h3>
            <p>
              Quite is a messaging application created for anonymous, privacy-oriented group
              communication. Messages and uploaded files are encrypted on your device prior to
              transmission and are scheduled for automatic deletion after 24 hours.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              2. AI-Assisted Development
            </h3>
            <p>
              This software was designed and developed with the assistance of artificial
              intelligence (AI) tools. While reasonable care has been taken to produce functional
              code, AI-assisted software may contain unforeseen flaws, limitations, or errors and
              should not be treated as a formally audited security product.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              3. Limitation of Liability &amp; Disclaimer of Warranties
            </h3>
            <p>
              This application is provided strictly &ldquo;as is&rdquo; and &ldquo;as
              available,&rdquo; without warranties of any kind, whether express or implied. Neither
              the creator, contributors, nor the application itself assumes any responsibility or
              liability for any messages, files, conduct, damages, losses, or legal consequences
              resulting from the use or misuse of this software.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              4. User Responsibility
            </h3>
            <p>
              By continuing past this notice, you acknowledge that you are solely responsible for
              your actions, the content you transmit or receive, compliance with all applicable
              laws and regulations in your jurisdiction, and the safekeeping of your group ID and
              password.
            </p>
          </section>
        </div>

        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 px-6 py-4 border-t border-[var(--q-border)] bg-[var(--q-canvas)] shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-4 rounded-lg border border-[var(--q-border)] text-sm font-medium text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors whitespace-nowrap"
          >
            Close
          </button>
          <button
            ref={acknowledgeBtnRef}
            type="button"
            onClick={onAcknowledge}
            className="h-10 px-5 rounded-lg bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-sm font-semibold transition-colors whitespace-nowrap"
          >
            {acknowledged ? 'Done reading' : 'I have read and understand'}
          </button>
        </div>
      </div>
    </div>
  );
}

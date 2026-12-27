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
        className="w-full max-w-[640px] max-h-[86vh] flex flex-col rounded-xl border border-[var(--q-border-strong)] bg-[var(--q-surface)] text-[var(--q-ink)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-[var(--q-border)] shrink-0">
          <div className="space-y-1">
            <h2
              id="readme-modal-title"
              className="text-lg font-semibold tracking-tight text-[var(--q-ink)]"
            >
              READ ME ! — Important Notice, Acceptable Use &amp; Disclaimer
            </h2>
            <p id="readme-modal-subtitle" className="text-xs text-[var(--q-ink-secondary)]">
              Please read these terms and safety guidelines carefully before accessing Quite.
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
              Quite is built for lawful, anonymous, privacy-oriented group communication. It offers
              no direct messages, supports optional admin approval for new members, encrypts message
              and file payloads on your device before transmission, and automatically schedules
              content for deletion after 24 hours.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              2. Acceptable Use &amp; Strictly Prohibited Activity
            </h3>
            <p>
              Privacy is meant to protect everyday communication — never to shield harm. You agree
              not to use Quite with malicious intent or in any way that harms others, violates
              applicable laws, or abuses this service. Strictly prohibited uses include:
            </p>
            <ul className="list-disc pl-5 space-y-1.5 text-[13px] leading-relaxed">
              <li>
                <span className="text-[var(--q-ink)] font-medium">Illegal or fraudulent activity:</span>{' '}
                scams, phishing, extortion, blackmail, identity theft, or coordinating unlawful
                acts.
              </li>
              <li>
                <span className="text-[var(--q-ink)] font-medium">Harassment and real-world harm:</span>{' '}
                threats, stalking, intimidation, doxxing, targeted abuse, hate speech, or
                incitement to violence.
              </li>
              <li>
                <span className="text-[var(--q-ink)] font-medium">Exploitative or non-consensual content:</span>{' '}
                sharing abusive, harmful, non-consensual intimate, or illegal material of any kind
                (including any content involving the exploitation of minors).
              </li>
              <li>
                <span className="text-[var(--q-ink)] font-medium">Malware and cyberattacks:</span>{' '}
                distributing viruses, spyware, ransomware, malicious scripts/links, or attempting to
                compromise other users&rsquo; devices or accounts.
              </li>
              <li>
                <span className="text-[var(--q-ink)] font-medium">Service abuse:</span>{' '}
                spamming, message flooding, automated scraping, brute-forcing group passwords,
                bypassing rate limits or lockouts, or overloading the backend infrastructure.
              </li>
              <li>
                <span className="text-[var(--q-ink)] font-medium">Impersonation and rights violations:</span>{' '}
                deceptively posing as another person or organization, or sharing stolen private data
                and unauthorized copyrighted material.
              </li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              3. Privacy, Encryption &amp; Security Limitations
            </h3>
            <p>
              Encryption protects message and file contents against passive reading on the server,
              but it cannot make you completely invulnerable. Quite cannot prevent screenshots,
              screen recordings, copying by other group members, compromised devices, malware on
              your system, or the exposure of weak and reused passwords. In addition, basic
              operational metadata (such as network requests, IP addresses visible to the hosting
              provider, timing, and encrypted payload sizes) may still be processed to deliver the
              service. Always use a strong, unique password for private groups and only join or
              approve people you trust.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              4. Ephemeral Data &amp; 24-Hour Auto-Deletion
            </h3>
            <p>
              Messages and uploaded files are scheduled for automatic removal 24 hours after they
              are sent. Once expired or deleted by a user or admin, data cannot be recovered. Do not
              rely on Quite as a backup or archive for important records. Conversely, treat the
              24-hour purge as a convenience and privacy measure rather than a guarantee against
              copies already downloaded or saved on another participant&rsquo;s device.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              5. User &amp; Group Admin Responsibilities
            </h3>
            <p>
              Every user is solely responsible for their conduct, the messages and files they send
              or download, the safekeeping of group IDs and passwords, and compliance with all laws
              and regulations in their jurisdiction. Never open untrusted files received in a chat.
              Group creators and admins are responsible for moderating their own groups, reviewing
              join requests carefully, rotating passwords if a link or password leaks, removing
              abusive participants, and permanently deleting groups used improperly.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              6. AI-Assisted Development
            </h3>
            <p>
              This software was designed and developed with the assistance of artificial
              intelligence (AI) tools. While reasonable care has been taken to produce functional
              code, AI-assisted software may contain unforeseen flaws, bugs, or limitations and
              should not be treated as a formally audited, high-assurance security product.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--q-ink)] tracking-wide">
              7. Disclaimer of Warranties &amp; Limitation of Liability
            </h3>
            <p>
              Quite is provided strictly &ldquo;as is&rdquo; and &ldquo;as available,&rdquo; without
              warranties of any kind, whether express or implied. Neither the creator, contributors,
              hosting providers, nor the application itself assumes any responsibility or liability
              for any messages, files, conduct, damages, data loss, security incidents, or legal
              consequences resulting from the use or misuse of this software. Operators reserve the
              right to limit, suspend, or shut down service infrastructure if malicious activity or
              abuse threatens users or stability.
            </p>
          </section>

          <section className="rounded-lg border border-[var(--q-border)] bg-[var(--q-canvas)] px-4 py-3 text-xs leading-relaxed text-[var(--q-ink-secondary)]">
            <span className="text-[var(--q-ink)] font-semibold">Agreement:</span> By selecting
            &ldquo;I have read and understand&rdquo; and continuing to use Quite, you confirm that
            you accept this notice and agree not to use the application for malicious, abusive, or
            unlawful purposes. If you do not agree, please close this notice and do not use the
            application.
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

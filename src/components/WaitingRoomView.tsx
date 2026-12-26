import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Clock, ShieldAlert } from 'lucide-react';
import type { JoinRequestRecord, PendingSession } from '../types';
import { cancelJoinRequest, fetchJoinRequestStatus, subscribeToRoom } from '../lib/chatBackend';
import { unwrapRoomKeyForRequester } from '../lib/crypto';
import { isExpired } from '../lib/ttl';
import { formatRoomId } from '../lib/validation';

interface WaitingRoomViewProps {
  pending: PendingSession;
  onApproved: (
    pending: PendingSession,
    unwrapped?: { key: CryptoKey; fingerprint?: string; roomTitle?: string }
  ) => void;
  onCancel: (roomId: string) => void;
}

type WaitingState = 'pending' | 'rejected' | 'expired';

export function WaitingRoomView({ pending, onApproved, onCancel }: WaitingRoomViewProps) {
  const [status, setStatus] = useState<WaitingState>(() =>
    pending.expiresAt && isExpired(pending.expiresAt) ? 'expired' : 'pending'
  );
  const [canceling, setCanceling] = useState(false);
  const resolvedRef = useRef(false);
  const checkingRef = useRef(false);

  useEffect(() => {
    resolvedRef.current = false;
    checkingRef.current = false;

    if (pending.expiresAt && isExpired(pending.expiresAt)) {
      setStatus('expired');
      return;
    }

    let active = true;

    const handleDecision = async (
      nextStatus: 'pending' | 'approved' | 'rejected',
      requestRecord?: JoinRequestRecord
    ) => {
      if (!active || resolvedRef.current) return;
      if (nextStatus === 'approved') {
        if (pending.isPublicJoin && !pending.key) {
          if (
            !requestRecord?.encryptedRoomKey ||
            !requestRecord?.keyWrapIv ||
            !requestRecord?.approverPubkey ||
            !pending.requesterPrivateKeyJwk
          ) {
            // Re-fetch authenticated request record to retrieve wrapped room key
            const fetched = await fetchJoinRequestStatus(
              pending.server,
              pending.room.id,
              pending.requestId,
              pending.memberToken
            );
            if (!active || resolvedRef.current) return;
            if (fetched.state !== 'ok' || !fetched.request.encryptedRoomKey || !fetched.request.keyWrapIv || !fetched.request.approverPubkey || !pending.requesterPrivateKeyJwk) {
              return;
            }
            requestRecord = fetched.request;
          }
          try {
            const unwrapped = await unwrapRoomKeyForRequester(
              requestRecord.encryptedRoomKey!,
              requestRecord.keyWrapIv!,
              requestRecord.approverPubkey!,
              pending.requesterPrivateKeyJwk!
            );
            if (!active || resolvedRef.current) return;
            resolvedRef.current = true;
            onApproved(pending, unwrapped);
          } catch {
            // Wait for retry if envelope decryption fails unexpectedly
          }
          return;
        }
        resolvedRef.current = true;
        onApproved(pending);
      } else if (nextStatus === 'rejected') {
        resolvedRef.current = true;
        setStatus('rejected');
      }
    };

    const runStatusCheck = async () => {
      if (!active || resolvedRef.current || checkingRef.current) return;
      if (pending.expiresAt && isExpired(pending.expiresAt)) {
        resolvedRef.current = true;
        setStatus('expired');
        return;
      }
      checkingRef.current = true;
      try {
        const result = await fetchJoinRequestStatus(
          pending.server,
          pending.room.id,
          pending.requestId,
          pending.memberToken
        );
        if (!active || resolvedRef.current) return;
        if (result.state === 'ok') {
          await handleDecision(result.request.status, result.request);
        } else if (result.state === 'not_found') {
          resolvedRef.current = true;
          setStatus('expired');
        }
      } finally {
        checkingRef.current = false;
      }
    };

    const unsubscribe = subscribeToRoom(
      pending.server,
      pending.room.id,
      { token: pending.memberToken, requestId: pending.requestId },
      {
        onJoinRequestUpdated: (payload) => {
          if (payload.id === pending.requestId) {
            void handleDecision(payload.status);
          }
        },
        onRoomDestroyed: () => {
          if (!active || resolvedRef.current) return;
          resolvedRef.current = true;
          setStatus('expired');
        },
      }
    );

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void runStatusCheck();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    // Lightweight check on mount in case admin approved/rejected while app was closed
    void runStatusCheck();

    // Periodic reconciliation fallback if SSE/Realtime reconnects
    const checkTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void runStatusCheck();
      }
    }, 4000);

    return () => {
      active = false;
      clearInterval(checkTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubscribe();
    };
  }, [pending, onApproved]);

  const handleCancelSelf = async () => {
    if (canceling) return;
    setCanceling(true);
    resolvedRef.current = true;
    if (status === 'pending') {
      try {
        await cancelJoinRequest(
          pending.server,
          pending.room.id,
          pending.requestId,
          pending.memberToken
        );
      } catch {
        // Exit locally even if request already expired/rejected
      }
    }
    onCancel(pending.room.id);
  };

  const title =
    status === 'pending'
      ? 'Waiting for admin approval'
      : status === 'rejected'
        ? 'Join request rejected'
        : 'Request not found or expired';

  const description =
    status === 'pending'
      ? pending.isPublicJoin
        ? pending.rememberSession !== false
          ? 'This is a public group — your request was sent without a password. Once an admin approves you, the encryption key will be delivered securely to your device.'
          : 'This is a public group (memory-only session). Keep this window open until an admin approves your request and delivers the encryption key.'
        : pending.rememberSession !== false
          ? 'The group password was verified on your device. Even if you close the app, this request stays saved — once the admin approves you, you will enter the chat directly.'
          : 'The group password was verified on your device (memory-only session). Keep this window open until the admin approves your request.'
      : status === 'rejected'
        ? 'The group admin did not approve this join request. Returning to the home screen will clear the session and key from this device.'
        : 'This join request has expired after 24 hours, was canceled, or the group no longer exists. Return to the home screen to try again.';

  return (
    <div className="flex-1 h-full overflow-y-auto bg-[var(--q-canvas)] text-[var(--q-ink)] flex flex-col px-5 sm:px-10 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
      <header className="w-full max-w-[960px] mx-auto">
        <span className="text-lg font-semibold tracking-tight text-[var(--q-ink)] select-none">
          Quite
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center py-8 sm:py-12">
        <div className="w-full max-w-[420px] space-y-8">
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              {status === 'pending' ? (
                <Clock className="w-5 h-5 text-[#d2943a] shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-[#d85c5c] shrink-0" aria-hidden="true" />
              )}
              <p className="text-xs font-medium text-[var(--q-ink-secondary)] font-mono tabular-nums">
                Group {formatRoomId(pending.room.id)}
                {pending.isPublicJoin ? ' · Public' : ''}
              </p>
            </div>
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[var(--q-ink)]">
              {title}
            </h1>
            <p className="text-sm leading-relaxed text-[var(--q-ink-secondary)]">{description}</p>
          </div>

          <dl className="divide-y divide-[var(--q-border)] border-t border-b border-[var(--q-border)] text-sm">
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-[var(--q-ink-muted)]">Nickname</dt>
              <dd className="text-[var(--q-ink)] font-medium">{pending.nick}</dd>
            </div>
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-[var(--q-ink-muted)]">Key fingerprint</dt>
              <dd className="text-[var(--q-ink)] font-mono text-xs tabular-nums">
                {pending.isPublicJoin && !pending.key ? 'Assigned on approval' : pending.fingerprint}
              </dd>
            </div>
            {pending.note && (
              <div className="py-3 space-y-1">
                <dt className="text-[var(--q-ink-muted)]">Your note</dt>
                <dd className="text-[var(--q-ink-secondary)] text-xs leading-relaxed whitespace-pre-wrap break-words">
                  {pending.note}
                </dd>
              </div>
            )}
          </dl>

          <button
            type="button"
            disabled={canceling}
            onClick={() => void handleCancelSelf()}
            className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--q-border)] bg-[var(--q-surface)] hover:border-[var(--q-border-strong)] hover:bg-[var(--q-elevated)] disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium text-[var(--q-ink)] transition-colors whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            {canceling
              ? 'Canceling...'
              : status === 'pending'
                ? 'Cancel and exit'
                : 'Back to home'}
          </button>
        </div>
      </main>
    </div>
  );
}

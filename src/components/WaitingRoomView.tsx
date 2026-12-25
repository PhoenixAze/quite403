import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Clock, ShieldAlert } from 'lucide-react';
import type { PendingSession } from '../types';
import { cancelJoinRequest, fetchJoinRequestStatus, subscribeToRoom } from '../lib/chatBackend';
import { isExpired } from '../lib/ttl';
import { formatRoomId } from '../lib/validation';

interface WaitingRoomViewProps {
  pending: PendingSession;
  onApproved: (pending: PendingSession) => void;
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

    const handleDecision = (nextStatus: 'pending' | 'approved' | 'rejected') => {
      if (!active || resolvedRef.current) return;
      if (nextStatus === 'approved') {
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
          handleDecision(result.request.status);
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
            handleDecision(payload.status);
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
      ? pending.rememberSession !== false
        ? 'The group password was verified on your device. Even if you close the app, this request stays saved — once the admin approves you, you will enter the chat directly.'
        : 'The group password was verified on your device (memory-only session). Keep this window open until the admin approves your request.'
      : status === 'rejected'
        ? 'The group admin did not approve this join request. Returning to the home screen will clear the session and key from this device.'
        : 'This join request has expired after 24 hours, was canceled, or the group no longer exists. Return to the home screen to try again.';

  return (
    <div className="flex-1 h-full overflow-y-auto bg-[#0c0c0e] text-[#ededef] flex flex-col px-6 sm:px-10 py-8">
      <header className="w-full max-w-[960px] mx-auto">
        <span className="text-lg font-semibold tracking-tight text-[#ededef] select-none">
          Quite
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center py-12">
        <div className="w-full max-w-[420px] space-y-8">
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              {status === 'pending' ? (
                <Clock className="w-5 h-5 text-[#d2943a] shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-[#d85c5c] shrink-0" aria-hidden="true" />
              )}
              <p className="text-xs font-medium text-[#9a9aa4] font-mono tabular-nums">
                Group {formatRoomId(pending.room.id)}
              </p>
            </div>
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[#ededef]">
              {title}
            </h1>
            <p className="text-sm leading-relaxed text-[#9a9aa4]">{description}</p>
          </div>

          <dl className="divide-y divide-[#232329] border-t border-b border-[#232329] text-sm">
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-[#6c6c76]">Nickname</dt>
              <dd className="text-[#ededef] font-medium">{pending.nick}</dd>
            </div>
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-[#6c6c76]">Key fingerprint</dt>
              <dd className="text-[#ededef] font-mono text-xs tabular-nums">{pending.fingerprint}</dd>
            </div>
          </dl>

          <button
            type="button"
            disabled={canceling}
            onClick={() => void handleCancelSelf()}
            className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-md border border-[#2a2a32] bg-[#141418] hover:border-[#3c3c47] hover:bg-[#1a1a20] disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium text-[#ededef] transition-colors whitespace-nowrap"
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

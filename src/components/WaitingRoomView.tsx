import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Clock, ShieldAlert } from 'lucide-react';
import type { PendingSession } from '../types';
import { fetchJoinRequestStatus, subscribeToRoom } from '../lib/chatBackend';
import { isExpired } from '../lib/ttl';
import { formatRoomId } from '../lib/validation';

interface WaitingRoomViewProps {
  pending: PendingSession;
  onApproved: (pending: PendingSession) => void;
  onCancel: () => void;
}

type WaitingState = 'pending' | 'rejected' | 'expired';

export function WaitingRoomView({ pending, onApproved, onCancel }: WaitingRoomViewProps) {
  const [status, setStatus] = useState<WaitingState>(() =>
    pending.expiresAt && isExpired(pending.expiresAt) ? 'expired' : 'pending'
  );
  const resolvedRef = useRef(false);

  useEffect(() => {
    resolvedRef.current = false;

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
      if (!active || resolvedRef.current) return;
      if (pending.expiresAt && isExpired(pending.expiresAt)) {
        resolvedRef.current = true;
        setStatus('expired');
        return;
      }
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

    // Lightweight check on mount in case admin approved/rejected while app was closed
    void runStatusCheck();

    // Periodic reconciliation fallback if SSE/Realtime reconnects
    const checkTimer = setInterval(() => {
      void runStatusCheck();
    }, 4000);

    return () => {
      active = false;
      clearInterval(checkTimer);
      unsubscribe();
    };
  }, [pending, onApproved]);

  const title =
    status === 'pending'
      ? 'Admin təsdiqi gözlənilir'
      : status === 'rejected'
        ? 'Giriş sorğusu rədd edildi'
        : 'Sorğu tapılmadı və ya vaxtı bitib';

  const description =
    status === 'pending'
      ? 'Qrup şifrəsi cihazınızda uğurla təsdiqləndi. Proqramı bağlasanız belə bu sorğu yadda qalır — admin icazə verdikdən sonra birbaşa söhbətə daxil olacaqsınız.'
      : status === 'rejected'
        ? 'Qrup admini bu giriş sorğusuna icazə vermədi. Baş səhifəyə qayıtdıqda sessiya və açar cihazdan silinəcək.'
        : 'Bu giriş sorğusunun 24 saatlıq vaxtı bitib, ləğv edilib və ya qrup artıq mövcud deyil. Yenidən qoşulmaq üçün baş səhifəyə qayıdın.';

  return (
    <div className="min-h-screen bg-[#0f1115] text-[#eceff4] flex flex-col items-center justify-center px-6 py-12">
      <div className="w-full max-w-md rounded-xl border border-[#262b35] bg-[#15181e] p-8 space-y-6">
        <div className="flex items-center gap-3">
          {status === 'pending' ? (
            <Clock className="w-6 h-6 text-[#d98a2b] shrink-0" aria-hidden="true" />
          ) : (
            <ShieldAlert className="w-6 h-6 text-[#d95a5a] shrink-0" aria-hidden="true" />
          )}
          <div className="space-y-0.5">
            <h1 className="text-xl font-semibold text-[#eceff4]">{title}</h1>
            <p className="text-xs text-[#a1a9b8] font-mono tabular-nums">
              Qrup {formatRoomId(pending.room.id)}
            </p>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-[#a1a9b8]">{description}</p>

        <dl className="border-t border-b border-[#262b35] py-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-4">
            <dt className="text-[#a1a9b8]">Seçilən nick</dt>
            <dd className="text-[#eceff4] font-medium">{pending.nick}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-[#a1a9b8]">E2E açar izi</dt>
            <dd className="text-[#eceff4] font-mono tabular-nums">{pending.fingerprint}</dd>
          </div>
        </dl>

        <button
          type="button"
          onClick={onCancel}
          className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-[#1c2028] border border-[#262b35] hover:border-[#343b48] text-sm font-medium text-[#eceff4] transition-colors"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          {status === 'pending' ? 'Ləğv et və çıx' : 'Baş səhifəyə qayıt'}
        </button>
      </div>
    </div>
  );
}

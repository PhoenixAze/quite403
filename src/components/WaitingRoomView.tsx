import { useEffect, useState } from 'react';
import { ArrowLeft, Clock, ShieldAlert } from 'lucide-react';
import type { PendingSession } from '../types';
import { fetchJoinRequestStatus, subscribeToRoom } from '../lib/chatBackend';
import { formatRoomId } from '../lib/validation';

interface WaitingRoomViewProps {
  pending: PendingSession;
  onApproved: (pending: PendingSession) => void;
  onCancel: () => void;
}

export function WaitingRoomView({ pending, onApproved, onCancel }: WaitingRoomViewProps) {
  const [status, setStatus] = useState<'pending' | 'rejected'>('pending');

  useEffect(() => {
    let active = true;

    const handleDecision = (nextStatus: 'pending' | 'approved' | 'rejected') => {
      if (!active) return;
      if (nextStatus === 'approved') {
        onApproved(pending);
      } else if (nextStatus === 'rejected') {
        setStatus('rejected');
      }
    };

    const unsubscribe = subscribeToRoom(
      pending.server,
      pending.room.id,
      { token: pending.memberToken, requestId: pending.requestId },
      {
        onJoinRequestUpdated: (payload) => {
          if (payload.id === pending.requestId || payload.sessionId === pending.sessionId) {
            handleDecision(payload.status);
          }
        },
        onRoomDestroyed: () => {
          if (active) setStatus('rejected');
        },
      }
    );

    // Lightweight check on mount in case admin approved before SSE connected
    void fetchJoinRequestStatus(
      pending.server,
      pending.room.id,
      pending.requestId,
      pending.memberToken
    ).then((req) => {
      if (req) handleDecision(req.status);
    });

    // Periodic reconciliation fallback if SSE reconnects across proxies
    const checkTimer = setInterval(() => {
      void fetchJoinRequestStatus(
        pending.server,
        pending.room.id,
        pending.requestId,
        pending.memberToken
      ).then((req) => {
        if (req) handleDecision(req.status);
      });
    }, 4000);

    return () => {
      active = false;
      clearInterval(checkTimer);
      unsubscribe();
    };
  }, [pending, onApproved]);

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
            <h1 className="text-xl font-semibold text-[#eceff4]">
              {status === 'pending' ? 'Admin təsdiqi gözlənilir' : 'Giriş sorğusu rədd edildi'}
            </h1>
            <p className="text-xs text-[#a1a9b8] font-mono tabular-nums">
              Qrup {formatRoomId(pending.room.id)}
            </p>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-[#a1a9b8]">
          {status === 'pending'
            ? 'Qrup şifrəsi cihazınızda uğurla təsdiqləndi. Təhlükəsizlik üçün qrup admini sizin girişinizə icazə verənə qədər bu pəncərədə gözləyin.'
            : 'Qrup admini bu giriş sorğusuna icazə vermədi və ya qrup silindi. Şifrə açarı yaddaşdan təmizlənə bilər.'}
        </p>

        <dl className="border-t border-b border-[#262b35] py-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-4">
            <dt className="text-[#a1a9b8]">Seçilən nick</dt>
            <dd className="text-[#eceff4] font-medium">{pending.nick}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-[#a1a9b8]">E2E açar izi</dt>
            <dd className="text-[#eceff4] font-mono tabular-nums">{pending.fingerprint}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-[#a1a9b8]">Server</dt>
            <dd className="text-[#eceff4] font-mono truncate max-w-[220px]">{pending.server.url}</dd>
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

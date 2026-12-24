import { useCallback, useEffect, useState } from 'react';
import type { ActiveSession, PendingSession, PublicRoomRecord, ServerConfig } from './types';
import { EntryView } from './components/EntryView';
import { WaitingRoomView } from './components/WaitingRoomView';
import { ChatRoomView } from './components/ChatRoomView';
import { resolveAppServerConfig } from './lib/appConfig';
import {
  clearSavedSession,
  restoreSavedSession,
  saveActiveSession,
  savePendingSession,
} from './lib/sessionStorage';

type AppScreen =
  | { kind: 'restoring' }
  | { kind: 'entry' }
  | { kind: 'waiting'; pending: PendingSession }
  | { kind: 'chat'; session: ActiveSession };

export default function App() {
  const [screen, setScreen] = useState<AppScreen>({ kind: 'restoring' });
  const [exitBanner, setExitBanner] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const resolved = resolveAppServerConfig();
    void restoreSavedSession(resolved.config).then((restored) => {
      if (!active) return;
      if (restored?.kind === 'chat') {
        setScreen({ kind: 'chat', session: restored.session });
      } else if (restored?.kind === 'waiting') {
        setScreen({ kind: 'waiting', pending: restored.pending });
      } else {
        setScreen({ kind: 'entry' });
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleJoinedPending = useCallback((pending: PendingSession) => {
    setExitBanner(null);
    if (pending.rememberSession !== false) {
      void savePendingSession(pending);
    } else {
      clearSavedSession();
    }
    setScreen({ kind: 'waiting', pending });
  }, []);

  const handleRoomCreated = useCallback(
    (data: {
      server: ServerConfig;
      room: PublicRoomRecord;
      roomTitle: string;
      nick: string;
      sessionId: string;
      memberToken: string;
      adminToken: string;
      fingerprint: string;
      rememberSession: boolean;
      key: CryptoKey;
    }) => {
      setExitBanner(null);
      const session: ActiveSession = {
        server: data.server,
        roomId: data.room.id,
        roomTitle: data.roomTitle,
        role: 'admin',
        nick: data.nick,
        sessionId: data.sessionId,
        memberToken: data.memberToken,
        adminToken: data.adminToken,
        fingerprint: data.fingerprint,
        key: data.key,
        salt: data.room.salt,
        createdAt: data.room.createdAt,
      };
      if (data.rememberSession) {
        void saveActiveSession(session);
      } else {
        clearSavedSession();
      }
      setScreen({ kind: 'chat', session });
    },
    []
  );

  const handleApproved = useCallback((pending: PendingSession) => {
    setExitBanner(null);
    const session: ActiveSession = {
      server: pending.server,
      roomId: pending.room.id,
      roomTitle: pending.roomTitle,
      role: 'member',
      nick: pending.nick,
      sessionId: pending.sessionId,
      memberToken: pending.memberToken,
      fingerprint: pending.fingerprint,
      key: pending.key,
      salt: pending.room.salt,
      createdAt: pending.room.createdAt,
    };
    if (pending.rememberSession !== false) {
      void saveActiveSession(session);
    } else {
      clearSavedSession();
    }
    setScreen({ kind: 'chat', session });
  }, []);

  const handleExit = useCallback((reason?: string) => {
    clearSavedSession();
    setScreen({ kind: 'entry' });
    setExitBanner(reason ?? null);
  }, []);

  return (
    <div className="min-h-screen bg-[#0c0c0e] text-[#ededef]">
      {exitBanner && screen.kind === 'entry' && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-40 max-w-sm rounded-md border border-[#2a2a32] bg-[#17171b] px-4 py-3 text-xs text-[#ededef] flex items-center justify-between gap-4"
        >
          <span>{exitBanner}</span>
          <button
            type="button"
            onClick={() => setExitBanner(null)}
            className="text-[#ededef] underline underline-offset-4 hover:text-white whitespace-nowrap shrink-0"
          >
            Close
          </button>
        </div>
      )}

      {screen.kind === 'restoring' && (
        <div className="min-h-screen flex items-center justify-center bg-[#0c0c0e] text-sm text-[#9a9aa4]">
          Restoring session...
        </div>
      )}

      {screen.kind === 'entry' && (
        <EntryView
          onJoinedPending={handleJoinedPending}
          onRoomCreated={handleRoomCreated}
        />
      )}

      {screen.kind === 'waiting' && (
        <WaitingRoomView
          pending={screen.pending}
          onApproved={handleApproved}
          onCancel={() => handleExit()}
        />
      )}

      {screen.kind === 'chat' && (
        <ChatRoomView
          session={screen.session}
          onExit={handleExit}
        />
      )}
    </div>
  );
}

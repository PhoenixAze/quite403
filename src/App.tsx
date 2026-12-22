import { useCallback, useState } from 'react';
import type { ActiveSession, PendingSession, PublicRoomRecord, ServerConfig } from './types';
import { EntryView } from './components/EntryView';
import { WaitingRoomView } from './components/WaitingRoomView';
import { ChatRoomView } from './components/ChatRoomView';
import { SetupReadmeDrawer } from './components/SetupReadmeDrawer';

type AppScreen =
  | { kind: 'entry' }
  | { kind: 'waiting'; pending: PendingSession }
  | { kind: 'chat'; session: ActiveSession };

export default function App() {
  const [screen, setScreen] = useState<AppScreen>({ kind: 'entry' });
  const [docsOpen, setDocsOpen] = useState(false);
  const [exitBanner, setExitBanner] = useState<string | null>(null);

  const handleJoinedPending = useCallback((pending: PendingSession) => {
    setExitBanner(null);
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
      key: CryptoKey;
    }) => {
      setExitBanner(null);
      setScreen({
        kind: 'chat',
        session: {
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
        },
      });
    },
    []
  );

  const handleApproved = useCallback((pending: PendingSession) => {
    setExitBanner(null);
    setScreen({
      kind: 'chat',
      session: {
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
      },
    });
  }, []);

  const handleExit = useCallback((reason?: string) => {
    setScreen({ kind: 'entry' });
    setExitBanner(reason ?? null);
  }, []);

  return (
    <div className="min-h-screen bg-[#0f1115] text-[#eceff4]">
      {exitBanner && screen.kind === 'entry' && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-40 max-w-sm rounded-lg border border-[#262b35] bg-[#1c2028] px-4 py-3 text-xs text-[#eceff4] flex items-center justify-between gap-4 shadow-lg"
        >
          <span>{exitBanner}</span>
          <button
            type="button"
            onClick={() => setExitBanner(null)}
            className="text-[#2f9e8f] hover:text-[#38b2a2] whitespace-nowrap"
          >
            Bağla
          </button>
        </div>
      )}

      {screen.kind === 'entry' && (
        <EntryView
          onJoinedPending={handleJoinedPending}
          onRoomCreated={handleRoomCreated}
          onOpenDocs={() => setDocsOpen(true)}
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
          onOpenDocs={() => setDocsOpen(true)}
        />
      )}

      <SetupReadmeDrawer open={docsOpen} onClose={() => setDocsOpen(false)} />
    </div>
  );
}

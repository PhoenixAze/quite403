import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ActiveSession, PendingSession, PublicRoomRecord, ServerConfig } from './types';
import { EntryView } from './components/EntryView';
import { WaitingRoomView } from './components/WaitingRoomView';
import { ChatRoomView } from './components/ChatRoomView';
import { RoomRail, type RoomRailItem } from './components/RoomRail';
import { AppearanceModal } from './components/AppearanceModal';
import {
  applyAppearanceToDocument,
  loadAppearance,
  saveAppearance,
  type AppearancePreferences,
} from './lib/appearance';
import { resolveAppServerConfig } from './lib/appConfig';
import {
  clearSavedSession,
  restoreAllSavedSessions,
  saveActiveSession,
  savePendingSession,
  type RestoredSession,
} from './lib/sessionStorage';

interface RoomMeta {
  title?: string;
  unreadCount: number;
  pendingAdminCount: number;
}

function getRoomId(entry: RestoredSession): string {
  return entry.kind === 'chat' ? entry.session.roomId : entry.pending.room.id;
}

function getRoomTitle(entry: RestoredSession): string {
  return entry.kind === 'chat' ? entry.session.roomTitle : entry.pending.roomTitle;
}

export default function App() {
  const [restoring, setRestoring] = useState(true);
  const [rooms, setRooms] = useState<RestoredSession[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [showingEntry, setShowingEntry] = useState(false);
  const [readmeAcknowledged, setReadmeAcknowledged] = useState(false);
  const [roomMeta, setRoomMeta] = useState<Record<string, RoomMeta>>({});
  const [exitBanner, setExitBanner] = useState<string | null>(null);
  const [appearance, setAppearance] = useState<AppearancePreferences>(() => loadAppearance());
  const [appearanceOpen, setAppearanceOpen] = useState(false);

  const roomsRef = useRef<RestoredSession[]>(rooms);
  useEffect(() => {
    roomsRef.current = rooms;
  }, [rooms]);

  useEffect(() => {
    applyAppearanceToDocument(appearance);
    saveAppearance(appearance);
  }, [appearance]);

  // Keep shell pinned to the real visible viewport on Android WebView (soft keyboard resize/pan fixes).
  useEffect(() => {
    const root = document.documentElement;
    const vv = window.visualViewport;

    const syncViewport = () => {
      if (vv && vv.scale > 1.01) return;
      const height = vv ? Math.round(vv.height) : window.innerHeight;
      if (height > 0) {
        root.style.setProperty('--q-app-height', `${height}px`);
      }
      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0);
      }
    };

    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', syncViewport);
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);

    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', syncViewport);
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
      root.style.removeProperty('--q-app-height');
    };
  }, []);

  useEffect(() => {
    let active = true;
    const resolved = resolveAppServerConfig();
    void restoreAllSavedSessions(resolved.config).then((restored) => {
      if (!active) return;
      if (restored.length > 0) {
        setRooms(restored);
        setActiveRoomId(getRoomId(restored[0]));
        setShowingEntry(false);
        setReadmeAcknowledged(true);
      } else {
        setShowingEntry(true);
      }
      setRestoring(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleJoinedPending = useCallback((pending: PendingSession) => {
    setExitBanner(null);
    setReadmeAcknowledged(true);
    if (pending.rememberSession !== false) {
      void savePendingSession(pending);
    } else {
      clearSavedSession(pending.room.id);
    }
    setRooms((prev) => {
      const next = prev.filter((item) => getRoomId(item) !== pending.room.id);
      next.push({ kind: 'waiting', pending });
      return next;
    });
    setActiveRoomId(pending.room.id);
    setShowingEntry(false);
  }, []);

  const handleJoinedDirect = useCallback(
    (data: {
      server: ServerConfig;
      room: PublicRoomRecord;
      roomTitle: string;
      nick: string;
      sessionId: string;
      memberToken: string;
      fingerprint: string;
      rememberSession: boolean;
      key: CryptoKey;
    }) => {
      setExitBanner(null);
      setReadmeAcknowledged(true);
      const session: ActiveSession = {
        server: data.server,
        roomId: data.room.id,
        roomTitle: data.roomTitle,
        role: 'member',
        isOwner: false,
        nick: data.nick,
        sessionId: data.sessionId,
        memberToken: data.memberToken,
        fingerprint: data.fingerprint,
        key: data.key,
        salt: data.room.salt,
        passwordVersion: data.room.settings?.passwordVersion ?? 1,
        createdAt: data.room.createdAt,
        rememberSession: data.rememberSession,
      };
      if (data.rememberSession) {
        void saveActiveSession(session);
      } else {
        clearSavedSession(session.roomId);
      }
      setRooms((prev) => {
        const next = prev.filter((item) => getRoomId(item) !== session.roomId);
        next.push({ kind: 'chat', session });
        return next;
      });
      setActiveRoomId(session.roomId);
      setShowingEntry(false);
    },
    []
  );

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
      setReadmeAcknowledged(true);
      const session: ActiveSession = {
        server: data.server,
        roomId: data.room.id,
        roomTitle: data.roomTitle,
        role: 'admin',
        isOwner: true,
        nick: data.nick,
        sessionId: data.sessionId,
        memberToken: data.memberToken,
        adminToken: data.adminToken,
        fingerprint: data.fingerprint,
        key: data.key,
        salt: data.room.salt,
        passwordVersion: data.room.settings?.passwordVersion ?? 1,
        createdAt: data.room.createdAt,
        rememberSession: data.rememberSession,
      };
      if (data.rememberSession) {
        void saveActiveSession(session);
      } else {
        clearSavedSession(session.roomId);
      }
      setRooms((prev) => {
        const next = prev.filter((item) => getRoomId(item) !== session.roomId);
        next.push({ kind: 'chat', session });
        return next;
      });
      setActiveRoomId(session.roomId);
      setShowingEntry(false);
    },
    []
  );

  const handleApproved = useCallback(
    (
      pending: PendingSession,
      unwrapped?: { key: CryptoKey; fingerprint?: string; roomTitle?: string }
    ) => {
      const resolvedKey = unwrapped?.key ?? pending.key;
      if (!resolvedKey) return;
      setExitBanner(null);
      const session: ActiveSession = {
        server: pending.server,
        roomId: pending.room.id,
        roomTitle: unwrapped?.roomTitle || pending.roomTitle,
        role: 'member',
        isOwner: false,
        nick: pending.nick,
        sessionId: pending.sessionId,
        memberToken: pending.memberToken,
        fingerprint: unwrapped?.fingerprint || pending.fingerprint,
        key: resolvedKey,
        salt: pending.room.salt,
        passwordVersion: pending.room.settings?.passwordVersion ?? 1,
        createdAt: pending.room.createdAt,
        rememberSession: pending.rememberSession,
      };
      if (pending.rememberSession !== false) {
        void saveActiveSession(session);
      } else {
        clearSavedSession(session.roomId);
      }
      setRooms((prev) =>
        prev.map((item) =>
          getRoomId(item) === pending.room.id ? { kind: 'chat', session } : item
        )
      );
    },
    []
  );

  const handleSessionUpdated = useCallback((updated: ActiveSession) => {
    if (updated.rememberSession !== false) {
      void saveActiveSession(updated);
    }
    setRooms((prev) =>
      prev.map((item) =>
        item.kind === 'chat' && item.session.roomId === updated.roomId
          ? { kind: 'chat', session: updated }
          : item
      )
    );
  }, []);

  const handleRoomMetaUpdate = useCallback(
    (roomId: string, meta: { title?: string; pendingAdminCount?: number; unreadDelta?: number }) => {
      setRoomMeta((prev) => {
        const current = prev[roomId] ?? { unreadCount: 0, pendingAdminCount: 0 };
        const nextTitle = meta.title !== undefined ? meta.title : current.title;
        const nextPending =
          meta.pendingAdminCount !== undefined ? meta.pendingAdminCount : current.pendingAdminCount;
        const nextUnread = current.unreadCount + (meta.unreadDelta ?? 0);
        if (
          prev[roomId] !== undefined &&
          nextTitle === current.title &&
          nextPending === current.pendingAdminCount &&
          nextUnread === current.unreadCount
        ) {
          return prev;
        }
        if (
          prev[roomId] === undefined &&
          nextTitle === undefined &&
          nextPending === 0 &&
          nextUnread === 0
        ) {
          return prev;
        }
        return {
          ...prev,
          [roomId]: {
            title: nextTitle,
            pendingAdminCount: nextPending,
            unreadCount: nextUnread,
          },
        };
      });
    },
    []
  );

  const handleExitRoom = useCallback((roomId: string, reason?: string) => {
    clearSavedSession(roomId);
    const remaining = roomsRef.current.filter((item) => getRoomId(item) !== roomId);
    roomsRef.current = remaining;
    setRooms(remaining);
    setRoomMeta((prev) => {
      if (!(roomId in prev)) return prev;
      const next = { ...prev };
      delete next[roomId];
      return next;
    });
    setActiveRoomId((currActive) => {
      if (currActive !== roomId) return currActive;
      return remaining.length > 0 ? getRoomId(remaining[0]) : null;
    });
    if (remaining.length === 0) {
      setShowingEntry(true);
    }
    if (reason) {
      setExitBanner(reason);
    }
  }, []);

  const handleSelectRoom = useCallback((roomId: string) => {
    setActiveRoomId(roomId);
    setShowingEntry(false);
    setRoomMeta((prev) => {
      const current = prev[roomId];
      if (!current || current.unreadCount === 0) return prev;
      return {
        ...prev,
        [roomId]: { ...current, unreadCount: 0 },
      };
    });
  }, []);

  const railItems: RoomRailItem[] = useMemo(
    () =>
      rooms.map((entry) => {
        const id = getRoomId(entry);
        const meta = roomMeta[id];
        return {
          roomId: id,
          title: meta?.title ?? getRoomTitle(entry),
          kind: entry.kind,
          unreadCount: meta?.unreadCount ?? 0,
          pendingAdminCount: meta?.pendingAdminCount ?? 0,
          isAdmin: entry.kind === 'chat' && entry.session.role === 'admin',
        };
      }),
    [rooms, roomMeta]
  );

  const existingRoomIds = useMemo(() => rooms.map(getRoomId), [rooms]);

  if (restoring) {
    return (
      <div className="h-[var(--q-app-height,100dvh)] w-full flex items-center justify-center bg-[var(--q-canvas)] text-sm text-[var(--q-ink-secondary)]">
        Restoring sessions...
      </div>
    );
  }

  return (
    <div className="q-chat-shell h-[var(--q-app-height,100dvh)] w-full overflow-hidden text-[var(--q-ink)] flex flex-col lg:flex-row">
      {/* Multi-group rail visible whenever the user has at least 1 open group */}
      {rooms.length > 0 && (
        <RoomRail
          rooms={railItems}
          activeRoomId={activeRoomId}
          showingEntry={showingEntry}
          onSelectRoom={handleSelectRoom}
          onAddRoom={() => setShowingEntry(true)}
          onOpenAppearance={() => setAppearanceOpen(true)}
        />
      )}

      {/* Workspace area */}
      <div className="flex-1 flex min-w-0 min-h-0 h-full overflow-hidden relative">
        {exitBanner && showingEntry && (
          <div
            role="status"
            className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] inset-x-4 sm:inset-x-auto sm:bottom-5 sm:right-5 z-50 sm:max-w-sm rounded-lg border border-[#2a2a32] bg-[#17171b] px-4 py-3 text-xs text-[#ededef] flex items-center justify-between gap-4 shadow-xl"
          >
            <span className="min-w-0 break-words">{exitBanner}</span>
            <button
              type="button"
              onClick={() => setExitBanner(null)}
              className="text-[#ededef] underline underline-offset-4 hover:text-white whitespace-nowrap shrink-0"
            >
              Close
            </button>
          </div>
        )}

        {/* Keep all joined/pending rooms mounted so live events and unread counts stay active */}
        {rooms.map((entry) => {
          const id = getRoomId(entry);
          const isVisible = !showingEntry && activeRoomId === id;

          return (
            <div
              key={id}
              className={isVisible ? 'flex-1 flex min-w-0 min-h-0 h-full w-full' : 'hidden'}
            >
              {entry.kind === 'waiting' ? (
                <WaitingRoomView
                  pending={entry.pending}
                  onApproved={handleApproved}
                  onCancel={handleExitRoom}
                />
              ) : (
                <ChatRoomView
                  session={entry.session}
                  isActiveTab={isVisible}
                  appearance={appearance}
                  onSessionUpdated={handleSessionUpdated}
                  onRoomMetaUpdate={handleRoomMetaUpdate}
                  onExit={handleExitRoom}
                />
              )}
            </div>
          );
        })}

        {/* Entry screen for first room OR adding another concurrent group */}
        {(showingEntry || rooms.length === 0) && (
          <div className="flex-1 h-full w-full overflow-y-auto">
            <EntryView
              initialReadmeAcknowledged={readmeAcknowledged}
              hasOpenRooms={rooms.length > 0}
              existingRoomIds={existingRoomIds}
              onReadmeAcknowledged={() => setReadmeAcknowledged(true)}
              onOpenAppearance={() => setAppearanceOpen(true)}
              onCancel={rooms.length > 0 ? () => setShowingEntry(false) : undefined}
              onOpenExistingRoom={(roomId) => handleSelectRoom(roomId)}
              onJoinedPending={handleJoinedPending}
              onJoinedDirect={handleJoinedDirect}
              onRoomCreated={handleRoomCreated}
            />
          </div>
        )}
      </div>

      <AppearanceModal
        open={appearanceOpen}
        preferences={appearance}
        onChange={setAppearance}
        onClose={() => setAppearanceOpen(false)}
      />
    </div>
  );
}

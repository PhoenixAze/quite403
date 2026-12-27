import { Clock, Plus, Settings } from 'lucide-react';
import { getNickInitials, formatRoomId } from '../lib/validation';

export interface RoomRailItem {
  roomId: string;
  title: string;
  kind: 'chat' | 'waiting';
  unreadCount?: number;
  pendingAdminCount?: number;
  isAdmin?: boolean;
}

interface RoomRailProps {
  rooms: RoomRailItem[];
  activeRoomId: string | null;
  showingEntry: boolean;
  onSelectRoom: (roomId: string) => void;
  onAddRoom: () => void;
  onOpenAppearance?: () => void;
}

export function RoomRail({
  rooms,
  activeRoomId,
  showingEntry,
  onSelectRoom,
  onAddRoom,
  onOpenAppearance,
}: RoomRailProps) {
  return (
    <nav
      aria-label="Open groups"
      className="q-glass-rail flex flex-row lg:flex-col items-center gap-2 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 lg:px-0 lg:py-3.5 border-b lg:border-b-0 lg:border-r shrink-0 overflow-hidden lg:overflow-x-visible lg:overflow-y-auto lg:w-[68px]"
    >
      {/* Open room icons */}
      <div className="flex flex-row lg:flex-col items-center gap-2 flex-1 lg:flex-none min-w-0 overflow-x-auto overflow-y-hidden py-1.5 -my-1.5 px-0.5 lg:p-0 lg:m-0 no-scrollbar lg:overflow-visible">
        {rooms.map((room) => {
          const isActive = !showingEntry && activeRoomId === room.roomId;
          const badgeCount =
            room.kind === 'chat'
              ? (room.unreadCount ?? 0) + (room.pendingAdminCount ?? 0)
              : 0;

          return (
            <div key={room.roomId} className="relative flex items-center justify-center shrink-0">
              {isActive && (
                <span
                  aria-hidden="true"
                  className="hidden lg:block absolute -left-[13px] w-1 h-5 rounded-r-full bg-[var(--q-accent)]"
                />
              )}
              <button
                type="button"
                onClick={() => onSelectRoom(room.roomId)}
                title={`${room.title} (${formatRoomId(room.roomId)})${room.kind === 'waiting' ? ' — Pending approval' : ''}`}
                aria-label={`${room.title}${room.kind === 'waiting' ? ' (pending approval)' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                className={`relative w-10 h-10 rounded-xl inline-flex items-center justify-center text-xs font-semibold tracking-tight transition-colors select-none ${
                  isActive
                    ? 'bg-[var(--q-accent)] text-[var(--q-accent-text)] shadow-sm'
                    : 'q-glass-control border text-[var(--q-ink-secondary)] hover:border-[var(--q-border-strong)] hover:text-[var(--q-ink)]'
                }`}
              >
                {room.kind === 'waiting' ? (
                  <Clock
                    className={`w-4 h-4 ${isActive ? 'text-[var(--q-accent-text)]' : 'text-[#d2943a]'}`}
                    aria-hidden="true"
                  />
                ) : (
                  <span>{getNickInitials(room.title)}</span>
                )}
              </button>
              {badgeCount > 0 && !isActive && (
                <span
                  className="pointer-events-none absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#d2943a] text-[#0c0c0e] text-[10px] font-bold font-mono tabular-nums flex items-center justify-center"
                  aria-label={`${badgeCount} notifications`}
                >
                  {badgeCount > 9 ? '9+' : badgeCount}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* Add / join another group */}
      <button
        type="button"
        onClick={onAddRoom}
        title="Join or create another group"
        aria-label="Join or create another group"
        className={`w-10 h-10 rounded-xl inline-flex items-center justify-center border border-dashed transition-colors shrink-0 lg:mt-1 ${
          showingEntry
            ? 'bg-[var(--q-accent)] text-[var(--q-accent-text)] border-[var(--q-accent)]'
            : 'border-[var(--q-border-strong)] text-[var(--q-ink-secondary)] hover:border-[var(--q-ink-muted)] hover:text-[var(--q-ink)] hover:bg-[var(--q-elevated)]'
        }`}
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
      </button>

      {/* Single unified app settings button */}
      {onOpenAppearance && (
        <button
          type="button"
          onClick={onOpenAppearance}
          title="Settings"
          aria-label="Open settings"
          className="lg:mt-auto w-10 h-10 rounded-xl inline-flex items-center justify-center q-glass-control border text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors shrink-0"
        >
          <Settings className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
    </nav>
  );
}

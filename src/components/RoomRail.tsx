import { Clock, Plus } from 'lucide-react';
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
}

export function RoomRail({
  rooms,
  activeRoomId,
  showingEntry,
  onSelectRoom,
  onAddRoom,
}: RoomRailProps) {
  return (
    <nav
      aria-label="Open groups"
      className="flex flex-row lg:flex-col items-center gap-2 px-3 py-2 lg:px-0 lg:py-3.5 bg-[#09090b] border-b lg:border-b-0 lg:border-r border-[#232329] shrink-0 overflow-x-auto lg:overflow-x-visible lg:overflow-y-auto lg:w-[68px]"
    >
      {/* Brand mark on desktop */}
      <button
        type="button"
        onClick={() => {
          if (rooms.length > 0) {
            onSelectRoom(rooms[0].roomId);
          } else {
            onAddRoom();
          }
        }}
        title="Quite"
        className="hidden lg:flex w-10 h-10 items-center justify-center rounded-lg text-sm font-bold tracking-tight text-[#ededef] hover:bg-[#17171b] transition-colors shrink-0 mb-1"
      >
        Q
      </button>

      <div className="hidden lg:block w-7 h-px bg-[#232329] shrink-0 mb-1" aria-hidden="true" />

      {/* Open room icons */}
      <div className="flex flex-row lg:flex-col items-center gap-2 flex-1 lg:flex-none min-w-0">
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
                  className="hidden lg:block absolute -left-[13px] w-1 h-5 rounded-r-full bg-[#ededef]"
                />
              )}
              <button
                type="button"
                onClick={() => onSelectRoom(room.roomId)}
                title={`${room.title} (${formatRoomId(room.roomId)})${room.kind === 'waiting' ? ' — Pending approval' : ''}`}
                aria-label={`${room.title}${room.kind === 'waiting' ? ' (pending approval)' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                className={`relative w-10 h-10 rounded-lg inline-flex items-center justify-center text-xs font-semibold tracking-tight transition-colors select-none ${
                  isActive
                    ? 'bg-[#ededef] text-[#0c0c0e]'
                    : 'bg-[#17171b] text-[#c9c9d1] border border-[#26262e] hover:border-[#40404c] hover:text-[#ededef]'
                }`}
              >
                {room.kind === 'waiting' ? (
                  <Clock
                    className={`w-4 h-4 ${isActive ? 'text-[#0c0c0e]' : 'text-[#d2943a]'}`}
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
        className={`w-10 h-10 rounded-lg inline-flex items-center justify-center border border-dashed transition-colors shrink-0 lg:mt-1 ${
          showingEntry
            ? 'bg-[#ededef] text-[#0c0c0e] border-[#ededef]'
            : 'border-[#32323c] text-[#9a9aa4] hover:border-[#6c6c76] hover:text-[#ededef] hover:bg-[#17171b]'
        }`}
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
      </button>
    </nav>
  );
}

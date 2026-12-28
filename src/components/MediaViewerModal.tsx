import { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Film,
  Music,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { isAndroidPlatform, type MediaKind } from '../lib/media';
import { canShareFiles, hasNativeAndroidBridge } from '../lib/download';
import { formatBytes } from '../lib/validation';

export interface MediaViewerItem {
  id: string;
  url: string;
  name: string;
  kind: MediaKind;
  mimeType?: string;
  size?: number;
  senderNick: string;
  timeLabel: string;
}

interface MediaViewerModalProps {
  items: MediaViewerItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onDownload: (id: string) => void;
  onOpenExternal?: (id: string) => void;
  onClose: () => void;
}

export function MediaViewerModal({
  items,
  activeId,
  onSelect,
  onDownload,
  onOpenExternal,
  onClose,
}: MediaViewerModalProps) {
  const [zoom, setZoom] = useState(1);
  const [failedMediaUrl, setFailedMediaUrl] = useState<string | null>(null);

  const activeIndex = activeId ? items.findIndex((item) => item.id === activeId) : -1;
  const current = activeIndex >= 0 ? items[activeIndex] : null;
  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex >= 0 && activeIndex < items.length - 1;
  const isAndroid = isAndroidPlatform();
  const canOpenExternally = Boolean(onOpenExternal && (hasNativeAndroidBridge() || canShareFiles()));

  useEffect(() => {
    setZoom(1);
    setFailedMediaUrl(null);
  }, [activeId]);

  useEffect(() => {
    if (!current) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' && hasPrev) {
        onSelect(items[activeIndex - 1].id);
      } else if (e.key === 'ArrowRight' && hasNext) {
        onSelect(items[activeIndex + 1].id);
      } else if ((e.key === '+' || e.key === '=') && current.kind === 'image') {
        setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))));
      } else if (e.key === '-' && current.kind === 'image') {
        setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))));
      } else if (e.key === '0' && current.kind === 'image') {
        setZoom(1);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, current, hasNext, hasPrev, items, onClose, onSelect]);

  if (!current) return null;

  const isCurrentMediaFailed = failedMediaUrl === current.url;

  return (
    <div
      className="q-glass-backdrop fixed inset-0 z-50 flex flex-col text-[var(--q-ink)]"
      role="dialog"
      aria-modal="true"
      aria-label={`Viewing ${current.name}`}
      onClick={onClose}
    >
      {/* Top viewer bar */}
      <header
        className="q-glass-header min-h-14 pt-[env(safe-area-inset-top,0px)] px-3 sm:px-5 border-b flex items-center justify-between gap-3 shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 py-2">
          <h2 className="text-sm font-semibold text-[var(--q-ink)] truncate">{current.name}</h2>
          <p className="text-[11px] text-[var(--q-ink-muted)] truncate tabular-nums">
            {current.senderNick} · {current.timeLabel}
            {typeof current.size === 'number' ? ` · ${formatBytes(current.size)}` : ''}
            {items.length > 1 ? ` · ${activeIndex + 1}/${items.length}` : ''}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 py-2">
          {current.kind === 'image' && (
            <div className="hidden sm:flex items-center gap-1 mr-1">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                aria-label="Zoom out"
                title="Zoom out"
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[var(--q-border)] bg-[var(--q-surface)]/80 text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors"
              >
                <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                aria-label="Reset zoom"
                title="Reset zoom"
                className="h-8 px-2 inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--q-border)] bg-[var(--q-surface)]/80 text-[11px] font-mono tabular-nums text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                aria-label="Zoom in"
                title="Zoom in"
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[var(--q-border)] bg-[var(--q-surface)]/80 text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors"
              >
                <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {canOpenExternally && (
            <button
              type="button"
              onClick={() => onOpenExternal?.(current.id)}
              aria-label="Open file in external app"
              title="Open"
              className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-[var(--q-border)] bg-[var(--q-surface)]/80 text-xs font-medium text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Open</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onDownload(current.id)}
            aria-label="Download file"
            title="Download"
            className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-[var(--q-border)] bg-[var(--q-surface)]/80 text-xs font-medium text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Download</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close viewer"
            title="Close (Esc)"
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[var(--q-border)] bg-[var(--q-surface)]/80 text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Main viewport */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center p-3 sm:p-6 pb-[max(0.75rem,env(safe-area-inset-bottom))] overflow-hidden">
        {hasPrev && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(items[activeIndex - 1].id);
            }}
            aria-label="Previous media"
            className="q-glass-control absolute left-2 sm:left-4 z-10 h-10 w-10 inline-flex items-center justify-center rounded-full border text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors"
          >
            <ChevronLeft className="w-5 h-5" aria-hidden="true" />
          </button>
        )}

        <div
          className="q-reaction-pop flex items-center justify-center w-full h-full max-w-[1200px] min-h-0"
          onClick={(e) => e.stopPropagation()}
        >
          {current.kind === 'image' && (
            <div className="w-full h-full flex items-center justify-center overflow-auto">
              <img
                src={current.url}
                alt={current.name}
                onDoubleClick={() => setZoom((z) => (z === 1 ? 1.75 : 1))}
                style={{ transform: `scale(${zoom})` }}
                className="max-w-full max-h-full object-contain rounded-xl select-none transition-transform duration-150 ease-out cursor-zoom-in"
              />
            </div>
          )}

          {current.kind === 'video' &&
            (isCurrentMediaFailed ? (
              <div className="q-glass-modal w-full max-w-sm rounded-2xl border p-6 text-center space-y-4">
                <Film className="w-8 h-8 mx-auto text-[var(--q-ink-muted)]" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-[var(--q-ink)] break-words">{current.name}</p>
                  <p className="text-xs text-[var(--q-ink-muted)] leading-relaxed">
                    This video format or codec cannot be played inside the app view. Save it or open it in your device&rsquo;s video player.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {canOpenExternally && (
                    <button
                      type="button"
                      onClick={() => onOpenExternal?.(current.id)}
                      className="h-9 px-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-xs font-semibold transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      Open video
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onDownload(current.id)}
                    className={`h-9 px-4 inline-flex items-center gap-1.5 rounded-xl text-xs font-semibold transition-colors ${
                      canOpenExternally
                        ? 'border border-[var(--q-border-strong)] bg-[var(--q-elevated)] text-[var(--q-ink)] hover:opacity-90'
                        : 'bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)]'
                    }`}
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Download
                  </button>
                </div>
              </div>
            ) : (
              <video
                key={current.url}
                src={current.url}
                controls
                playsInline
                preload="metadata"
                autoPlay
                onError={() => setFailedMediaUrl(current.url)}
                className="max-w-full max-h-full rounded-xl bg-black border border-[var(--q-border)] shadow-2xl"
              />
            ))}

          {current.kind === 'audio' && (
            <div className="q-glass-modal w-full max-w-md rounded-2xl border p-6 space-y-4">
              <div className="flex items-center gap-3">
                <span className="w-11 h-11 rounded-xl bg-[var(--q-elevated)] border border-[var(--q-border)] flex items-center justify-center shrink-0">
                  <Music className="w-5 h-5 text-[var(--q-ink-secondary)]" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--q-ink)] truncate">{current.name}</p>
                  <p className="text-xs text-[var(--q-ink-muted)] tabular-nums">
                    {typeof current.size === 'number' ? formatBytes(current.size) : 'Audio'}
                  </p>
                </div>
              </div>
              {isCurrentMediaFailed ? (
                <div className="space-y-3 text-center">
                  <p className="text-xs text-[var(--q-ink-muted)] leading-relaxed">
                    This audio format cannot be played in the app view.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {canOpenExternally && (
                      <button
                        type="button"
                        onClick={() => onOpenExternal?.(current.id)}
                        className="h-9 px-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-xs font-semibold transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        Open audio
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDownload(current.id)}
                      className="h-9 px-4 inline-flex items-center gap-1.5 rounded-xl border border-[var(--q-border-strong)] bg-[var(--q-elevated)] text-[var(--q-ink)] text-xs font-semibold hover:opacity-90 transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      Download
                    </button>
                  </div>
                </div>
              ) : (
                <audio
                  key={current.url}
                  src={current.url}
                  controls
                  preload="metadata"
                  autoPlay
                  onError={() => setFailedMediaUrl(current.url)}
                  className="w-full"
                />
              )}
            </div>
          )}

          {current.kind === 'pdf' &&
            (isAndroid ? (
              <div className="q-glass-modal w-full max-w-sm rounded-2xl border p-6 text-center space-y-4">
                <FileText className="w-9 h-9 mx-auto text-[var(--q-ink-secondary)]" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-[var(--q-ink)] break-words">{current.name}</p>
                  <p className="text-xs text-[var(--q-ink-muted)] leading-relaxed">
                    Android WebView cannot preview PDF files inline. Open it in your PDF reader or save it to Downloads.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {canOpenExternally && (
                    <button
                      type="button"
                      onClick={() => onOpenExternal?.(current.id)}
                      className="h-9 px-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-xs font-semibold transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      Open PDF
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onDownload(current.id)}
                    className={`h-9 px-4 inline-flex items-center gap-1.5 rounded-xl text-xs font-semibold transition-colors ${
                      canOpenExternally
                        ? 'border border-[var(--q-border-strong)] bg-[var(--q-elevated)] text-[var(--q-ink)] hover:opacity-90'
                        : 'bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)]'
                    }`}
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Download
                  </button>
                </div>
              </div>
            ) : (
              <div className="w-full h-full rounded-xl overflow-hidden border border-[var(--q-border-strong)] bg-[var(--q-surface)] flex flex-col">
                <iframe
                  src={current.url}
                  title={current.name}
                  className="w-full h-full border-0 bg-white"
                />
              </div>
            ))}

          {current.kind === 'file' && (
            <div className="q-glass-modal w-full max-w-sm rounded-2xl border p-6 text-center space-y-4">
              <FileText className="w-8 h-8 mx-auto text-[var(--q-ink-muted)]" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[var(--q-ink)] break-words">{current.name}</p>
                <p className="text-xs text-[var(--q-ink-muted)]">
                  Preview is not available for this file type.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {canOpenExternally && (
                  <button
                    type="button"
                    onClick={() => onOpenExternal?.(current.id)}
                    className="h-9 px-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-xs font-semibold transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    Open
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onDownload(current.id)}
                  className="h-9 px-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-xs font-semibold transition-colors"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Download
                </button>
              </div>
            </div>
          )}
        </div>

        {hasNext && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(items[activeIndex + 1].id);
            }}
            aria-label="Next media"
            className="q-glass-control absolute right-2 sm:right-4 z-10 h-10 w-10 inline-flex items-center justify-center rounded-full border text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors"
          >
            <ChevronRight className="w-5 h-5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

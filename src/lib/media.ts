export type MediaKind = 'image' | 'video' | 'audio' | 'pdf' | 'file';

const SAFE_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
]);

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'ogv', 'm4v', 'mkv', '3gp', '3g2']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'opus', 'flac', 'aac', 'weba']);

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  '3gp': 'video/3gpp',
  '3g2': 'video/3gpp2',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  weba: 'audio/webm',
  pdf: 'application/pdf',
};

const NORMALIZED_MIME_MAP: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/x-m4a': 'audio/mp4',
  'audio/x-wav': 'audio/wav',
  'video/x-m4v': 'video/mp4',
};

const MAX_AUTO_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_AUTO_VIDEO_BYTES = 12 * 1024 * 1024;
const MAX_AUTO_AUDIO_BYTES = 10 * 1024 * 1024;

function getExtension(fileName?: string): string {
  if (!fileName) return '';
  const idx = fileName.lastIndexOf('.');
  if (idx < 0 || idx === fileName.length - 1) return '';
  return fileName.slice(idx + 1).toLowerCase();
}

export function resolveSafePreviewMimeType(mimeType?: string, fileName?: string): string {
  const raw = (mimeType ?? '').trim().toLowerCase().split(';')[0].trim();
  const ext = getExtension(fileName);

  // Never allow active content MIME types to be rendered inline
  if (raw === 'image/svg+xml' || ext === 'svg' || raw === 'text/html' || ext === 'html' || ext === 'htm') {
    return 'application/octet-stream';
  }

  if (raw && raw !== 'application/octet-stream') {
    return NORMALIZED_MIME_MAP[raw] ?? raw;
  }

  if (ext && EXT_TO_MIME[ext]) {
    return EXT_TO_MIME[ext];
  }

  return 'application/octet-stream';
}

export function getMediaKind(mimeType?: string, fileName?: string): MediaKind {
  const mime = (mimeType ?? '').trim().toLowerCase().split(';')[0].trim();
  const ext = getExtension(fileName);

  // Never auto-render SVG inline to prevent active content injection
  if (mime === 'image/svg+xml' || ext === 'svg') {
    return 'file';
  }

  if (SAFE_IMAGE_MIMES.has(mime) || ((!mime || mime === 'application/octet-stream') && IMAGE_EXTS.has(ext))) {
    return 'image';
  }
  if (mime.startsWith('video/') || ((!mime || mime === 'application/octet-stream') && VIDEO_EXTS.has(ext))) {
    return 'video';
  }
  if (mime.startsWith('audio/') || ((!mime || mime === 'application/octet-stream') && AUDIO_EXTS.has(ext))) {
    return 'audio';
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return 'pdf';
  }

  return 'file';
}

export function isAutoPreviewable(kind: MediaKind, sizeBytes?: number): boolean {
  if (typeof sizeBytes === 'number' && sizeBytes <= 0) return false;
  if (kind === 'image') {
    return sizeBytes === undefined || sizeBytes <= MAX_AUTO_IMAGE_BYTES;
  }
  if (kind === 'video') {
    return sizeBytes === undefined || sizeBytes <= MAX_AUTO_VIDEO_BYTES;
  }
  if (kind === 'audio') {
    return sizeBytes === undefined || sizeBytes <= MAX_AUTO_AUDIO_BYTES;
  }
  return false;
}

export function isViewableInModal(kind: MediaKind): boolean {
  return kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf';
}

export function isAndroidPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent || '');
}

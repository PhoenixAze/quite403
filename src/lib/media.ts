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
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'ogv', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'opus', 'flac', 'aac']);

const MAX_AUTO_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_AUTO_VIDEO_BYTES = 12 * 1024 * 1024;
const MAX_AUTO_AUDIO_BYTES = 10 * 1024 * 1024;

function getExtension(fileName?: string): string {
  if (!fileName) return '';
  const idx = fileName.lastIndexOf('.');
  if (idx < 0 || idx === fileName.length - 1) return '';
  return fileName.slice(idx + 1).toLowerCase();
}

export function getMediaKind(mimeType?: string, fileName?: string): MediaKind {
  const mime = (mimeType ?? '').trim().toLowerCase().split(';')[0];
  const ext = getExtension(fileName);

  // Never auto-render SVG inline to prevent active content injection
  if (mime === 'image/svg+xml' || ext === 'svg') {
    return 'file';
  }

  if (SAFE_IMAGE_MIMES.has(mime) || (!mime && IMAGE_EXTS.has(ext)) || (mime === 'application/octet-stream' && IMAGE_EXTS.has(ext))) {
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

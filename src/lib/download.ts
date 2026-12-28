import { isAndroidPlatform, resolveSafePreviewMimeType } from './media';
import { sanitizeFileName } from './validation';

interface QuiteAndroidBridgeApi {
  isAvailable?: () => boolean;
  beginSave: (fileName: string, mimeType: string) => string;
  writeChunk: (saveId: string, base64Chunk: string) => boolean;
  finishSave: (saveId: string) => string;
  abortSave: (saveId: string) => void;
  openSavedUri: (uriString: string, mimeType: string) => boolean;
}

declare global {
  interface Window {
    QuiteAndroidBridge?: QuiteAndroidBridgeApi;
  }
}

export interface SaveFileResult {
  saved: boolean;
  method: 'android-mediastore' | 'anchor';
  uri?: string;
}

const BRIDGE_CHUNK_BYTES = 512 * 1024; // 512 KB binary chunks (~682 KB base64)
const BLOB_REVOKE_DELAY_MS = 60_000;

function getAndroidBridge(): QuiteAndroidBridgeApi | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.QuiteAndroidBridge;
  if (!bridge || typeof bridge.beginSave !== 'function' || typeof bridge.writeChunk !== 'function' || typeof bridge.finishSave !== 'function') {
    return null;
  }
  return bridge;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function hasNativeAndroidBridge(): boolean {
  return getAndroidBridge() !== null;
}

export function canShareFiles(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return false;
  }
  if (typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    return navigator.canShare({ files: [new File(['x'], 'test.txt', { type: 'text/plain' })] });
  } catch {
    return false;
  }
}

export async function saveBlobToDevice(
  blob: Blob,
  fileName: string,
  mimeType?: string
): Promise<SaveFileResult> {
  const safeName = sanitizeFileName(fileName);
  const safeMime = resolveSafePreviewMimeType(mimeType || blob.type, safeName);
  const bridge = getAndroidBridge();

  if (bridge) {
    const saveId = bridge.beginSave(safeName, safeMime);
    if (!saveId) {
      throw new Error('Could not create file in Downloads folder on this device.');
    }
    try {
      const total = blob.size;
      for (let offset = 0; offset < total; offset += BRIDGE_CHUNK_BYTES) {
        const slice = blob.slice(offset, Math.min(total, offset + BRIDGE_CHUNK_BYTES));
        const buf = await slice.arrayBuffer();
        const chunkB64 = uint8ToBase64(new Uint8Array(buf));
        if (!bridge.writeChunk(saveId, chunkB64)) {
          throw new Error('Failed while writing file data to Downloads.');
        }
      }
      const savedUri = bridge.finishSave(saveId);
      if (!savedUri) {
        throw new Error('Could not finalize saved file in Downloads.');
      }
      return {
        saved: true,
        method: 'android-mediastore',
        uri: savedUri,
      };
    } catch (err) {
      try {
        bridge.abortSave(saveId);
      } catch {
        // ignore abort error
      }
      throw err;
    }
  }

  // Standard web / desktop / WebKit2GTK download flow
  const tempBlob = blob.type === safeMime ? blob : new Blob([blob], { type: safeMime });
  const tempUrl = URL.createObjectURL(tempBlob);
  const anchor = document.createElement('a');
  anchor.href = tempUrl;
  anchor.download = safeName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(tempUrl), BLOB_REVOKE_DELAY_MS);
  return { saved: true, method: 'anchor' };
}

export async function saveBlobUrlToDevice(
  blobUrl: string,
  fileName: string,
  mimeType?: string
): Promise<SaveFileResult> {
  const safeName = sanitizeFileName(fileName);
  const safeMime = resolveSafePreviewMimeType(mimeType, safeName);
  const bridge = getAndroidBridge();

  if (bridge) {
    const res = await fetch(blobUrl);
    if (!res.ok) {
      throw new Error('Could not read decrypted file from memory.');
    }
    const blob = await res.blob();
    return saveBlobToDevice(blob, safeName, safeMime);
  }

  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = safeName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  return { saved: true, method: 'anchor' };
}

export async function openOrShareBlobUrl(
  blobUrl: string,
  fileName: string,
  mimeType?: string
): Promise<'opened' | 'shared' | 'saved' | 'unsupported'> {
  const safeName = sanitizeFileName(fileName);
  const safeMime = resolveSafePreviewMimeType(mimeType, safeName);
  const bridge = getAndroidBridge();

  if (bridge) {
    const res = await fetch(blobUrl);
    if (!res.ok) {
      throw new Error('Could not read decrypted file from memory.');
    }
    const blob = await res.blob();
    const saved = await saveBlobToDevice(blob, safeName, safeMime);
    if (saved.uri && saved.uri.startsWith('content://')) {
      const opened = bridge.openSavedUri(saved.uri, safeMime);
      if (opened) return 'opened';
    }
    return 'saved';
  }

  if (canShareFiles()) {
    const res = await fetch(blobUrl);
    const blob = await res.blob();
    const file = new File([blob], safeName, { type: safeMime });
    await navigator.share({ files: [file], title: safeName });
    return 'shared';
  }

  if (isAndroidPlatform()) {
    await saveBlobUrlToDevice(blobUrl, safeName, safeMime);
    return 'saved';
  }

  return 'unsupported';
}

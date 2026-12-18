/**
 * Blob persistence that survives iOS Safari.
 *
 * Storing a Blob directly in IndexedDB is unreliable on iPadOS: after a
 * browser restart the restored Blob can fail to decode (zero-length or
 * unreadable bytes), which showed up in the field as Recent-photos
 * placeholder thumbnails and print preparations that never landed. An
 * ArrayBuffer plus its MIME type structured-clones dependably everywhere,
 * so everything this kiosk persists — queue blobs, session images, saved
 * soft copies — goes through this shape and is rebuilt into a Blob on
 * read. Legacy values (a raw Blob stored by an older build) are still
 * accepted on read so an upgrade never loses a guest's photo.
 */

export interface StoredBlob {
  bytes: ArrayBuffer;
  type: string;
}

export async function blobToStored(blob: Blob): Promise<StoredBlob> {
  if (typeof blob.arrayBuffer === 'function') {
    return { bytes: await blob.arrayBuffer(), type: blob.type || 'application/octet-stream' };
  }
  // Older engines (and some test environments) lack Blob.arrayBuffer.
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('Could not read photo bytes'));
    reader.readAsArrayBuffer(blob);
  });
  return { bytes, type: blob.type || 'application/octet-stream' };
}

export function storedToBlob(stored: StoredBlob): Blob {
  return new Blob([stored.bytes], { type: stored.type });
}

export function isStoredBlob(value: unknown): value is StoredBlob {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { bytes?: unknown; type?: unknown };
  return candidate.bytes instanceof ArrayBuffer && typeof candidate.type === 'string';
}

/**
 * Rebuilds a Blob from whatever persistence returned: a StoredBlob, a
 * legacy raw Blob, or nothing usable (null). A zero-length legacy Blob is
 * treated as lost rather than handed to an <img> to fail silently.
 */
export function normalizeStoredBlob(value: unknown): Blob | null {
  if (isStoredBlob(value)) return value.bytes.byteLength > 0 ? storedToBlob(value) : null;
  if (typeof Blob !== 'undefined' && value instanceof Blob) return value.size > 0 ? value : null;
  return null;
}

/** True when an error looks like the browser refusing storage (quota / private mode). */
export function isStorageRefusal(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    name === 'InvalidStateError' ||
    name === 'SecurityError'
  );
}

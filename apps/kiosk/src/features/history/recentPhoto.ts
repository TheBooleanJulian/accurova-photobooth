import type { DeliveryQueue } from '../delivery/uploadQueue';

/**
 * Resolves the photograph behind a Recent-photos entry.
 *
 * The local copy wins: delivered queue records keep their blob in IndexedDB,
 * so a reprint works with no network at all (SELPHY Direct mode, dead venue
 * WiFi). Only when this kiosk no longer holds the blob does it fall back to
 * downloading the server's copy.
 */
export interface RecentPhotoDeps {
  queue: Pick<DeliveryQueue, 'getByToken'>;
  fetchRemote: (token: string) => Promise<Blob>;
}

export async function resolveRecentPhoto(token: string, deps: RecentPhotoDeps): Promise<Blob> {
  const local = await deps.queue.getByToken(token).catch(() => null);
  if (local) return local.blob;
  return deps.fetchRemote(token);
}

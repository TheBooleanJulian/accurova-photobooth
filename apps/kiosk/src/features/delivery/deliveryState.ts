/**
 * What the result screen says while a download link is on its way.
 *
 * On a shaky venue hotspot an upload often lands after a few retries, so
 * the screen stays neutral — "Preparing your download link…" — while
 * delivery is actively retrying. While the booth is offline the card
 * stays neutral indefinitely (v0.1.20): offline is a normal booth state,
 * not a failure — the photo prints and saves now, and the QR swaps in
 * when the queue drains after reconnect. The no-connection card is
 * reserved for the puzzling case: the browser claims to be online yet
 * delivery has failed for a full minute. (Before v0.1.15 the card
 * flipped after 6 seconds, alarming guests whose QR arrived moments
 * later.)
 */

/** How long delivery may retry before the screen calls it offline. */
export const DELIVERY_PENDING_MS = 60_000;

/** Result-screen drain cadence while the link is pending. */
export const RESULT_DRAIN_INTERVAL_MS = 5_000;

/** How long the result screen keeps up the fast drain cadence. */
export const RESULT_FAST_DRAIN_MS = 60_000;

export type DeliveryCardState = 'preparing' | 'offline' | 'failed';

export function deliveryCardState(input: {
  /** Upload permanently failed (server refused the image). */
  uploadFailed: boolean;
  /** Browser-reported connectivity. */
  online: boolean;
  /** Milliseconds since the result screen started waiting for the token. */
  pendingMs: number;
}): DeliveryCardState {
  if (input.uploadFailed) return 'failed';
  // Offline is expected booth weather, not an error: stay neutral and let
  // the QR swap in on reconnect, however long that takes.
  if (!input.online) return 'preparing';
  if (input.pendingMs >= DELIVERY_PENDING_MS) return 'offline';
  return 'preparing';
}

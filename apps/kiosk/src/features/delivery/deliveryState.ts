/**
 * What the result screen says while a download link is on its way.
 *
 * On a shaky venue hotspot an upload often lands after a few retries, so
 * the screen stays neutral — "Preparing your download link…" — while
 * delivery is actively retrying. The no-connection card is reserved for
 * genuine offline states: the browser reporting offline, or a full minute
 * of sustained failure. (Before v0.1.15 the card flipped after 6 seconds,
 * alarming guests whose QR arrived moments later.)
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
  if (!input.online || input.pendingMs >= DELIVERY_PENDING_MS) return 'offline';
  return 'preparing';
}

/**
 * Deferred service-worker updates.
 *
 * A new build must never reload the kiosk mid-guest: the update waits
 * until the booth is back at the welcome screen (or the page is hidden),
 * then activates and reloads. Activation swaps only the Cache Storage
 * shell — the IndexedDB vault, delivery queue and session records are a
 * separate store and survive every update untouched.
 *
 * The decision logic is pure and exported for tests; registration lives
 * in main.tsx (virtual:pwa-register).
 */

export type BoothStage = string;

/** Stages at which activating an update (and reloading) cannot hurt a guest. */
const SAFE_STAGES = new Set(['welcome', 'complete']);

export function shouldApplyUpdate(stage: BoothStage | null, pageHidden: boolean): boolean {
  if (pageHidden) return true;
  return stage !== null && SAFE_STAGES.has(stage);
}

let pending = false;
let apply: (() => void) | null = null;

/** Called by the SW registration when a new build is waiting. */
export function markUpdatePending(applyUpdate: () => void): void {
  pending = true;
  apply = applyUpdate;
}

export function updatePending(): boolean {
  return pending;
}

/**
 * Applies a pending update if the booth is at a safe moment. Returns
 * true when the update was applied (the page is about to reload).
 */
export function applyUpdateIfSafe(stage: BoothStage | null, pageHidden: boolean): boolean {
  if (!pending || !apply) return false;
  if (!shouldApplyUpdate(stage, pageHidden)) return false;
  const run = apply;
  pending = false;
  apply = null;
  run();
  return true;
}

/** Test hook. */
export function resetSwUpdateForTests(): void {
  pending = false;
  apply = null;
}

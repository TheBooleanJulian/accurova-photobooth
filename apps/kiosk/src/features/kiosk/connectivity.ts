import { useSyncExternalStore } from 'react';
import { api } from '../../services/api';

/**
 * Booth connectivity, as staff and the pipeline need to know it.
 *
 * `navigator.onLine` alone is not enough on venue networks: a tablet joined
 * to a phone hotspot with no working uplink reports "online" while every
 * request dies. So connectivity has three states:
 *
 * - `online` — the browser is online and the API answered a health probe.
 * - `unreachable` — the browser is online but the API did not answer
 *   (hotspot with no uplink, service down). The booth runs its offline
 *   path, but keeps probing.
 * - `offline` — the browser itself reports no network (Airplane Mode,
 *   Wi-Fi off). No probe is attempted.
 *
 * The guest flow never blocks on this: offline and unreachable both take
 * the local path (local session id, on-device compose, queued delivery).
 * The state drives the staff chip and the result screen's calm copy.
 */

export type Connectivity = 'online' | 'unreachable' | 'offline';

/** Pure classification, exported for tests. */
export function classifyConnectivity(browserOnline: boolean, probeOk: boolean | null): Connectivity {
  if (!browserOnline) return 'offline';
  if (probeOk === false) return 'unreachable';
  return 'online';
}

/** True when a server call is worth attempting at all. */
export const mayReachServer = (state: Connectivity): boolean => state !== 'offline';

let state: Connectivity = 'online';
let probeOk: boolean | null = null;
const listeners = new Set<() => void>();

function publish(next: Connectivity): void {
  if (next === state) return;
  state = next;
  listeners.forEach((listener) => listener());
}

function refresh(): void {
  const browserOnline = typeof navigator === 'undefined' || navigator.onLine;
  publish(classifyConnectivity(browserOnline, probeOk));
}

/** Current connectivity, readable outside React (pipeline, queue). */
export function connectivity(): Connectivity {
  return state;
}

/** A delivery attempt failed at the network layer: the API is not answering. */
export function reportNetworkFailure(): void {
  probeOk = false;
  refresh();
}

/** A delivery attempt reached the server (any HTTP answer counts). */
export function reportNetworkSuccess(): void {
  probeOk = true;
  refresh();
}

/** Probes the API health route once and folds the answer into the state. */
export async function probeConnectivity(): Promise<Connectivity> {
  const browserOnline = typeof navigator === 'undefined' || navigator.onLine;
  if (!browserOnline) {
    refresh();
    return state;
  }
  probeOk = await api.health().catch(() => false);
  refresh();
  return state;
}

let started = false;
let probeTimer: ReturnType<typeof setInterval> | undefined;

/** Starts event listeners + periodic probing. Idempotent; safe in tests. */
export function startConnectivityWatch(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  refresh();
  void probeConnectivity();
  window.addEventListener('online', () => {
    refresh();
    void probeConnectivity();
  });
  window.addEventListener('offline', refresh);
  probeTimer = setInterval(() => void probeConnectivity(), 30_000);
}

/** Stops the watch (tests, teardown). */
export function stopConnectivityWatch(): void {
  started = false;
  if (probeTimer) clearInterval(probeTimer);
  probeTimer = undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React view of booth connectivity; starts the watch on first use. */
export function useConnectivity(): Connectivity {
  startConnectivityWatch();
  return useSyncExternalStore(subscribe, connectivity, () => 'online' as Connectivity);
}

/** Test hook: resets module state between cases. */
export function resetConnectivityForTests(): void {
  stopConnectivityWatch();
  probeOk = null;
  state = 'online';
  listeners.clear();
}

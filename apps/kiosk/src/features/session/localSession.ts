/**
 * Local session ids for offline operation.
 *
 * A booth with no connection still needs a stable session identity: the
 * session store persists it across reloads, the result screen keys its
 * delivery record to it, and support can quote it. Local ids carry a
 * `local-` prefix so every layer can tell them apart from server session
 * ids — a local id must never be sent to the API. The delivery queue
 * creates a real server session when it drains and swaps the id in.
 */

export const LOCAL_SESSION_PREFIX = 'local-';

export function newLocalSessionId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? `${LOCAL_SESSION_PREFIX}${crypto.randomUUID()}`
    : `${LOCAL_SESSION_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function isLocalSessionId(sessionId: string | null | undefined): sessionId is string {
  return typeof sessionId === 'string' && sessionId.startsWith(LOCAL_SESSION_PREFIX);
}

/** The server session id, or null when this is a local (offline) session. */
export function serverSessionId(sessionId: string | null | undefined): string | null {
  return sessionId && !isLocalSessionId(sessionId) ? sessionId : null;
}

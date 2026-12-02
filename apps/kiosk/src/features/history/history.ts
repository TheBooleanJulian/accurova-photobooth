/**
 * Recently delivered photos, remembered by THIS kiosk only (localStorage).
 *
 * The server deliberately has no "list all photos" endpoint: anyone on the
 * internet could call it. The kiosk already holds each download token it
 * handed out, so it can show its own recent photos without one.
 */

export interface HistoryEntry {
  token: string;
  expiresAt: string;
  /** When the photo was delivered (epoch ms). */
  at: number;
  /** The frame used; decides whether it can be printed. */
  frameId?: string | null;
}

const key = (templateId: string) => `photobooth:${templateId}:history`;
const LIMIT = 40;

function read(templateId: string): HistoryEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key(templateId)) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as HistoryEntry[]).filter((e) => e && typeof e.token === 'string') : [];
  } catch {
    return [];
  }
}

/** Photos whose download link is still valid, newest first. */
export function loadHistory(templateId: string, now = Date.now()): HistoryEntry[] {
  return read(templateId)
    .filter((e) => Date.parse(e.expiresAt) > now)
    .sort((a, b) => b.at - a.at);
}

export function addHistory(templateId: string, entry: HistoryEntry, now = Date.now()): void {
  const kept = loadHistory(templateId, now).filter((e) => e.token !== entry.token);
  try {
    localStorage.setItem(key(templateId), JSON.stringify([entry, ...kept].slice(0, LIMIT)));
  } catch {
    // Private browsing or full storage: history is a convenience, never required.
  }
}

/** Forgets a photo the server no longer has. */
export function removeHistory(templateId: string, token: string): void {
  try {
    localStorage.setItem(key(templateId), JSON.stringify(read(templateId).filter((e) => e.token !== token)));
  } catch {
    // ignore
  }
}

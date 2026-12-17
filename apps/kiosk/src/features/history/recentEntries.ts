import type { QueuedDelivery } from '../delivery/uploadQueue';
import type { HistoryEntry } from './history';

/**
 * What Recent photos shows: every photo this kiosk composed, merged from
 * the local delivery queue (the source of truth — it holds the blobs) and
 * the remembered download tokens. A photo appears the moment it is composed,
 * before its upload finishes; a delivered photo whose local blob was pruned
 * still appears from its token and downloads on demand.
 */

export type RecentStatus = 'delivered' | 'queued' | 'uploading' | 'failed' | 'remote';

export interface RecentEntry {
  /** Stable list key: the local queue id when held locally, else the token. */
  key: string;
  token: string | null;
  localId: string | null;
  at: number;
  frameId: string | null;
  status: RecentStatus;
  /** This kiosk still holds the print-resolution blob. */
  hasLocal: boolean;
  expiresAt: string | null;
}

export function mergeRecentEntries(
  history: HistoryEntry[],
  records: QueuedDelivery[],
  templateId: string,
  now = Date.now(),
): RecentEntry[] {
  const entries: RecentEntry[] = [];
  const seenTokens = new Set<string>();
  for (const record of records) {
    if (record.templateId !== templateId) continue;
    const token = record.delivery?.token ?? null;
    if (token) seenTokens.add(token);
    entries.push({
      key: record.id,
      token,
      localId: record.id,
      at: record.createdAt,
      frameId: record.frameId,
      status: record.status,
      hasLocal: true,
      expiresAt: record.delivery?.expiresAt ?? null,
    });
  }
  for (const entry of history) {
    if (seenTokens.has(entry.token)) continue;
    if (Date.parse(entry.expiresAt) <= now) continue;
    entries.push({
      key: entry.token,
      token: entry.token,
      localId: null,
      at: entry.at,
      frameId: entry.frameId ?? null,
      status: 'remote',
      hasLocal: false,
      expiresAt: entry.expiresAt,
    });
  }
  return entries.sort((a, b) => b.at - a.at);
}

export type ThumbnailSource =
  | { kind: 'local'; url: string }
  | { kind: 'remote'; url: string }
  | { kind: 'placeholder' };

/**
 * Where a thumbnail comes from: the locally persisted blob first (works with
 * no network), the server copy second, and a clean placeholder when neither
 * can be shown — never a broken-image glyph.
 */
export function thumbnailSource(
  entry: RecentEntry,
  localUrls: Record<string, string>,
  remoteUrl: (token: string) => string,
  broken: ReadonlySet<string> = new Set(),
): ThumbnailSource {
  if (broken.has(entry.key)) return { kind: 'placeholder' };
  const local = localUrls[entry.key] ?? (entry.token ? localUrls[entry.token] : undefined);
  if (entry.hasLocal && local) return { kind: 'local', url: local };
  if (entry.token) return { kind: 'remote', url: remoteUrl(entry.token) };
  return { kind: 'placeholder' };
}

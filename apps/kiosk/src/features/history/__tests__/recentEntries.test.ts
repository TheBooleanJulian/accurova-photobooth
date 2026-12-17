import { describe, expect, it } from 'vitest';
import type { QueuedDelivery } from '../../delivery/uploadQueue';
import type { HistoryEntry } from '../history';
import { mergeRecentEntries, thumbnailSource } from '../recentEntries';

const NOW = Date.parse('2026-12-17T15:48:00+08:00');
const FUTURE = new Date(NOW + 3_600_000).toISOString();

function record(over: Partial<QueuedDelivery> = {}): QueuedDelivery {
  return {
    id: 'local-1',
    templateId: 'little-red-dot-tours',
    serverSessionId: null,
    blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
    frameId: 'lrdt-strip-frame',
    createdAt: NOW - 60_000,
    attempts: 0,
    nextAttemptAt: NOW,
    status: 'queued',
    delivery: null,
    lastError: null,
    ...over,
  };
}

function historyEntry(over: Partial<HistoryEntry> = {}): HistoryEntry {
  return { token: 'tok-1', expiresAt: FUTURE, at: NOW - 120_000, frameId: 'lrdt-strip-frame', ...over };
}

describe('mergeRecentEntries (Recent photos contents)', () => {
  it('shows a locally composed photo immediately, before its upload completes', () => {
    const entries = mergeRecentEntries([], [record()], 'little-red-dot-tours', NOW);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ key: 'local-1', token: null, status: 'queued', hasLocal: true });
  });

  it('merges a delivered record with its history entry instead of duplicating it', () => {
    const delivered = record({ status: 'delivered', delivery: { token: 'tok-1', expiresAt: FUTURE } });
    const entries = mergeRecentEntries([historyEntry()], [delivered], 'little-red-dot-tours', NOW);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ token: 'tok-1', status: 'delivered', hasLocal: true });
  });

  it('keeps token-only photos (local blob pruned) as remote entries', () => {
    const entries = mergeRecentEntries([historyEntry()], [], 'little-red-dot-tours', NOW);
    expect(entries).toEqual([
      expect.objectContaining({ key: 'tok-1', token: 'tok-1', localId: null, status: 'remote', hasLocal: false }),
    ]);
  });

  it('drops expired links and other templates, newest first', () => {
    const entries = mergeRecentEntries(
      [historyEntry({ token: 'old', expiresAt: new Date(NOW - 1).toISOString() }), historyEntry({ token: 'kept', at: NOW - 10_000 })],
      [record({ id: 'other', templateId: 'hotel' }), record({ id: 'fresh', createdAt: NOW - 5_000 })],
      'little-red-dot-tours',
      NOW,
    );
    expect(entries.map((e) => e.key)).toEqual(['fresh', 'kept']);
  });
});

describe('thumbnailSource (local-first thumbnails)', () => {
  const remote = (token: string) => `https://example.test/${token}.jpg`;

  it('prefers the locally persisted blob over the server copy', () => {
    const [entry] = mergeRecentEntries([], [record({ status: 'delivered', delivery: { token: 'tok-1', expiresAt: FUTURE } })], 'little-red-dot-tours', NOW);
    expect(thumbnailSource(entry!, { 'local-1': 'blob:local' }, remote)).toEqual({ kind: 'local', url: 'blob:local' });
  });

  it('falls back to the server copy when no local blob is held', () => {
    const [entry] = mergeRecentEntries([historyEntry()], [], 'little-red-dot-tours', NOW);
    expect(thumbnailSource(entry!, {}, remote)).toEqual({ kind: 'remote', url: 'https://example.test/tok-1.jpg' });
  });

  it('shows a placeholder instead of a broken image when nothing resolves', () => {
    const [queued] = mergeRecentEntries([], [record()], 'little-red-dot-tours', NOW);
    expect(thumbnailSource(queued!, {}, remote)).toEqual({ kind: 'placeholder' });
    const [remoteEntry] = mergeRecentEntries([historyEntry()], [], 'little-red-dot-tours', NOW);
    expect(thumbnailSource(remoteEntry!, {}, remote, new Set(['tok-1']))).toEqual({ kind: 'placeholder' });
  });
});

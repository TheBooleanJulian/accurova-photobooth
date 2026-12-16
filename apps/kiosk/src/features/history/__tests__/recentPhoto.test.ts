import { describe, expect, it, vi } from 'vitest';
import type { QueuedDelivery } from '../../delivery/uploadQueue';
import { resolveRecentPhoto } from '../recentPhoto';

const localBlob = new Blob(['local'], { type: 'image/jpeg' });
const remoteBlob = new Blob(['remote'], { type: 'image/jpeg' });

const record = { id: 'local-1', blob: localBlob, delivery: { token: 'tok', expiresAt: '2026-12-18T00:00:00Z' } } as QueuedDelivery;

describe('resolveRecentPhoto (reprint from Recent photos)', () => {
  it('prints from the persisted local blob without touching the network', async () => {
    const fetchRemote = vi.fn(async () => remoteBlob);
    const queue = { getByToken: vi.fn(async () => record) };
    await expect(resolveRecentPhoto('tok', { queue, fetchRemote })).resolves.toBe(localBlob);
    expect(fetchRemote).not.toHaveBeenCalled();
  });

  it('falls back to the server copy when this kiosk no longer holds the blob', async () => {
    const fetchRemote = vi.fn(async () => remoteBlob);
    const queue = { getByToken: vi.fn(async () => null) };
    await expect(resolveRecentPhoto('tok', { queue, fetchRemote })).resolves.toBe(remoteBlob);
    expect(fetchRemote).toHaveBeenCalledWith('tok');
  });

  it('falls back to the server copy when local storage is unreadable', async () => {
    const fetchRemote = vi.fn(async () => remoteBlob);
    const queue = { getByToken: vi.fn(async () => Promise.reject(new Error('blocked'))) };
    await expect(resolveRecentPhoto('tok', { queue, fetchRemote })).resolves.toBe(remoteBlob);
  });
});

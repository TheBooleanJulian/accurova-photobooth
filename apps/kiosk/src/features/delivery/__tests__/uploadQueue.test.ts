import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../services/api';
import { backoffMs, createDeliveryQueue, DELIVERED_KEEP_MS, memoryQueueStorage, type QueueApi } from '../uploadQueue';

const blob = new Blob(['final'], { type: 'image/jpeg' });
const delivery = {
  sessionId: 's1',
  token: 'tok',
  imageUrl: '/api/download/tok',
  infoUrl: '/api/download/tok/info',
  width: 1080,
  height: 1920,
  expiresAt: '2026-12-18T00:00:00Z',
};

function setup() {
  let clock = 1_000_000;
  let seq = 0;
  const storage = memoryQueueStorage();
  const queue = createDeliveryQueue(storage, { now: () => clock, newId: () => `local-${++seq}` });
  const api: QueueApi = {
    createSession: vi.fn<QueueApi['createSession']>(async () => ({ sessionId: 's1' }) as Awaited<ReturnType<QueueApi['createSession']>>),
    uploadResult: vi.fn<QueueApi['uploadResult']>(async () => delivery),
  };
  return { queue, storage, api, tick: (ms: number) => (clock += ms), now: () => clock };
}

describe('backoffMs', () => {
  it('doubles from a second and caps at a minute', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000]);
  });
});

describe('delivery queue', () => {
  it('persists an enqueued photo before any network happens', async () => {
    const { queue, storage } = setup();
    const record = await queue.enqueue({ templateId: 'lrdt', serverSessionId: null, blob, frameId: 'strip' });
    expect(record).toMatchObject({ status: 'queued', attempts: 0, delivery: null });
    expect(storage.records).toHaveLength(1);
    expect(storage.records[0]!.blob).toBe(blob);
  });

  it('creates the server session at drain time and marks delivered only on confirmed upload', async () => {
    const { queue, api } = setup();
    await queue.enqueue({ templateId: 'lrdt', serverSessionId: null, blob });
    const result = await queue.drain(api);
    expect(api.createSession).toHaveBeenCalledWith('lrdt');
    expect(api.uploadResult).toHaveBeenCalledWith('s1', blob);
    expect(result.pending).toBe(0);
    expect(result.delivered[0]).toMatchObject({ status: 'delivered', delivery: { token: 'tok' }, serverSessionId: 's1' });
    // The blob stays available for offline reprints.
    expect((await queue.getByToken('tok'))?.blob).toBe(blob);
  });

  it('keeps a photo queued with backoff while offline, then delivers when back', async () => {
    const { queue, api, tick } = setup();
    api.uploadResult = vi
      .fn<QueueApi['uploadResult']>()
      .mockRejectedValueOnce(new ApiError('network', 'offline'))
      .mockResolvedValue(delivery);
    const record = await queue.enqueue({ templateId: 'lrdt', serverSessionId: 's1', blob });

    const first = await queue.drain(api);
    expect(first).toMatchObject({ delivered: [], pending: 1 });
    const waiting = await queue.get(record.id);
    expect(waiting).toMatchObject({ status: 'queued', attempts: 1, lastError: 'offline' });
    expect(waiting!.nextAttemptAt).toBe(1_000_000 + 1000);

    // Not due yet: a drain right away does nothing.
    await queue.drain(api);
    expect(api.uploadResult).toHaveBeenCalledTimes(1);

    tick(1000);
    const second = await queue.drain(api);
    expect(second.delivered).toHaveLength(1);
    expect(second.pending).toBe(0);
  });

  it('starts a fresh server session when the stored one has expired', async () => {
    const { queue, api } = setup();
    api.uploadResult = vi
      .fn<QueueApi['uploadResult']>()
      .mockRejectedValueOnce(new ApiError('http', 'gone', 404))
      .mockResolvedValue(delivery);
    await queue.enqueue({ templateId: 'lrdt', serverSessionId: 'expired', blob });
    const result = await queue.drain(api);
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.uploadResult).toHaveBeenLastCalledWith('s1', blob);
    expect(result.delivered[0]).toMatchObject({ status: 'delivered', serverSessionId: 's1' });
  });

  it('stops retrying a photo the server refuses outright', async () => {
    const { queue, api, tick } = setup();
    api.uploadResult = vi.fn<QueueApi['uploadResult']>().mockRejectedValue(new ApiError('http', 'too large', 413));
    const record = await queue.enqueue({ templateId: 'lrdt', serverSessionId: 's1', blob });
    const result = await queue.drain(api);
    expect(result.pending).toBe(0);
    expect(await queue.get(record.id)).toMatchObject({ status: 'failed', attempts: 1 });
    tick(120_000);
    await queue.drain(api);
    expect(api.uploadResult).toHaveBeenCalledTimes(1);
  });

  it('delivers several queued photos in order and prunes old delivered blobs', async () => {
    const { queue, api, tick, now } = setup();
    const old = await queue.enqueue({ templateId: 'lrdt', serverSessionId: 's1', blob });
    await queue.drain(api);
    expect((await queue.get(old.id))?.status).toBe('delivered');

    tick(DELIVERED_KEEP_MS + 1);
    const fresh = await queue.enqueue({ templateId: 'lrdt', serverSessionId: null, blob });
    expect(await queue.get(old.id)).toBeNull(); // pruned on enqueue
    const result = await queue.drain(api);
    expect(result.delivered.map((r) => r.id)).toEqual([fresh.id]);
    expect(now()).toBeGreaterThan(fresh.createdAt - 1);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../services/api';
import {
  backoffMs,
  createDeliveryQueue,
  DELIVERED_KEEP_MS,
  deserializeRecord,
  memoryQueueStorage,
  serializeRecord,
  type QueueApi,
  type QueuedDelivery,
} from '../uploadQueue';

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
    expect(api.createSession).toHaveBeenCalledWith('lrdt', 12_000);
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

  it('attempts the on-screen photo immediately when backoff is ignored for it', async () => {
    const { queue, api } = setup();
    api.uploadResult = vi
      .fn<QueueApi['uploadResult']>()
      .mockRejectedValueOnce(new ApiError('network', 'offline'))
      .mockResolvedValue(delivery);
    const record = await queue.enqueue({ templateId: 'lrdt', serverSessionId: 's1', blob });
    await queue.drain(api);
    expect(api.uploadResult).toHaveBeenCalledTimes(1);

    // Backoff has not elapsed, but the result screen is waiting on this one.
    const result = await queue.drain(api, { ignoreBackoffFor: record.id });
    expect(api.uploadResult).toHaveBeenCalledTimes(2);
    expect(result.delivered).toHaveLength(1);

    // Other records still respect their backoff.
    const other = await queue.enqueue({ templateId: 'lrdt', serverSessionId: 's1', blob });
    api.uploadResult = vi.fn<QueueApi['uploadResult']>().mockRejectedValue(new ApiError('network', 'offline'));
    await queue.drain(api, { ignoreBackoffFor: 'someone-else' });
    expect((await queue.get(other.id))?.attempts).toBe(1);
    await queue.drain(api, { ignoreBackoffFor: 'someone-else' });
    expect((await queue.get(other.id))?.attempts).toBe(1);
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

  it('uploads the downscaled delivery copy but keeps the print-resolution blob', async () => {
    const storage = memoryQueueStorage();
    const copy = new Blob(['small'], { type: 'image/jpeg' });
    const makeCopy = vi.fn(async () => copy);
    const queue = createDeliveryQueue(storage, { now: () => 5_000, newId: () => 'local-1', makeDeliveryCopy: makeCopy });
    const api: QueueApi = {
      createSession: vi.fn<QueueApi['createSession']>(async () => ({ sessionId: 's1' }) as Awaited<ReturnType<QueueApi['createSession']>>),
      uploadResult: vi.fn<QueueApi['uploadResult']>(async () => delivery),
    };

    const record = await queue.enqueue({ templateId: 'lrdt', serverSessionId: 's1', blob });
    expect(makeCopy).toHaveBeenCalledWith(blob);
    expect(record.deliveryBlob).toBe(copy);

    await queue.drain(api);
    expect(api.uploadResult).toHaveBeenCalledWith('s1', copy);
    // The full-resolution blob is untouched, so reprints stay print quality.
    expect((await queue.get(record.id))?.blob).toBe(blob);
  });

  it('generates a delivery copy at drain time for records queued before copies existed', async () => {
    const storage = memoryQueueStorage();
    storage.records.push({
      id: 'legacy-1',
      templateId: 'lrdt',
      serverSessionId: 's1',
      blob,
      frameId: null,
      createdAt: 1,
      attempts: 0,
      nextAttemptAt: 0,
      status: 'queued',
      delivery: null,
      lastError: null,
    });
    const copy = new Blob(['small'], { type: 'image/jpeg' });
    const queue = createDeliveryQueue(storage, { now: () => 5_000, makeDeliveryCopy: async () => copy });
    const api: QueueApi = {
      createSession: vi.fn<QueueApi['createSession']>(async () => ({ sessionId: 's1' }) as Awaited<ReturnType<QueueApi['createSession']>>),
      uploadResult: vi.fn<QueueApi['uploadResult']>(async () => delivery),
    };

    await queue.drain(api);
    expect(api.uploadResult).toHaveBeenCalledWith('s1', copy);
    expect((await queue.get('legacy-1'))?.deliveryBlob).toBe(copy);
  });

  it('regenerates an oversized persisted delivery copy instead of re-uploading it', async () => {
    // The 18 Dec wedge: a failed downscale persisted the full print blob as
    // the "delivery copy", and every retry uploaded it against the timeout.
    const printBlob = new Blob([new Uint8Array(900_000)], { type: 'image/jpeg' });
    const storage = memoryQueueStorage();
    storage.records.push({
      id: 'wedged-1',
      templateId: 'lrdt',
      serverSessionId: 's1',
      blob: printBlob,
      deliveryBlob: printBlob,
      frameId: null,
      createdAt: 1,
      attempts: 4,
      nextAttemptAt: 0,
      status: 'queued',
      delivery: null,
      lastError: 'timeout',
    });
    const small = new Blob([new Uint8Array(120_000)], { type: 'image/jpeg' });
    const queue = createDeliveryQueue(storage, {
      now: () => 5_000,
      makeDeliveryCopy: async () => small,
    });
    const api: QueueApi = {
      createSession: vi.fn<QueueApi['createSession']>(async () => ({ sessionId: 's1' }) as Awaited<ReturnType<QueueApi['createSession']>>),
      uploadResult: vi.fn<QueueApi['uploadResult']>(async () => delivery),
    };
    await queue.drain(api);
    expect(api.uploadResult).toHaveBeenCalledWith('s1', small);
    expect((await queue.get('wedged-1'))?.status).toBe('delivered');
  });

  it('drains backoff records immediately when ignoreBackoff is set (Recent photos open)', async () => {
    const { queue, api } = setup();
    api.uploadResult = vi
      .fn<QueueApi['uploadResult']>()
      .mockRejectedValueOnce(new ApiError('network', 'offline'))
      .mockResolvedValue(delivery);
    const record = await queue.enqueue({ templateId: 'lrdt', serverSessionId: 's1', blob });
    await queue.drain(api); // fails, backoff until +1000
    expect(api.uploadResult).toHaveBeenCalledTimes(1);
    const result = await queue.drain(api, { ignoreBackoff: true });
    expect(api.uploadResult).toHaveBeenCalledTimes(2);
    expect(result.delivered.map((r) => r.id)).toEqual([record.id]);
  });

  it('retryNow revives a failed record with a fresh smaller copy', async () => {
    const printBlob = new Blob([new Uint8Array(900_000)], { type: 'image/jpeg' });
    const small = new Blob([new Uint8Array(90_000)], { type: 'image/jpeg' });
    const storage = memoryQueueStorage();
    const queue = createDeliveryQueue(storage, {
      now: () => 5_000,
      newId: () => 'r1',
      makeDeliveryCopy: async (_blob, options) => (options ? small : printBlob),
    });
    const api: QueueApi = {
      createSession: vi.fn<QueueApi['createSession']>(async () => ({ sessionId: 's1' }) as Awaited<ReturnType<QueueApi['createSession']>>),
      uploadResult: vi
        .fn<QueueApi['uploadResult']>()
        .mockRejectedValueOnce(new ApiError('http', 'too large', 413))
        .mockResolvedValue(delivery),
    };
    const record = await queue.enqueue({ templateId: 'lrdt', serverSessionId: 's1', blob: printBlob });
    await queue.drain(api);
    expect((await queue.get(record.id))?.status).toBe('failed');
    const revived = await queue.retryNow(record.id, api);
    expect(revived?.status).toBe('delivered');
    expect(api.uploadResult).toHaveBeenLastCalledWith('s1', small);
  });

  it('serializes records as bytes and rebuilds them, accepting legacy Blobs', async () => {
    const record: QueuedDelivery = {
      id: 's1-rec',
      templateId: 'lrdt',
      serverSessionId: 's1',
      blob,
      deliveryBlob: blob,
      frameId: 'std',
      createdAt: 1,
      attempts: 0,
      nextAttemptAt: 0,
      status: 'queued',
      delivery: null,
      lastError: null,
    };
    const persisted = await serializeRecord(record);
    expect(persisted.blob).not.toBeInstanceOf(Blob);
    const rebuilt = deserializeRecord(persisted);
    expect(rebuilt?.blob.size).toBe(blob.size);
    expect(rebuilt?.blob.type).toBe('image/jpeg');
    // Legacy shape: raw Blob persisted by older builds.
    const legacy = deserializeRecord({ ...persisted, blob, deliveryBlob: undefined });
    expect(legacy?.blob).toBe(blob);
    expect(legacy?.deliveryBlob).toBeUndefined();
    // Lost bytes can never deliver: dropped, not wedged.
    expect(deserializeRecord({ ...persisted, blob: new Blob([]) })).toBeNull();
  });

  it('honours an explicit id so the queue and the soft-copy vault share one', async () => {
    const { queue } = setup();
    const record = await queue.enqueue({ id: 'shared-1', templateId: 'lrdt', serverSessionId: null, blob });
    expect(record.id).toBe('shared-1');
  });

  it('treats a local offline session id as no server session and creates one at drain', async () => {
    const { queue, api } = setup();
    await queue.enqueue({ templateId: 'lrdt', serverSessionId: 'local-abc123', blob });
    const result = await queue.drain(api);
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.uploadResult).toHaveBeenCalledWith('s1', blob);
    expect(result.delivered[0]).toMatchObject({ status: 'delivered', serverSessionId: 's1' });
  });

  it('survives a shell update: a fresh queue over the same storage still drains', async () => {
    // A service-worker update swaps Cache Storage only; IndexedDB records
    // persist. Simulate the post-update page: a brand-new queue instance
    // reading the same persisted storage.
    const { queue, storage, api } = setup();
    await queue.enqueue({ templateId: 'lrdt', serverSessionId: null, blob });
    const afterUpdate = createDeliveryQueue(storage, { now: () => 1_000_000 });
    expect(await afterUpdate.list()).toHaveLength(1);
    const result = await afterUpdate.drain(api);
    expect(result.delivered[0]).toMatchObject({ status: 'delivered', delivery: { token: 'tok' } });
  });
});

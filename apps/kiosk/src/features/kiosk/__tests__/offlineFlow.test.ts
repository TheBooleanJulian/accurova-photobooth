import type { ComposeResult } from '@accurova/image-engine';
import type { BackgroundConfig, TemplateConfig } from '@accurova/template-engine';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../services/api';
import { createDeliveryQueue, memoryQueueStorage, type QueueApi } from '../../delivery/uploadQueue';
import type { LoadedFrame } from '../../frames/FrameEngine';
import { runPipeline } from '../../processing/pipeline';
import { isLocalSessionId } from '../../session/localSession';
import { createPhotoStore, memoryPhotoStorage } from '../../storage/photoStore';

/**
 * M2 acceptance, end to end with the network stubbed off:
 * compose on-device → vault save → delivery queued → (still offline:
 * nothing leaves the tablet) → reconnect → queue drains → QR token.
 * Print prep is covered by the print suites; the composed blob the
 * printer consumes is the same one vaulted and queued here.
 */

const template = { id: 'little-red-dot-tours' } as TemplateConfig;
const background = { id: 'marina-bay-sands' } as BackgroundConfig;
const frame = { config: { id: 'frame' } } as LoadedFrame;
const capture = new Blob(['capture'], { type: 'image/jpeg' });
const finalBlob = new Blob(['final-photo'], { type: 'image/jpeg' });
const drawable = { source: 'FG' as unknown as CanvasImageSource, width: 1080, height: 1920 };
const delivery = {
  sessionId: 's1',
  token: 'tok',
  imageUrl: '/api/download/tok',
  infoUrl: '/api/download/tok/info',
  width: 1080,
  height: 1920,
  expiresAt: '2026-12-19T00:00:00Z',
};

describe('offline guest flow (M2 acceptance)', () => {
  it('composes, vaults and queues with no network, then delivers on reconnect', async () => {
    const vault = createPhotoStore(memoryPhotoStorage(), {
      makeThumb: async () => new Blob(['thumb'], { type: 'image/jpeg' }),
    });
    const queueStorage = memoryQueueStorage();
    const queue = createDeliveryQueue(queueStorage, { now: () => 1_000_000 });
    const api = {
      createSession: vi.fn(async () => ({ sessionId: 's1' }) as never),
      uploadCapture: vi.fn(async () => ({}) as never),
      startProcessing: vi.fn(async () => ({}) as never),
      waitForJob: vi.fn(async () => ({}) as never),
      fetchForeground: vi.fn(async () => new Blob(['png'])),
      uploadResult: vi.fn(async () => ({}) as never),
    };

    // The same enqueue wiring the processing screen uses: vault + queue
    // under one shared id.
    const enqueueDelivery = async (input: {
      templateId: string;
      serverSessionId: string | null;
      blob: Blob;
      frameId: string | null;
    }) => {
      const id = 'photo-1';
      await vault.savePhoto({ id, templateId: input.templateId, frameId: input.frameId, photo: input.blob });
      const record = await queue.enqueue({ ...input, id });
      return { id: record.id };
    };

    const result = await runPipeline(
      { template, background, frame, capture },
      {
        api: api as never,
        decodeForeground: vi.fn(async () => drawable),
        render: vi.fn(async () => ({ blob: finalBlob, width: 1080, height: 1920, report: {} }) as ComposeResult),
        sleep: vi.fn(async () => undefined),
        segmentLocally: vi.fn(async () => ({ foreground: drawable, subjectBox: [0, 0, 10, 10] as [number, number, number, number] })),
        enqueueDelivery,
        online: false,
      },
    );

    // Offline: zero server calls, local session, photo ready to print.
    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.uploadCapture).not.toHaveBeenCalled();
    expect(api.uploadResult).not.toHaveBeenCalled();
    expect(isLocalSessionId(result.sessionId)).toBe(true);
    expect(result.final.blob).toBe(finalBlob);
    expect(result.delivery).toBeNull();

    // Vaulted: the soft copy is on the tablet whatever the network does.
    const vaulted = await vault.getPhoto('photo-1');
    expect(vaulted).not.toBeNull();
    expect(vaulted!.photo.size).toBe(finalBlob.size);

    // Queued, not delivered; a drain while still offline fails cleanly
    // and keeps the record for later.
    const offlineApi: QueueApi = {
      createSession: vi.fn(async () => {
        throw new ApiError('network', 'offline');
      }),
      uploadResult: vi.fn(async () => {
        throw new ApiError('network', 'offline');
      }),
    };
    const offlineDrain = await queue.drain(offlineApi);
    expect(offlineDrain).toMatchObject({ delivered: [], pending: 1 });
    expect((await queue.get('photo-1'))?.status).toBe('queued');

    // Reconnect: the queue creates the server session and delivers.
    const onlineApi: QueueApi = {
      createSession: vi.fn(async () => ({ sessionId: 's1' }) as Awaited<ReturnType<QueueApi['createSession']>>),
      uploadResult: vi.fn(async () => delivery),
    };
    const reconnected = await queue.drain(onlineApi, { ignoreBackoff: true });
    expect(reconnected.pending).toBe(0);
    expect(reconnected.delivered[0]).toMatchObject({
      id: 'photo-1',
      status: 'delivered',
      serverSessionId: 's1',
      delivery: { token: 'tok' },
    });
    // The print-resolution blob is still local for reprints.
    expect((await queue.getByToken('tok'))?.blob.size).toBe(finalBlob.size);
  });
});

import type { ComposeResult } from '@accurova/image-engine';
import type { BackgroundConfig, TemplateConfig } from '@accurova/template-engine';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, SESSION_CREATE_TIMEOUT_MS } from '../../../services/api';
import type { LoadedFrame } from '../../frames/FrameEngine';
import { isLocalSessionId } from '../../session/localSession';
import { runPipeline, type PipelineDeps } from '../pipeline';

/**
 * M2 offline robustness: with no network the pipeline must make zero
 * server calls, run under a local session id, compose on-device (or raw
 * fallback on the server build), and hand delivery to the queue with no
 * server session attached.
 */

const template = { id: 'little-red-dot-tours' } as TemplateConfig;
const background = { id: 'marina-bay-sands' } as BackgroundConfig;
const frame = { config: { id: 'frame' } } as LoadedFrame;
const capture = new Blob(['original'], { type: 'image/jpeg' });
const finalBlob = new Blob(['final'], { type: 'image/jpeg' });
const drawable = { source: 'FG' as unknown as CanvasImageSource, width: 1080, height: 1920 };
const input = { template, background, frame, capture };

function setup() {
  const api = {
    createSession: vi.fn(async () => ({ sessionId: 's1' }) as never),
    uploadCapture: vi.fn(async () => ({}) as never),
    startProcessing: vi.fn(async () => ({}) as never),
    waitForJob: vi.fn(async () => ({}) as never),
    fetchForeground: vi.fn(async () => new Blob(['png'])),
    uploadResult: vi.fn(async () => ({}) as never),
  };
  const enqueueDelivery = vi.fn(async () => ({ id: 'q1' }));
  const deps: PipelineDeps = {
    api: api as unknown as PipelineDeps['api'],
    decodeForeground: vi.fn(async () => drawable),
    render: vi.fn(async () => ({ blob: finalBlob, width: 1080, height: 1920, report: {} }) as ComposeResult),
    sleep: vi.fn(async () => undefined),
    enqueueDelivery,
  };
  return { api, deps, enqueueDelivery };
}

const segmentLocally = vi.fn(async () => ({ foreground: drawable, subjectBox: [0, 0, 10, 10] as [number, number, number, number] }));

describe('runPipeline fully offline (M2)', () => {
  it('on-device: makes no server call, uses a local session id, queues delivery', async () => {
    const { api, deps, enqueueDelivery } = setup();
    const onSession = vi.fn();
    const result = await runPipeline(
      { ...input, onSession },
      { ...deps, segmentLocally, online: false },
    );
    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.uploadCapture).not.toHaveBeenCalled();
    expect(api.uploadResult).not.toHaveBeenCalled();
    expect(isLocalSessionId(result.sessionId)).toBe(true);
    expect(onSession).toHaveBeenCalledWith(result.sessionId);
    expect(enqueueDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ serverSessionId: null, blob: finalBlob }),
    );
    expect(result.localDeliveryId).toBe('q1');
    expect(result.delivery).toBeNull();
    expect(result.fallbackRef).toBeNull();
  });

  it('on-device: reuses a local session id carried over a reload', async () => {
    const { deps } = setup();
    const result = await runPipeline(
      { ...input, sessionId: 'local-abc123' },
      { ...deps, segmentLocally, online: false },
    );
    expect(result.sessionId).toBe('local-abc123');
  });

  it('on-device: a dead uplink falls back to a local id after one short session attempt', async () => {
    const { api, deps, enqueueDelivery } = setup();
    api.createSession.mockRejectedValue(new ApiError('network', 'offline'));
    const result = await runPipeline(input, { ...deps, segmentLocally, online: true });
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.createSession).toHaveBeenCalledWith('little-red-dot-tours', SESSION_CREATE_TIMEOUT_MS);
    expect(isLocalSessionId(result.sessionId)).toBe(true);
    expect(enqueueDelivery).toHaveBeenCalledWith(expect.objectContaining({ serverSessionId: null }));
  });

  it('on-device: a local id from a reload is upgraded to a server session when online', async () => {
    const { api, deps } = setup();
    const result = await runPipeline(
      { ...input, sessionId: 'local-abc123' },
      { ...deps, segmentLocally, online: true },
    );
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(result.sessionId).toBe('s1');
  });

  it('server build: offline skips the server entirely and composes the raw capture', async () => {
    const { api, deps, enqueueDelivery } = setup();
    const result = await runPipeline(input, { ...deps, online: false });
    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.uploadCapture).not.toHaveBeenCalled();
    expect(api.startProcessing).not.toHaveBeenCalled();
    expect(isLocalSessionId(result.sessionId)).toBe(true);
    expect(result.fallbackRef).toBe('NETWORK');
    expect(enqueueDelivery).toHaveBeenCalledWith(expect.objectContaining({ serverSessionId: null }));
    expect(result.localDeliveryId).toBe('q1');
  });

  it('server build: a carried server session is kept for delivery while offline', async () => {
    const { deps, enqueueDelivery } = setup();
    const result = await runPipeline({ ...input, sessionId: 's9' }, { ...deps, online: false });
    expect(result.sessionId).toBe('s9');
    expect(enqueueDelivery).toHaveBeenCalledWith(expect.objectContaining({ serverSessionId: 's9' }));
  });
});

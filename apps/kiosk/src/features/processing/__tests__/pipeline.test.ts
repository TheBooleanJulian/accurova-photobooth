import type { ComposeResult } from '@accurova/image-engine';
import type { DeliveryResult, JobView } from '@accurova/shared-types';
import type { BackgroundConfig, TemplateConfig } from '@accurova/template-engine';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../services/api';
import type { LoadedFrame } from '../../frames/FrameEngine';
import { runPipeline, type PipelineDeps, type PipelineStep } from '../pipeline';

const template = { id: 'little-red-dot-tours' } as TemplateConfig;
const background = { id: 'marina-bay-sands' } as BackgroundConfig;
const frame = { config: { id: 'frame' } } as LoadedFrame;
const capture = new Blob(['original'], { type: 'image/jpeg' });
const finalBlob = new Blob(['final'], { type: 'image/jpeg' });

const job: JobView = {
  jobId: 'j1',
  sessionId: 's1',
  status: 'done',
  error: null,
  attempts: 1,
  provider: 'mock',
  width: 1080,
  height: 1920,
  subjectBox: [10, 20, 300, 400],
  foregroundUrl: '/api/process/j1/foreground',
};
const delivery = { sessionId: 's1', token: 'tok', expiresAt: '2026-11-13T00:00:00Z' } as DeliveryResult;

function setup(over: Partial<PipelineDeps['api']> = {}) {
  const api = {
    createSession: vi.fn(async () => ({ sessionId: 's1' }) as never),
    uploadCapture: vi.fn(async () => ({}) as never),
    startProcessing: vi.fn(async () => ({ ...job, status: 'queued' }) as JobView),
    waitForJob: vi.fn(async () => job),
    fetchForeground: vi.fn(async () => new Blob(['png'])),
    uploadResult: vi.fn(async () => delivery),
    ...over,
  };
  const deps: PipelineDeps = {
    api,
    decodeForeground: vi.fn(async () => ({ source: 'FG' as unknown as CanvasImageSource, width: 1080, height: 1920 })),
    render: vi.fn(async () => ({ blob: finalBlob, width: 1080, height: 1920, report: {} }) as ComposeResult),
    sleep: vi.fn(async () => undefined),
  };
  return { api, deps };
}
const input = { template, background, frame, capture };
const network = () => new ApiError('network', 'offline');
const http = (status: number) => new ApiError('http', `status ${status}`, status);

describe('runPipeline (simulated services)', () => {
  it('runs session → upload → segment → compose → deliver and reports progress', async () => {
    const { api, deps } = setup();
    const steps: PipelineStep[] = [];
    const ids: string[] = [];
    const result = await runPipeline(
      { ...input, onProgress: (s) => steps.push(s), onSession: (id) => ids.push(id), onJob: (id) => ids.push(id) },
      deps,
    );
    expect(steps).toEqual(['session', 'upload', 'segment', 'compose', 'deliver']);
    expect(ids).toEqual(['s1', 'j1']);
    expect(api.uploadCapture).toHaveBeenCalledWith('s1', capture); // no decoder in tests: the original crosses
    expect(deps.render).toHaveBeenCalledWith(expect.objectContaining({ template, background, frame, subjectBox: job.subjectBox }));
    expect(api.uploadResult).toHaveBeenCalledWith('s1', finalBlob);
    expect(result).toMatchObject({ sessionId: 's1', delivery, job });
  });

  it('uploads the downscaled copy, not the full-resolution capture', async () => {
    const { api, deps } = setup();
    const uploadCopy = new Blob(['smaller'], { type: 'image/jpeg' });
    deps.makeUploadCopy = vi.fn(async () => uploadCopy);
    await runPipeline(input, deps);
    expect(deps.makeUploadCopy).toHaveBeenCalledWith(capture);
    expect(api.uploadCapture).toHaveBeenCalledWith('s1', uploadCopy);
  });

  it('reuses a session from before a reload', async () => {
    const { api, deps } = setup();
    await runPipeline({ ...input, sessionId: 'old' }, deps);
    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.uploadCapture).toHaveBeenCalledWith('old', capture);
  });

  it('starts a new session once if the carried-over one has expired', async () => {
    const uploadCapture = vi.fn().mockRejectedValueOnce(http(404)).mockResolvedValue({});
    const { api, deps } = setup({ uploadCapture });
    const onSession = vi.fn();
    const result = await runPipeline({ ...input, sessionId: 'expired', onSession }, deps);
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(onSession).toHaveBeenCalledWith('s1');
    expect(result.sessionId).toBe('s1');
  });

  it('retries transient failures with backoff, then succeeds', async () => {
    const uploadResult = vi.fn().mockRejectedValueOnce(network()).mockRejectedValueOnce(http(502)).mockResolvedValue(delivery);
    const { deps } = setup({ uploadResult });
    await runPipeline(input, deps);
    expect(uploadResult).toHaveBeenCalledTimes(3);
    expect((deps.sleep as ReturnType<typeof vi.fn>).mock.calls).toEqual([[500], [1000]]);
  });

  it('falls back to the raw photo when the network never answers', async () => {
    const { deps } = setup({ createSession: vi.fn().mockRejectedValue(network()) });
    const result = await runPipeline(input, { ...deps, attempts: 2 });
    expect(deps.api.createSession).toHaveBeenCalledTimes(2);
    expect(result.fallbackRef).toBe('NETWORK');
    expect(result.final.blob).toBe(finalBlob);
    // No session ever existed and no queue is wired: warn, do not dead-end.
    expect(result.delivery).toBeNull();
    expect(result.localDeliveryId).toBeNull();
    expect(result.storageRef).toBe('NOT_CONFIGURED');
  });

  it.each([
    ['no person found', new ApiError('job-failed', 'x', undefined, 'no-subject'), 'NO_SUBJECT'],
    ['job timed out on the server', new ApiError('job-failed', 'x', undefined, 'timeout'), 'SEG_TIMEOUT'],
    ['provider failed', new ApiError('job-failed', 'x', undefined, 'provider-error'), 'SEG_FAILED'],
  ] as const)('falls back to the raw photo when server segmentation fails: %s', async (_name, failure, ref) => {
    const { deps } = setup({ waitForJob: vi.fn().mockRejectedValue(failure) });
    const result = await runPipeline(input, deps);
    expect(result.fallbackRef).toBe(ref);
    expect(result.final.blob).toBe(finalBlob);
    expect(deps.render).toHaveBeenCalledWith(expect.objectContaining({ shots: [expect.objectContaining({ rawPhoto: expect.anything() })] }));
  });

  it('falls back to the raw photo on a kiosk-side wait timeout, ref TIMEOUT', async () => {
    const { deps } = setup({ waitForJob: vi.fn().mockRejectedValue(new ApiError('timeout', 'x')) });
    const result = await runPipeline(input, deps);
    expect(result.fallbackRef).toBe('TIMEOUT');
    expect(result.final.blob).toBe(finalBlob);
  });

  it('falls back to the raw photo when the service is unconfigured, and reports a rejected image as a retake', async () => {
    const unconfigured = setup({ startProcessing: vi.fn().mockRejectedValue(http(503)) });
    const fallback = await runPipeline(input, unconfigured.deps);
    expect(fallback.fallbackRef).toBe('NOT_CONFIGURED');
    expect(fallback.final.blob).toBe(finalBlob);
    expect(unconfigured.api.startProcessing).toHaveBeenCalledTimes(1); // 503 is not retried

    const rejected = setup({ uploadCapture: vi.fn().mockRejectedValue(http(415)) });
    await expect(runPipeline(input, rejected.deps)).rejects.toMatchObject({
      step: 'upload',
      sessionError: { retake: true, retryable: false },
    });
  });

  it('reports compositing and delivery failures against the right step', async () => {
    const compose = setup();
    compose.deps.render = vi.fn().mockRejectedValue(new Error('canvas lost'));
    await expect(runPipeline(input, compose.deps)).rejects.toMatchObject({ step: 'compose', sessionError: { code: 'processing', retryable: true } });
    expect(compose.api.uploadResult).not.toHaveBeenCalled();

    const deliver = setup({ uploadResult: vi.fn().mockRejectedValue(http(500)) });
    await expect(runPipeline(input, { ...deliver.deps, attempts: 1 })).rejects.toMatchObject({ step: 'deliver', sessionError: { code: 'delivery', retryable: true } });
  });

  it('stops quietly when the session is cancelled', async () => {
    const controller = new AbortController();
    const { api, deps } = setup({
      uploadCapture: vi.fn(async () => {
        controller.abort();
        return {} as never;
      }),
    });
    const error = await runPipeline({ ...input, signal: controller.signal }, deps).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('aborted');
    expect(api.startProcessing).not.toHaveBeenCalled();
  });
});

describe('runPipeline with queued delivery (offline printing)', () => {
  const segmentLocally = vi.fn(async () => ({
    foreground: { source: 'FG' as unknown as CanvasImageSource, width: 1080, height: 1920 },
    subjectBox: [10, 20, 300, 400] as [number, number, number, number],
  }));

  it('composes and queues delivery with no network at all', async () => {
    const { api, deps } = setup({ createSession: vi.fn().mockRejectedValue(network()) });
    const enqueueDelivery = vi.fn(async () => ({ id: 'local-1' }));
    const steps: PipelineStep[] = [];
    const result = await runPipeline(
      { ...input, onProgress: (s) => steps.push(s) },
      { ...deps, segmentLocally, enqueueDelivery },
    );
    expect(steps).toEqual(['session', 'segment', 'compose', 'deliver']);
    // M2: the offline session runs under a local id (never sent to the
    // API); the queue still receives no server session.
    expect(result.sessionId).toMatch(/^local-/);
    expect(result).toMatchObject({ delivery: null, localDeliveryId: 'local-1' });
    expect(result.final.blob).toBe(finalBlob);
    expect(enqueueDelivery).toHaveBeenCalledWith({
      templateId: 'little-red-dot-tours',
      serverSessionId: null,
      blob: finalBlob,
      frameId: 'frame',
    });
    expect(api.uploadResult).not.toHaveBeenCalled();
    expect(api.createSession).toHaveBeenCalledTimes(1); // one best-effort try; the queue retries later
  });

  it('queues with the server session when the booth is online', async () => {
    const { api, deps } = setup();
    const enqueueDelivery = vi.fn(async () => ({ id: 'local-2' }));
    const result = await runPipeline(input, { ...deps, segmentLocally, enqueueDelivery });
    expect(result).toMatchObject({ sessionId: 's1', delivery: null, localDeliveryId: 'local-2' });
    expect(enqueueDelivery).toHaveBeenCalledWith(expect.objectContaining({ serverSessionId: 's1', blob: finalBlob }));
    expect(api.uploadResult).not.toHaveBeenCalled();
  });

  it('queues instead of uploading inline on the server-segmentation path too', async () => {
    const { api, deps } = setup();
    const enqueueDelivery = vi.fn(async () => ({ id: 'local-3' }));
    const result = await runPipeline(input, { ...deps, enqueueDelivery });
    expect(result).toMatchObject({ sessionId: 's1', delivery: null, localDeliveryId: 'local-3' });
    expect(api.uploadResult).not.toHaveBeenCalled();
  });

  it('still shows the photo when it cannot be persisted, flagging STORAGE_FAILED', async () => {
    const { deps } = setup();
    const enqueueDelivery = vi.fn().mockRejectedValue(new Error('storage full'));
    const result = await runPipeline(input, { ...deps, segmentLocally, enqueueDelivery });
    expect(result.final.blob).toBe(finalBlob);
    expect(result.localDeliveryId).toBeNull();
    expect(result.storageRef).toBe('STORAGE_FAILED');
  });

  it('queues the raw-photo fallback when the upload step loses the network', async () => {
    const { deps } = setup({ uploadCapture: vi.fn().mockRejectedValue(network()) });
    const enqueueDelivery = vi.fn(async () => ({ id: 'local-net' }));
    const result = await runPipeline(input, { ...deps, enqueueDelivery });
    expect(result.fallbackRef).toBe('NETWORK');
    expect(result.localDeliveryId).toBe('local-net');
    expect(enqueueDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ serverSessionId: 's1', blob: finalBlob }),
    );
  });
});

describe('runPipeline raw-photo fallback (segmentation failure)', () => {
  const cutout = {
    foreground: { source: 'FG' as unknown as CanvasImageSource, width: 1080, height: 1920 },
    subjectBox: [10, 20, 300, 400] as [number, number, number, number],
  };
  const rawDrawable = { source: 'RAW' as unknown as CanvasImageSource, width: 1080, height: 1920 };

  it('composes the raw capture when on-device segmentation throws', async () => {
    const { deps } = setup();
    const enqueueDelivery = vi.fn(async () => ({ id: 'local-fb' }));
    const result = await runPipeline(input, {
      ...deps,
      decodeForeground: vi.fn(async () => rawDrawable),
      segmentLocally: vi.fn().mockRejectedValue(new Error('GPU delegate crashed')),
      enqueueDelivery,
    });
    expect(result.fallbackRef).toBe('SEG_FAILED');
    expect(result.final.blob).toBe(finalBlob);
    expect(result.localDeliveryId).toBe('local-fb');
    // The render got the raw photo, not a cut-out.
    expect(deps.render).toHaveBeenCalledWith(
      expect.objectContaining({ rawPhoto: rawDrawable, shots: [{ rawPhoto: rawDrawable }] }),
    );
    expect(enqueueDelivery).toHaveBeenCalledWith(expect.objectContaining({ blob: finalBlob }));
  });

  it('falls back with SEG_TIMEOUT when segmentation stalls past its budget', async () => {
    const { deps } = setup();
    const result = await runPipeline(input, {
      ...deps,
      decodeForeground: vi.fn(async () => rawDrawable),
      segmentLocally: vi.fn(() => new Promise<never>(() => undefined)),
      segmentTimeoutMs: 5,
      enqueueDelivery: vi.fn(async () => ({ id: 'local-fb' })),
    });
    expect(result.fallbackRef).toBe('SEG_TIMEOUT');
    expect(result.final.blob).toBe(finalBlob);
  });

  it('falls back with NO_SUBJECT instead of a retake dead-end', async () => {
    const { deps } = setup();
    const result = await runPipeline(input, {
      ...deps,
      decodeForeground: vi.fn(async () => rawDrawable),
      segmentLocally: vi
        .fn()
        .mockRejectedValue(new ApiError('job-failed', 'Nobody was found in the photo.', undefined, 'no-subject')),
      enqueueDelivery: vi.fn(async () => ({ id: 'local-fb' })),
    });
    expect(result.fallbackRef).toBe('NO_SUBJECT');
    expect(result.final.blob).toBe(finalBlob);
  });

  it('falls back per shot: one failed strip shot keeps the other cut-outs', async () => {
    const { deps } = setup();
    const shot2 = new Blob(['shot2'], { type: 'image/jpeg' });
    const segment = vi
      .fn()
      .mockResolvedValueOnce(cutout)
      .mockRejectedValueOnce(new Error('mask exploded'));
    const result = await runPipeline(
      { ...input, captures: [capture, shot2] },
      {
        ...deps,
        decodeForeground: vi.fn(async () => rawDrawable),
        segmentLocally: segment,
        enqueueDelivery: vi.fn(async () => ({ id: 'local-fb' })),
      },
    );
    expect(result.fallbackRef).toBe('SEG_FAILED');
    expect(deps.render).toHaveBeenCalledWith(
      expect.objectContaining({
        shots: [
          expect.objectContaining({ foreground: cutout.foreground, subjectBox: cutout.subjectBox }),
          { rawPhoto: rawDrawable },
        ],
      }),
    );
  });

  it('retries compose once, then falls back to raw photos when composing cut-outs keeps failing', async () => {
    const { deps } = setup();
    const render = vi
      .fn()
      .mockRejectedValueOnce(new Error('canvas lost'))
      .mockRejectedValueOnce(new Error('canvas lost again'))
      .mockResolvedValue({ blob: finalBlob, width: 1080, height: 1920, report: {} } as ComposeResult);
    const result = await runPipeline(input, {
      ...deps,
      decodeForeground: vi.fn(async () => rawDrawable),
      segmentLocally: vi.fn(async () => cutout),
      render,
      enqueueDelivery: vi.fn(async () => ({ id: 'local-fb' })),
    });
    expect(result.fallbackRef).toBe('COMPOSE_FAILED');
    expect(render).toHaveBeenCalledTimes(3);
    expect(render.mock.calls[2]![0]).toMatchObject({ shots: [{ rawPhoto: rawDrawable }] });
  });

  it('falls back on the server path when the segmentation job fails', async () => {
    const { api, deps } = setup({
      waitForJob: vi
        .fn()
        .mockRejectedValue(new ApiError('job-failed', 'Nobody was found in the photo.', undefined, 'no-subject')),
    });
    const result = await runPipeline(input, {
      ...deps,
      decodeForeground: vi.fn(async () => rawDrawable),
    });
    expect(result.fallbackRef).toBe('NO_SUBJECT');
    expect(result.sessionId).toBe('s1');
    expect(api.uploadResult).toHaveBeenCalledWith('s1', finalBlob);
  });

  it('carries a guest-safe ref on failures that still reach the error screen', async () => {
    const { deps } = setup();
    deps.render = vi.fn().mockRejectedValue(new Error('canvas lost'));
    await expect(
      runPipeline(input, {
        ...deps,
        decodeForeground: vi.fn(async () => rawDrawable),
        segmentLocally: vi.fn().mockRejectedValue(new Error('model gone')),
      }),
    ).rejects.toMatchObject({ step: 'compose', sessionError: { ref: 'COMPOSE_FAILED', retryable: true } });
  });
});

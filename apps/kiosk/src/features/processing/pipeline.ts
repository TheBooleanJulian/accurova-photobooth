import type { ComposeResult, Drawable } from '@accurova/image-engine';
import type { DeliveryResult, JobView } from '@accurova/shared-types';
import type { BackgroundConfig, TemplateConfig } from '@accurova/template-engine';
import { ApiError, SESSION_CREATE_TIMEOUT_MS, type PhotoboothApi } from '../../services/api';
import type { CompositeRequest } from '../compositing/Compositor';
import { makeDeliveryCopy } from '../delivery/deliveryCopy';
import type { LoadedFrame } from '../frames/FrameEngine';
import { isLocalSessionId, newLocalSessionId, serverSessionId } from '../session/localSession';
import type { SessionError } from '../session/sessionMachine';
import { makeUploadCopy } from './uploadCopy';

export type PipelineStep = 'session' | 'upload' | 'segment' | 'compose' | 'deliver';

export class PipelineError extends Error {
  constructor(
    readonly step: PipelineStep,
    /** Ready to hand to the session machine as a FAILED event. */
    readonly sessionError: SessionError,
    message: string,
  ) {
    super(message);
    this.name = 'PipelineError';
  }
}

export interface PipelineInput {
  template: TemplateConfig;
  background: BackgroundConfig;
  frame: LoadedFrame;
  /** The original capture; a downscaled copy is what crosses the network. */
  capture: Blob;
  /** Every shot of a photo strip, in window order (on-device processing only). */
  captures?: Blob[];
  /** The backdrop of each shot, same order as `captures`. Defaults to `background`. */
  backgrounds?: BackgroundConfig[];
  /** Reuse a server session from before a reload, if there is one. */
  sessionId?: string | null;
  signal?: AbortSignal;
  onProgress?: (step: PipelineStep) => void;
  onSession?: (sessionId: string) => void;
  onJob?: (jobId: string) => void;
}

export interface PipelineResult {
  /** Server session id, or a `local-…` id when the booth composed offline (the queue creates the server session at drain). */
  sessionId: string | null;
  /** The download token, when delivery already completed. Null while queued. */
  delivery: DeliveryResult | null;
  /** Local queue id for the pending delivery, or null when delivered inline. */
  localDeliveryId: string | null;
  final: ComposeResult;
  job: JobView;
  /**
   * Set when background removal failed and the photo was composed from the
   * raw capture instead (guest-safe code, e.g. SEG_TIMEOUT). Null on the
   * normal path.
   */
  fallbackRef: string | null;
  /**
   * Set when the finished photo could not be persisted to the offline
   * queue/vault (e.g. STORAGE_FAILED): the result still shows from memory,
   * but the guest must be told to save the soft copy now.
   */
  storageRef: string | null;
}

type Api = Pick<
  PhotoboothApi,
  'createSession' | 'uploadCapture' | 'startProcessing' | 'waitForJob' | 'fetchForeground' | 'uploadResult'
>;

export interface PipelineDeps {
  api: Api;
  /** Decodes the RGBA foreground into something a canvas can draw. */
  decodeForeground: (image: Blob) => Promise<Drawable<CanvasImageSource>>;
  render: (request: CompositeRequest) => Promise<ComposeResult>;
  /**
   * Downscales the capture before the server upload (see uploadCopy).
   * Defaults to makeUploadCopy; tests inject identity or a stub.
   */
  makeUploadCopy?: (capture: Blob) => Promise<Blob>;
  /** Attempts per network step before giving up (default 3). */
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for segmentation before failing (default 90 s). */
  jobTimeoutMs?: number;
  /** How long on-device segmentation may take before the raw-photo fallback (default 30 s). */
  segmentTimeoutMs?: number;
  /**
   * Background removal on the device. When given, the original is not uploaded
   * and no server job runs: session → segment (device) → compose → deliver.
   */
  segmentLocally?: (capture: Blob) => Promise<{ foreground: Drawable<CanvasImageSource>; subjectBox: [number, number, number, number] }>;
  /**
   * Persists the finished photograph and queues its delivery (see
   * delivery/uploadQueue). When given, composing is the end of the pipeline:
   * the result screen and printing work from the local photo immediately,
   * and the download token arrives whenever the queue drains. When omitted,
   * delivery happens inline and gates the result, as before.
   */
  enqueueDelivery?: (input: {
    templateId: string;
    serverSessionId: string | null;
    blob: Blob;
    frameId: string | null;
  }) => Promise<{ id: string }>;
  /**
   * Whether the booth may reach the server at all (see kiosk/connectivity).
   * False means fully offline: no server call is attempted — the session
   * gets a local id, segmentation/compose run on-device (or raw-photo
   * fallback on the server-segmentation build), and delivery queues.
   * Defaults to true.
   */
  online?: boolean;
}

/** On-device segmentation exceeded its budget; the raw-photo fallback takes over. */
export class SegmentTimeoutError extends Error {
  constructor() {
    super('On-device segmentation timed out');
    this.name = 'SegmentTimeoutError';
  }
}

/** Guest-safe diagnostic code for a segmentation failure. */
export function segmentRef(error: unknown): string {
  if (error instanceof SegmentTimeoutError) return 'SEG_TIMEOUT';
  if (error instanceof ApiError && error.jobError === 'no-subject') return 'NO_SUBJECT';
  if (error instanceof ApiError && (error.jobError === 'timeout' || error.code === 'timeout')) return 'SEG_TIMEOUT';
  return 'SEG_FAILED';
}

/** Guest-safe diagnostic code for any pipeline failure, by step and cause. */
export function failureRef(error: unknown, step: PipelineStep): string {
  if (step === 'segment') return segmentRef(error);
  if (error instanceof ApiError) {
    if (error.code === 'network') return 'NETWORK';
    if (error.code === 'timeout') return 'TIMEOUT';
    if (error.code === 'not-configured' || error.status === 503) return 'NOT_CONFIGURED';
    if (error.status === 413 || error.status === 415) return 'IMAGE_REFUSED';
  }
  // Canvas/bitmap decode trouble on a memory-tight tablet.
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) return 'DECODE_FAILED';
  switch (step) {
    case 'session':
      return 'SESSION_FAILED';
    case 'upload':
      return 'UPLOAD_FAILED';
    case 'compose':
      return 'COMPOSE_FAILED';
    case 'deliver':
      return 'STORAGE_FAILED';
  }
}

/**
 * Session error for a failure that escaped the pipeline's own wrapping
 * (a throw in a callback, a decode DOMException, a storage refusal).
 * Keeps refs distinct — NETWORK, TIMEOUT, DECODE_FAILED, STORAGE_FAILED —
 * instead of collapsing everything to UNEXPECTED.
 */
export function fallbackSessionError(error: unknown): SessionError {
  const shaped = error as { sessionError?: SessionError } | null;
  if (error instanceof PipelineError) return error.sessionError;
  if (shaped?.sessionError) return shaped.sessionError;
  if (error instanceof ApiError) return toSessionError(error, 'segment');
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return { code: 'processing', retryable: true, retake: false, ref: 'DECODE_FAILED' };
  }
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'QuotaExceededError' || name === 'PhotoStoreError') {
    return { code: 'delivery', retryable: true, retake: false, ref: 'STORAGE_FAILED' };
  }
  return { code: 'processing', retryable: true, retake: false, ref: 'UNEXPECTED' };
}

function toSessionError(error: unknown, step: PipelineStep): SessionError {
  const ref = failureRef(error, step);
  if (error instanceof ApiError) {
    if (error.code === 'job-failed') {
      return error.jobError === 'no-subject'
        ? { code: 'no-subject', retryable: false, retake: true, ref }
        : { code: error.jobError === 'timeout' ? 'timeout' : 'processing', retryable: true, retake: false, ref };
    }
    if (error.code === 'timeout') return { code: 'timeout', retryable: true, retake: false, ref };
    if (error.code === 'network') return { code: 'network', retryable: true, retake: false, ref };
    if (error.code === 'not-configured' || error.status === 503) {
      return { code: 'not-configured', retryable: false, retake: false, ref };
    }
    // The server refused the image itself (not a JPEG, too large): another attempt needs a new photo.
    if (step === 'upload' && (error.status === 413 || error.status === 415)) {
      return { code: 'processing', retryable: false, retake: true, ref };
    }
    if (error.status === 409) return { code: 'processing', retryable: false, retake: true, ref };
  }
  return { code: step === 'deliver' ? 'delivery' : 'processing', retryable: true, retake: false, ref };
}

const transient = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === 'network' ||
    error.code === 'timeout' ||
    (error.status !== undefined && error.status >= 500 && error.status !== 503));
const sessionGone = (error: unknown) => error instanceof ApiError && error.status === 404;

/**
 * Turns a confirmed capture into a finished photograph:
 *
 *   session → upload original → segment (server) → compose (canvas) → deliver
 *
 * With on-device segmentation the session step is best-effort and delivery is
 * queued: a booth with no network still composes and prints, and the download
 * link follows when the queue drains. Every server step is idempotent, so
 * transient failures are retried here and the whole pipeline can simply be
 * run again after a reload. Failures come back as a PipelineError that
 * already says whether to retry or retake.
 */
export async function runPipeline(input: PipelineInput, deps: PipelineDeps): Promise<PipelineResult> {
  const attempts = deps.attempts ?? 3;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let step: PipelineStep = 'session';

  const checkAborted = () => {
    if (input.signal?.aborted) throw new ApiError('aborted', 'The session was cancelled.');
  };
  const enter = (next: PipelineStep) => {
    checkAborted();
    step = next;
    input.onProgress?.(next);
  };
  const retrying = async <T>(work: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        if (!transient(error) || attempt >= attempts) throw error;
        await sleep(500 * 2 ** (attempt - 1));
        checkAborted();
      }
    }
  };

  /**
   * The end of the pipeline. With a queue, the photo is persisted and the
   * pipeline is done — printing never waits for the network. Without one,
   * the upload happens inline, as before.
   */
  const deliverFinal = async (
    sessionId: string | null,
    final: ComposeResult,
  ): Promise<{ delivery: DeliveryResult | null; localDeliveryId: string | null; storageRef: string | null }> => {
    enter('deliver');
    // A local (offline) session id is never sent to the API: the queue
    // creates a real server session when it drains.
    const serverSession = serverSessionId(sessionId);
    if (deps.enqueueDelivery) {
      try {
        const { id } = await deps.enqueueDelivery({
          templateId: input.template.id,
          serverSessionId: serverSession,
          blob: final.blob,
          frameId: input.frame.config.id,
        });
        return { delivery: null, localDeliveryId: id, storageRef: null };
      } catch (error) {
        // The photo is composed and printable from memory; persistence
        // failing (quota, IndexedDB trouble) must not dead-end the guest.
        // The result screen shows a save-now warning instead.
        if (error instanceof ApiError && error.code === 'aborted') throw error;
        return { delivery: null, localDeliveryId: null, storageRef: failureRef(error, 'deliver') };
      }
    }
    if (!serverSession) {
      // No server session and no queue (offline compose before any session
      // existed): the photo still shows and prints; the result screen
      // warns the guest to save the soft copy now.
      return { delivery: null, localDeliveryId: null, storageRef: 'NOT_CONFIGURED' };
    }
    // Upload the downscaled delivery copy; the print-resolution blob never
    // needs to cross the venue WiFi (see delivery/deliveryCopy).
    const upload = await makeDeliveryCopy(final.blob);
    const delivery = await retrying(() => deps.api.uploadResult(serverSession, upload));
    return { delivery, localDeliveryId: null, storageRef: null };
  };

  /** Races on-device segmentation against its budget; a stall becomes SEG_TIMEOUT. */
  const segmentWithTimeout = async (shot: Blob) => {
    const budget = deps.segmentTimeoutMs ?? 30_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        deps.segmentLocally!(shot),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new SegmentTimeoutError()), budget);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  type Cut = { foreground: Drawable<CanvasImageSource>; subjectBox: [number, number, number, number] };
  type ShotCut = Cut | { rawPhoto: Drawable<CanvasImageSource> };

  /** Decodes every capture as a raw-photo shot (the no-background-removal fallback). */
  const rawShots = async (): Promise<ShotCut[]> => {
    const shots: ShotCut[] = [];
    for (const shot of input.captures?.length ? input.captures : [input.capture]) {
      shots.push({ rawPhoto: await deps.decodeForeground(shot) });
    }
    return shots;
  };

  /**
   * Composes the shots. If composing the cut-outs fails (canvas or asset
   * trouble), retries once with every shot as its raw photo, so the guest
   * still reaches the result screen. Returns the fallback ref when used.
   */
  const renderShots = async (
    cuts: ShotCut[],
    fallbackRef: string | null,
  ): Promise<{ final: ComposeResult; fallbackRef: string | null }> => {
    const render = (shots: ShotCut[]) => {
      const first = shots[0]!;
      return deps.render({
        template: input.template,
        background: input.background,
        frame: input.frame,
        foreground: 'foreground' in first ? first.foreground : undefined,
        subjectBox: 'foreground' in first ? first.subjectBox : undefined,
        rawPhoto: 'rawPhoto' in first ? first.rawPhoto : undefined,
        shots:
          shots.length > 1 || shots.some((s) => 'rawPhoto' in s)
            ? shots.map((s, i) =>
                'rawPhoto' in s
                  ? { rawPhoto: s.rawPhoto }
                  : { foreground: s.foreground, subjectBox: s.subjectBox, background: input.backgrounds?.[i] },
              )
            : undefined,
      });
    };
    // Canvas trouble on a memory-tight tablet is often transient (a decode
    // or encode that failed under pressure succeeds a moment later), so each
    // render gets one retry before the raw-photo fallback takes over.
    const renderRetried = async (shots: ShotCut[]): Promise<ComposeResult> => {
      try {
        return await render(shots);
      } catch (error) {
        if (error instanceof ApiError && error.code === 'aborted') throw error;
        await sleep(300);
        return render(shots);
      }
    };
    try {
      return { final: await renderRetried(cuts), fallbackRef };
    } catch (error) {
      if (cuts.every((s) => 'rawPhoto' in s)) throw error;
      return { final: await renderRetried(await rawShots()), fallbackRef: fallbackRef ?? 'COMPOSE_FAILED' };
    }
  };

  const serverSide = async (sessionId: string | null) => {
    enter('session');
    let created = sessionId;
    if (!created) {
      created = (await retrying(() => deps.api.createSession(input.template.id))).sessionId;
      input.onSession?.(created);
    }
    const id: string = created;
    enter('upload');
    try {
      // Upload a downscaled copy: the full-resolution capture is what stalls
      // on a shaky hotspot, and segmentation returns the foreground at
      // upload resolution either way (see uploadCopy).
      const upload = await (deps.makeUploadCopy ?? makeUploadCopy)(input.capture);
      await retrying(() => deps.api.uploadCapture(id, upload));
      enter('segment');
      const started = await retrying(() => deps.api.startProcessing(id));
      input.onJob?.(started.jobId);
      const job = await deps.api.waitForJob(started.jobId, { signal: input.signal, timeoutMs: deps.jobTimeoutMs });
      const foreground = await retrying(() => deps.api.fetchForeground(job));
      return { id, job, foreground };
    } catch (error) {
      // Tag the session so a fallback can still deliver to it.
      (error as { sessionId?: string }).sessionId = id;
      throw error;
    }
  };

  if (deps.segmentLocally) {
    try {
      enter('session');
      // A server session carried over a reload is reused; a local id (or
      // none) means this session has no server identity yet.
      let sessionId: string | null = serverSessionId(input.sessionId);
      if (!sessionId && deps.online !== false) {
        try {
          // With a delivery queue the server session is best-effort: one
          // short try now, and the queue creates it later if the booth is
          // offline. Composing and printing must not wait for the network.
          const created = deps.enqueueDelivery
            ? await deps.api.createSession(input.template.id, SESSION_CREATE_TIMEOUT_MS)
            : await retrying(() => deps.api.createSession(input.template.id));
          sessionId = created.sessionId;
          input.onSession?.(sessionId);
        } catch (error) {
          if (!deps.enqueueDelivery || (error instanceof ApiError && error.code === 'aborted')) throw error;
          sessionId = null;
        }
      }
      if (!sessionId) {
        // Offline (or the server did not answer): the session runs under a
        // local id. It is stable across reloads, never sent to the API,
        // and the delivery queue swaps in a real server session at drain.
        sessionId = isLocalSessionId(input.sessionId) ? input.sessionId : newLocalSessionId();
        input.onSession?.(sessionId);
      }
      enter('segment');
      const cuts: ShotCut[] = [];
      let fallbackRef: string | null = null;
      for (const shot of input.captures?.length ? input.captures : [input.capture]) {
        try {
          cuts.push(await segmentWithTimeout(shot)); // one at a time: tablets have little memory
        } catch (error) {
          if (error instanceof ApiError && error.code === 'aborted') throw error;
          // Background removal failed on this shot (model error, timeout, or
          // nobody found): keep the raw capture for this window instead of
          // dead-ending the guest. The photo is already un-mirrored.
          fallbackRef ??= segmentRef(error);
          cuts.push({ rawPhoto: await deps.decodeForeground(shot) });
        }
      }
      enter('compose');
      const { final, fallbackRef: composedRef } = await renderShots(cuts, fallbackRef);
      const { delivery, localDeliveryId, storageRef } = await deliverFinal(sessionId, final);
      const first = cuts[0]!;
      const firstDrawable = 'foreground' in first ? first.foreground : first.rawPhoto;
      const job: JobView = {
        jobId: 'on-device',
        sessionId: sessionId ?? 'on-device-local',
        status: 'done',
        error: null,
        attempts: 1,
        provider: 'on-device',
        width: firstDrawable.width,
        height: firstDrawable.height,
        subjectBox:
          'foreground' in first ? first.subjectBox : [0, 0, firstDrawable.width, firstDrawable.height],
        foregroundUrl: null,
      };
      return { sessionId, delivery, localDeliveryId, final, job, fallbackRef: composedRef, storageRef };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'aborted') throw error;
      throw new PipelineError(step, toSessionError(error, step), (error as Error).message ?? 'Processing failed');
    }
  }

  // Fully offline on the server-segmentation build: skip the server
  // entirely (its retries would only burn the guest's patience) and
  // compose the raw capture on-device under a local session id.
  if (deps.online === false) {
    try {
      const sessionId = serverSessionId(input.sessionId) ??
        (isLocalSessionId(input.sessionId) ? input.sessionId : newLocalSessionId());
      if (isLocalSessionId(sessionId)) input.onSession?.(sessionId);
      enter('compose');
      const { final, fallbackRef } = await renderShots(await rawShots(), 'NETWORK');
      const { delivery, localDeliveryId, storageRef } = await deliverFinal(sessionId, final);
      const job: JobView = {
        jobId: 'fallback',
        sessionId,
        status: 'done',
        error: null,
        attempts: 1,
        provider: 'raw-fallback',
        width: final.width,
        height: final.height,
        subjectBox: [0, 0, final.width, final.height],
        foregroundUrl: null,
      };
      return { sessionId, delivery, localDeliveryId, final, job, fallbackRef, storageRef };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'aborted') throw error;
      throw new PipelineError(step, toSessionError(error, step), (error as Error).message ?? 'Processing failed');
    }
  }

  try {
    let server;
    try {
      server = await serverSide(serverSessionId(input.sessionId));
    } catch (error) {
      // A session carried over a reload may have expired on the server: start a new one, once.
      if (input.sessionId && sessionGone(error)) {
        server = await serverSide(null);
      } else if (
        (step === 'session' || step === 'upload' || step === 'segment') &&
        error instanceof ApiError &&
        (error.code === 'network' ||
          error.code === 'timeout' ||
          error.code === 'not-configured' ||
          (error.status !== undefined && error.status >= 500))
      ) {
        // The network gave up (weak hotspot, service down): compose the raw
        // capture on-device and queue delivery instead of dead-ending the
        // guest. The photo prints now; the QR follows when the link recovers.
        const sessionId = (error as { sessionId?: string }).sessionId ?? input.sessionId ?? null;
        enter('compose');
        const { final, fallbackRef } = await renderShots(await rawShots(), failureRef(error, step));
        const { delivery, localDeliveryId, storageRef } = await deliverFinal(sessionId, final);
        const job: JobView = {
          jobId: 'fallback',
          sessionId: sessionId ?? 'fallback-local',
          status: 'done',
          error: null,
          attempts: 1,
          provider: 'raw-fallback',
          width: final.width,
          height: final.height,
          subjectBox: [0, 0, final.width, final.height],
          foregroundUrl: null,
        };
        return { sessionId, delivery, localDeliveryId, final, job, fallbackRef, storageRef };
      } else if ((step as PipelineStep) === 'segment' && error instanceof ApiError && error.code === 'job-failed') {
        // Server segmentation failed: compose the raw capture instead of
        // dead-ending the guest, and deliver to the same session.
        const sessionId = (error as { sessionId?: string }).sessionId ?? input.sessionId ?? null;
        enter('compose');
        const { final, fallbackRef } = await renderShots(await rawShots(), segmentRef(error));
        const { delivery, localDeliveryId, storageRef } = await deliverFinal(sessionId, final);
        const job: JobView = {
          jobId: 'fallback',
          sessionId: sessionId ?? 'fallback-local',
          status: 'done',
          error: null,
          attempts: 1,
          provider: 'raw-fallback',
          width: final.width,
          height: final.height,
          subjectBox: [0, 0, final.width, final.height],
          foregroundUrl: null,
        };
        return { sessionId, delivery, localDeliveryId, final, job, fallbackRef, storageRef };
      } else {
        throw error;
      }
    }
    if (!server.job.subjectBox) throw new ApiError('job-failed', 'The job has no subject bounds.', undefined, 'internal-error');

    enter('compose');
    const { final, fallbackRef } = await renderShots(
      [{ foreground: await deps.decodeForeground(server.foreground), subjectBox: server.job.subjectBox }],
      null,
    );

    const { delivery, localDeliveryId, storageRef } = await deliverFinal(server.id, final);
    return { sessionId: server.id, delivery, localDeliveryId, final, job: server.job, fallbackRef, storageRef };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'aborted') throw error;
    throw new PipelineError(step, toSessionError(error, step), (error as Error).message ?? 'Processing failed');
  }
}

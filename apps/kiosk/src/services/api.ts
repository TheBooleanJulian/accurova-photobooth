import type {
  CaptureReceipt,
  DeliveryResult,
  DownloadInfo,
  JobErrorCode,
  JobView,
  SessionView,
} from '@accurova/shared-types';

export type ApiErrorCode = 'network' | 'http' | 'timeout' | 'aborted' | 'job-failed' | 'not-configured';

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    /** HTTP status for `http` errors. */
    readonly status?: number,
    /** The job's own error code for `job-failed`. */
    readonly jobError?: JobErrorCode | null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiOptions {
  /** Origin of the FastAPI service, e.g. https://api.example.com. Empty = not configured. */
  baseUrl: string;
  fetch?: typeof fetch;
}

/** Per-request ceiling; generous for a ≤1600px upload on weak venue Wi-Fi. */
export const REQUEST_TIMEOUT_MS = 30_000;
/**
 * Delivery uploads get a shorter leash (field fix v0.1.18): on a dying
 * uplink a 30 s attempt mostly wastes half a minute before failing, while
 * a 12 s attempt fails fast and the queue's next retry gets a fresh chance.
 */
export const DELIVERY_TIMEOUT_MS = 12_000;
/**
 * Best-effort session creation (on-device path) gets a short leash: the
 * session is a nice-to-have the queue can create later, and a guest must
 * never watch a spinner for the full 30 s request ceiling on a dead
 * uplink before composing starts.
 */
export const SESSION_CREATE_TIMEOUT_MS = 4_000;
/** Health probes are connectivity checks, not work: fail fast. */
export const HEALTH_TIMEOUT_MS = 4_000;

export interface WaitOptions {
  intervalMs?: number;
  /** Give up after this long so a visitor is never left on the processing screen. */
  timeoutMs?: number;
  signal?: AbortSignal;
  onUpdate?: (job: JobView) => void;
  /** Injected in tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Typed client for the photobooth API. One instance per page. */
export class PhotoboothApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  }

  get configured(): boolean {
    return this.baseUrl !== '';
  }

  /** Turns an API-relative path (as returned in responses) into a full URL. */
  url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private async request(path: string, init?: RequestInit, timeoutMs: number = REQUEST_TIMEOUT_MS): Promise<Response> {
    if (!this.configured) throw new ApiError('not-configured', 'The photobooth API address is not configured.');
    // A fetch on a dying network can hang for minutes; without a timeout it
    // wedges the delivery queue's serial lock and no later retry ever runs
    // (seen 18 Dec: home-Wi-Fi upload hung, hotspot switch never recovered).
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    // Forward a caller-supplied abort (AbortSignal.any is too new for some iPads).
    const callerSignal = init?.signal;
    const forwardAbort = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener('abort', forwardAbort, { once: true });
    }
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(path), { ...init, signal: controller.signal });
    } catch (error) {
      if (timedOut) throw new ApiError('timeout', 'The photobooth service took too long to answer.');
      if ((error as { name?: string }).name === 'AbortError') throw new ApiError('aborted', 'The request was cancelled.');
      throw new ApiError('network', 'The photobooth service could not be reached.');
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', forwardAbort);
    }
    if (!response.ok) {
      let detail = `The photobooth service answered ${response.status}.`;
      try {
        const body = (await response.json()) as { detail?: unknown };
        if (typeof body.detail === 'string') detail = body.detail;
      } catch {
        // Keep the generic message when the body is not JSON.
      }
      throw new ApiError('http', detail, response.status);
    }
    return response;
  }

  private async json<T>(path: string, init?: RequestInit, timeoutMs?: number): Promise<T> {
    return (await (await this.request(path, init, timeoutMs)).json()) as T;
  }

  /**
   * Reachability probe for the connectivity watch. Resolves true when the
   * server answered at all (even a 404 from an API without a health route
   * proves the network path works); false on network failure or timeout.
   */
  async health(timeoutMs: number = HEALTH_TIMEOUT_MS): Promise<boolean> {
    if (!this.configured) return false;
    try {
      await this.request('/api/health', { method: 'GET' }, timeoutMs);
      return true;
    } catch (error) {
      return error instanceof ApiError && error.code === 'http';
    }
  }

  createSession(templateId: string, timeoutMs?: number): Promise<SessionView> {
    return this.json(
      '/api/session/create',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId }),
      },
      timeoutMs,
    );
  }

  /** Sends the original capture untouched. Calling again is a retake. */
  uploadCapture(sessionId: string, image: Blob): Promise<CaptureReceipt> {
    return this.json(`/api/session/${sessionId}/capture`, {
      method: 'PUT',
      headers: { 'Content-Type': image.type || 'application/octet-stream' },
      body: image,
    });
  }

  /** Idempotent: returns the existing job if one is already running or done. */
  startProcessing(sessionId: string): Promise<JobView> {
    return this.json(`/api/session/${sessionId}/process`, { method: 'POST' });
  }

  getJob(jobId: string, signal?: AbortSignal): Promise<JobView> {
    return this.json(`/api/process/${jobId}`, { signal });
  }

  /** Polls until the job is done. Rejects with `job-failed`, `timeout` or `aborted`. */
  async waitForJob(jobId: string, options: WaitOptions = {}): Promise<JobView> {
    const { intervalMs = 1000, timeoutMs = 90_000, signal, onUpdate } = options;
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const now = options.now ?? (() => Date.now());
    const deadline = now() + timeoutMs;
    for (;;) {
      if (signal?.aborted) throw new ApiError('aborted', 'Waiting was cancelled.');
      const job = await this.getJob(jobId, signal);
      onUpdate?.(job);
      if (job.status === 'done') return job;
      if (job.status === 'failed') {
        throw new ApiError('job-failed', `Processing failed (${job.error ?? 'unknown'}).`, undefined, job.error);
      }
      if (now() + intervalMs > deadline) throw new ApiError('timeout', 'Processing took too long.');
      await sleep(intervalMs);
    }
  }

  /** The lossless RGBA foreground of a finished job. */
  async fetchForeground(job: JobView): Promise<Blob> {
    if (!job.foregroundUrl) throw new ApiError('job-failed', 'The job has no foreground yet.');
    return (await this.request(job.foregroundUrl)).blob();
  }

  /** Sends the finished photograph and receives its download token. Safe to retry. */
  uploadResult(sessionId: string, image: Blob, timeoutMs: number = DELIVERY_TIMEOUT_MS): Promise<DeliveryResult> {
    return this.json(
      `/api/session/${sessionId}/result`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg' },
        body: image,
      },
      timeoutMs,
    );
  }

  completeSession(sessionId: string): Promise<{ sessionId: string; status: 'complete' }> {
    return this.json(`/api/session/${sessionId}/complete`, { method: 'POST' });
  }

  downloadInfo(token: string): Promise<DownloadInfo> {
    return this.json(`/api/download/${encodeURIComponent(token)}/info`);
  }

  downloadUrl(token: string): string {
    return this.url(`/api/download/${encodeURIComponent(token)}`);
  }
}

export const api = new PhotoboothApi({ baseUrl: import.meta.env.VITE_API_BASE_URL ?? '' });

/** The page visitors reach from the QR code. Lives on the kiosk site, not the API. */
export function downloadPageUrl(token: string, origin: string = location.origin): string {
  return `${origin}/d/${encodeURIComponent(token)}`;
}

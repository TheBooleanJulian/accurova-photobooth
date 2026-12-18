import { get, set } from 'idb-keyval';
import { ApiError, DELIVERY_TIMEOUT_MS, type PhotoboothApi } from '../../services/api';
import { serverSessionId } from '../session/localSession';
import { blobToStored, normalizeStoredBlob, type StoredBlob } from '../storage/blobStore';
import {
  DELIVERY_MAX_BYTES,
  DELIVERY_RETRY_MAX_EDGE,
  DELIVERY_RETRY_QUALITY,
  makeDeliveryCopy,
  type DeliveryCopyOptions,
} from './deliveryCopy';

/**
 * The offline delivery queue.
 *
 * A finished photograph is printable the moment it is composed, but its
 * download link needs the server. So delivery is a queued side-effect, never
 * a gate: the composited JPEG and everything needed to deliver it are stored
 * in IndexedDB, and this queue drains whenever the network allows — on app
 * start, on the browser's `online` event, and on a slow timer. A record is
 * marked delivered only when the server confirms the upload and returns the
 * download token.
 *
 * Records keep their blob after delivery (until pruned) so Recent photos can
 * reprint from the local copy with no network at all.
 */

export type DeliveryStatus = 'queued' | 'uploading' | 'delivered' | 'failed';

export interface QueuedDelivery {
  /** Local id, generated on the device. Stable across retries and reloads. */
  id: string;
  templateId: string;
  /** Server session, once one exists. Created by the queue when null. */
  serverSessionId: string | null;
  /** The finished photograph at print resolution (JPEG). Kept for printing and reprints. */
  blob: Blob;
  /**
   * Downscaled copy uploaded for the download link (see deliveryCopy).
   * Optional: records queued before it existed generate one at drain time.
   */
  deliveryBlob?: Blob;
  /** Frame used; decides whether the photo can be printed. */
  frameId: string | null;
  createdAt: number;
  attempts: number;
  /** Epoch ms before which the queue will not retry this record. */
  nextAttemptAt: number;
  status: DeliveryStatus;
  delivery: { token: string; expiresAt: string } | null;
  lastError: string | null;
}

export interface QueueStorage {
  load(): Promise<QueuedDelivery[]>;
  save(records: QueuedDelivery[]): Promise<void>;
}

const QUEUE_KEY = 'photobooth:delivery-queue';

/** How long a delivered record (and its blob, for reprints) is kept. */
export const DELIVERED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** A queue record as persisted: blobs as bytes, never raw Blobs (see storage/blobStore). */
interface PersistedDelivery extends Omit<QueuedDelivery, 'blob' | 'deliveryBlob'> {
  blob: StoredBlob | Blob;
  deliveryBlob?: StoredBlob | Blob;
}

export async function serializeRecord(record: QueuedDelivery): Promise<PersistedDelivery> {
  return {
    ...record,
    blob: await blobToStored(record.blob),
    deliveryBlob: record.deliveryBlob ? await blobToStored(record.deliveryBlob) : undefined,
  };
}

/**
 * Rebuilds a record from persistence, accepting both the current bytes
 * shape and legacy raw Blobs. Returns null when the photograph's bytes are
 * gone — such a record can never deliver and must not wedge the queue.
 */
export function deserializeRecord(persisted: PersistedDelivery): QueuedDelivery | null {
  const blob = normalizeStoredBlob(persisted.blob);
  if (!blob) return null;
  return {
    ...persisted,
    blob,
    deliveryBlob: normalizeStoredBlob(persisted.deliveryBlob) ?? undefined,
  };
}

export const indexedDbQueueStorage: QueueStorage = {
  load: async () => {
    const persisted = (await get<PersistedDelivery[]>(QUEUE_KEY)) ?? [];
    return persisted.map(deserializeRecord).filter((r): r is QueuedDelivery => r !== null);
  },
  save: async (records) => set(QUEUE_KEY, await Promise.all(records.map(serializeRecord))),
};

export function memoryQueueStorage(): QueueStorage & { records: QueuedDelivery[] } {
  return {
    records: [],
    async load() {
      return this.records;
    },
    async save(records) {
      this.records = records;
    },
  };
}

/** Delay before retry number `attempts` (1-based): 1s, 2s, 4s … capped at a minute. */
export const backoffMs = (attempts: number): number => Math.min(60_000, 1000 * 2 ** Math.max(0, attempts - 1));

const permanent = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 413 || error.status === 415);
const sessionGone = (error: unknown): boolean => error instanceof ApiError && error.status === 404;

export type QueueApi = Pick<PhotoboothApi, 'createSession' | 'uploadResult'>;

export interface EnqueueInput {
  /** Shared with the soft-copy vault record; generated when omitted. */
  id?: string;
  templateId: string;
  serverSessionId: string | null;
  blob: Blob;
  frameId?: string | null;
}

export interface DrainResult {
  /** Records this drain delivered, newest last. */
  delivered: QueuedDelivery[];
  /** Records still waiting after this drain. */
  pending: number;
}

export interface DrainOptions {
  /**
   * Record to attempt even if its backoff has not elapsed. The result
   * screen passes the photo on display: its guest is standing there, so
   * its retries run on the screen's fast cadence, not the queue's backoff.
   */
  ignoreBackoffFor?: string | null;
  /**
   * Attempt every queued record regardless of backoff. Recent photos sets
   * this while open: staff are watching the links land, so the queue's
   * polite backoff only delays the QR they are waiting for.
   */
  ignoreBackoff?: boolean;
}

export interface DeliveryQueue {
  enqueue(input: EnqueueInput): Promise<QueuedDelivery>;
  list(): Promise<QueuedDelivery[]>;
  get(id: string): Promise<QueuedDelivery | null>;
  getByToken(token: string): Promise<QueuedDelivery | null>;
  /** Deletes a record and its local blob (staff pruning a Recent-photos entry). */
  remove(id: string): Promise<void>;
  drain(api: QueueApi, options?: DrainOptions): Promise<DrainResult>;
  /**
   * Staff "Retry upload": requeues one record immediately — a failed record
   * gets a freshly shrunk delivery copy first — and drains it now.
   * `freshBlob` (the soft-copy vault's bytes) replaces a record blob that
   * persistence lost. Returns the record after the attempt, or null.
   */
  retryNow(id: string, api: QueueApi, freshBlob?: Blob): Promise<QueuedDelivery | null>;
}

export interface DeliveryQueueOptions {
  now?: () => number;
  newId?: () => string;
  /** Builds the downscaled upload copy; defaults to makeDeliveryCopy. */
  makeDeliveryCopy?: (blob: Blob, options?: DeliveryCopyOptions) => Promise<Blob>;
}

const defaultId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function createDeliveryQueue(storage: QueueStorage, options: DeliveryQueueOptions = {}): DeliveryQueue {
  const now = options.now ?? (() => Date.now());
  const newId = options.newId ?? defaultId;
  const deliveryCopy = options.makeDeliveryCopy ?? makeDeliveryCopy;
  // Serialises queue mutations so a drain and an enqueue never clobber each other.
  let chain: Promise<unknown> = Promise.resolve();
  const locked = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(work, work);
    chain = run.catch(() => undefined);
    return run;
  };

  const prune = (records: QueuedDelivery[]): QueuedDelivery[] =>
    records.filter((r) => !(r.status === 'delivered' && now() - r.createdAt > DELIVERED_KEEP_MS));

  /**
   * The upload copy for this attempt. A persisted copy is trusted only
   * while it is actually small: when the downscale failed under memory
   * pressure at enqueue time it silently persisted the full print blob,
   * and every retry then uploaded megabytes against the request timeout
   * on a weak uplink — the 18 Dec QR wedge. Oversized copies are
   * regenerated here, with a harder second pass when still too heavy.
   */
  const ensureDeliveryCopy = async (record: QueuedDelivery, force = false): Promise<Blob> => {
    const existing = record.deliveryBlob;
    if (
      !force &&
      existing &&
      existing.size > 0 &&
      existing.size <= DELIVERY_MAX_BYTES &&
      existing.size < record.blob.size
    ) {
      return existing;
    }
    let copy = await deliveryCopy(record.blob);
    if (copy.size > DELIVERY_MAX_BYTES) {
      const smaller = await deliveryCopy(record.blob, {
        maxEdge: DELIVERY_RETRY_MAX_EDGE,
        quality: DELIVERY_RETRY_QUALITY,
      });
      if (smaller.size < copy.size) copy = smaller;
    }
    record.deliveryBlob = copy;
    return copy;
  };

  const deliverOne = async (api: QueueApi, record: QueuedDelivery): Promise<void> => {
    // A local (offline) session id is not a server session: create the
    // real one now that the network is back.
    record.serverSessionId = serverSessionId(record.serverSessionId);
    if (!record.serverSessionId) {
      record.serverSessionId = (await api.createSession(record.templateId, DELIVERY_TIMEOUT_MS)).sessionId;
    }
    // Upload the downscaled delivery copy, not the print-resolution blob:
    // on weak venue WiFi the full-size upload is what delayed the QR code.
    const upload = await ensureDeliveryCopy(record);
    try {
      const delivery = await api.uploadResult(record.serverSessionId, upload);
      record.delivery = { token: delivery.token, expiresAt: delivery.expiresAt };
    } catch (error) {
      // A session created before a long offline stretch may have expired: start a new one, once.
      if (!sessionGone(error)) throw error;
      record.serverSessionId = (await api.createSession(record.templateId, DELIVERY_TIMEOUT_MS)).sessionId;
      const delivery = await api.uploadResult(record.serverSessionId, upload);
      record.delivery = { token: delivery.token, expiresAt: delivery.expiresAt };
    }
    record.status = 'delivered';
    record.lastError = null;
  };

  const drainLocked = async (api: QueueApi, options?: DrainOptions): Promise<DrainResult> => {
    const delivered: QueuedDelivery[] = [];
    let records = prune(await storage.load());
    // A record left 'uploading' by a crash or reload is simply due again.
    records = records.map((r) => (r.status === 'uploading' ? { ...r, status: 'queued' as const } : r));
    const due = records
      .filter(
        (r) =>
          r.status === 'queued' &&
          (options?.ignoreBackoff === true || r.nextAttemptAt <= now() || r.id === options?.ignoreBackoffFor),
      )
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const record of due) {
      record.status = 'uploading';
      await storage.save(records);
      try {
        await deliverOne(api, record);
        delivered.push(record);
      } catch (error) {
        record.attempts += 1;
        record.lastError = error instanceof Error ? error.message : 'Delivery failed';
        if (permanent(error)) {
          record.status = 'failed';
        } else {
          record.status = 'queued';
          record.nextAttemptAt = now() + backoffMs(record.attempts);
        }
      }
      await storage.save(records);
    }
    const pending = records.filter((r) => r.status === 'queued' || r.status === 'uploading').length;
    return { delivered, pending };
  };

  return {
    enqueue(input) {
      return locked(async () => {
        const records = prune(await storage.load());
        const record: QueuedDelivery = {
          id: input.id ?? newId(),
          templateId: input.templateId,
          serverSessionId: input.serverSessionId,
          blob: input.blob,
          deliveryBlob: await deliveryCopy(input.blob),
          frameId: input.frameId ?? null,
          createdAt: now(),
          attempts: 0,
          nextAttemptAt: now(),
          status: 'queued',
          delivery: null,
          lastError: null,
        };
        records.push(record);
        await storage.save(records);
        return record;
      });
    },

    async list() {
      return prune(await storage.load());
    },

    async get(id) {
      return (await storage.load()).find((r) => r.id === id) ?? null;
    },

    async getByToken(token) {
      return (await storage.load()).find((r) => r.delivery?.token === token) ?? null;
    },

    remove(id) {
      return locked(async () => {
        await storage.save((await storage.load()).filter((r) => r.id !== id));
      });
    },

    drain(api, options) {
      return locked(() => drainLocked(api, options));
    },

    retryNow(id, api, freshBlob) {
      return locked(async () => {
        const records = await storage.load();
        const record = records.find((r) => r.id === id);
        if (!record) return null;
        if (record.status === 'delivered') return record;
        if (freshBlob && freshBlob.size > 0) record.blob = freshBlob;
        if (record.status === 'failed') {
          // A permanent refusal (413/415) may have been about size: shrink
          // harder and give the record one more life.
          await ensureDeliveryCopy(record, true);
          record.status = 'queued';
          record.attempts = 0;
        }
        record.nextAttemptAt = now();
        await storage.save(records);
        await drainLocked(api, { ignoreBackoffFor: id });
        return (await storage.load()).find((r) => r.id === id) ?? null;
      });
    },
  };
}

/** The kiosk's queue, persisted in IndexedDB so it survives reloads and resets. */
export const deliveryQueue: DeliveryQueue = createDeliveryQueue(indexedDbQueueStorage);

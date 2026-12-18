import { get, set } from 'idb-keyval';
import { ApiError, type PhotoboothApi } from '../../services/api';
import { makeDeliveryCopy } from './deliveryCopy';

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

export const indexedDbQueueStorage: QueueStorage = {
  load: async () => (await get<QueuedDelivery[]>(QUEUE_KEY)) ?? [],
  save: (records) => set(QUEUE_KEY, records),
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
}

export interface DeliveryQueue {
  enqueue(input: EnqueueInput): Promise<QueuedDelivery>;
  list(): Promise<QueuedDelivery[]>;
  get(id: string): Promise<QueuedDelivery | null>;
  getByToken(token: string): Promise<QueuedDelivery | null>;
  /** Deletes a record and its local blob (staff pruning a Recent-photos entry). */
  remove(id: string): Promise<void>;
  drain(api: QueueApi, options?: DrainOptions): Promise<DrainResult>;
}

export interface DeliveryQueueOptions {
  now?: () => number;
  newId?: () => string;
  /** Builds the downscaled upload copy; defaults to makeDeliveryCopy. */
  makeDeliveryCopy?: (blob: Blob) => Promise<Blob>;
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

  const deliverOne = async (api: QueueApi, record: QueuedDelivery): Promise<void> => {
    if (!record.serverSessionId) {
      record.serverSessionId = (await api.createSession(record.templateId)).sessionId;
    }
    // Upload the downscaled delivery copy, not the print-resolution blob:
    // on weak venue WiFi the full-size upload is what delayed the QR code.
    // Records queued before delivery copies existed get one now.
    record.deliveryBlob ??= await deliveryCopy(record.blob);
    try {
      const delivery = await api.uploadResult(record.serverSessionId, record.deliveryBlob);
      record.delivery = { token: delivery.token, expiresAt: delivery.expiresAt };
    } catch (error) {
      // A session created before a long offline stretch may have expired: start a new one, once.
      if (!sessionGone(error)) throw error;
      record.serverSessionId = (await api.createSession(record.templateId)).sessionId;
      const delivery = await api.uploadResult(record.serverSessionId, record.deliveryBlob);
      record.delivery = { token: delivery.token, expiresAt: delivery.expiresAt };
    }
    record.status = 'delivered';
    record.lastError = null;
  };

  return {
    enqueue(input) {
      return locked(async () => {
        const records = prune(await storage.load());
        const record: QueuedDelivery = {
          id: newId(),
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
      return locked(async () => {
        const delivered: QueuedDelivery[] = [];
        let records = prune(await storage.load());
        // A record left 'uploading' by a crash or reload is simply due again.
        records = records.map((r) => (r.status === 'uploading' ? { ...r, status: 'queued' as const } : r));
        const due = records
          .filter(
            (r) =>
              r.status === 'queued' && (r.nextAttemptAt <= now() || r.id === options?.ignoreBackoffFor),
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
      });
    },
  };
}

/** The kiosk's queue, persisted in IndexedDB so it survives reloads and resets. */
export const deliveryQueue: DeliveryQueue = createDeliveryQueue(indexedDbQueueStorage);

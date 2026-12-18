import { del, get, keys, set } from 'idb-keyval';
import { deliverySize, type DecodedImage, type DeliveryCopyDeps } from '../delivery/deliveryCopy';
import { blobToStored, isStorageRefusal, normalizeStoredBlob, type StoredBlob } from './blobStore';

/**
 * The booth's offline soft-copy vault.
 *
 * The moment a photo is composed it is written here — the print-resolution
 * JPEG, a small thumbnail, and (once prepared) the print-sheet JPEG — as
 * ArrayBuffers in IndexedDB, before and independently of any network
 * upload. Recent photos reads from here, so thumbnails and reprints
 * survive reloads, browser restarts and dead venue WiFi; the Save actions
 * download these bytes to the device Files/Downloads so staff always hold
 * a soft copy even when the QR upload never lands.
 *
 * Storage refusal (quota, private mode) is never swallowed: saves reject
 * with a PhotoStoreError the UI turns into a visible "save now" warning.
 */

export interface PhotoMeta {
  id: string;
  templateId: string;
  frameId: string | null;
  createdAt: number;
  hasSheet: boolean;
  /** When the composed photo was downloaded to the device; null = not saved yet. */
  savedPhotoAt: number | null;
  /** When the print sheet was downloaded to the device; null = not saved yet. */
  savedSheetAt: number | null;
}

export interface StoredPhoto {
  meta: PhotoMeta;
  photo: Blob;
  sheet: Blob | null;
  thumb: Blob | null;
}

export class PhotoStoreError extends Error {
  constructor(
    readonly code: 'quota' | 'unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'PhotoStoreError';
  }
}

export interface PhotoStorage {
  putMeta(meta: PhotoMeta): Promise<void>;
  getMeta(id: string): Promise<PhotoMeta | null>;
  listMetas(): Promise<PhotoMeta[]>;
  putBytes(kind: 'photo' | 'sheet' | 'thumb', id: string, stored: StoredBlob): Promise<void>;
  getBytes(kind: 'photo' | 'sheet' | 'thumb', id: string): Promise<unknown>;
  deletePhoto(id: string): Promise<void>;
}

const key = (kind: string, id: string) => `photobooth:photo:${id}:${kind}`;

export const indexedDbPhotoStorage: PhotoStorage = {
  putMeta: (meta) => set(key('meta', meta.id), meta),
  getMeta: async (id) => (await get<PhotoMeta>(key('meta', id))) ?? null,
  listMetas: async () => {
    const all = await keys<string>();
    const metas: PhotoMeta[] = [];
    for (const k of all) {
      if (typeof k !== 'string' || !k.endsWith(':meta')) continue;
      const meta = await get<PhotoMeta>(k);
      if (meta) metas.push(meta);
    }
    return metas;
  },
  putBytes: (kind, id, stored) => set(key(kind, id), stored),
  getBytes: (kind, id) => get(key(kind, id)),
  deletePhoto: async (id) => {
    await Promise.all([del(key('meta', id)), del(key('photo', id)), del(key('sheet', id)), del(key('thumb', id))]);
  },
};

export function memoryPhotoStorage(): PhotoStorage & { metas: Map<string, PhotoMeta> } {
  const metas = new Map<string, PhotoMeta>();
  const bytes = new Map<string, StoredBlob>();
  return {
    metas,
    async putMeta(meta) {
      metas.set(meta.id, meta);
    },
    async getMeta(id) {
      return metas.get(id) ?? null;
    },
    async listMetas() {
      return [...metas.values()];
    },
    async putBytes(kind, id, stored) {
      bytes.set(`${id}:${kind}`, stored);
    },
    async getBytes(kind, id) {
      return bytes.get(`${id}:${kind}`) ?? null;
    },
    async deletePhoto(id) {
      metas.delete(id);
      for (const kind of ['photo', 'sheet', 'thumb'] as const) bytes.delete(`${id}:${kind}`);
    },
  };
}

/** Long edge of the Recent-photos thumbnail: cheap to decode, never memory pressure. */
export const THUMB_MAX_EDGE = 400;
export const THUMB_QUALITY = 0.7;

/** Photos kept per booth; older saved ones are pruned first, unsaved ones never silently. */
export const MAX_STORED_PHOTOS = 60;

const decodeWithBitmap = async (blob: Blob): Promise<DecodedImage> => {
  const bitmap = await createImageBitmap(blob);
  return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
};

const encodeThumb = (image: DecodedImage, width: number, height: number): Promise<Blob> =>
  new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return reject(new Error('Canvas 2D is unavailable.'));
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image.source, 0, 0, width, height);
    canvas.toBlob(
      (blob) => {
        canvas.width = 0;
        canvas.height = 0;
        if (blob) resolve(blob);
        else reject(new Error('The thumbnail could not be encoded.'));
      },
      'image/jpeg',
      THUMB_QUALITY,
    );
  });

/** A small JPEG for the Recent-photos grid; null when it cannot be made (UI falls back). */
export async function makeThumbnail(blob: Blob, deps: DeliveryCopyDeps = {}): Promise<Blob | null> {
  const decode = deps.decode ?? decodeWithBitmap;
  const encode = deps.encode ?? encodeThumb;
  let image: DecodedImage | undefined;
  try {
    image = await decode(blob);
    const size = deliverySize(image.width, image.height, THUMB_MAX_EDGE);
    return await encode(image, size.width, size.height);
  } catch {
    return null;
  } finally {
    image?.close?.();
  }
}

export interface PhotoStore {
  savePhoto(input: {
    id: string;
    templateId: string;
    frameId: string | null;
    photo: Blob;
    createdAt?: number;
  }): Promise<PhotoMeta>;
  attachSheet(id: string, sheet: Blob): Promise<void>;
  getPhoto(id: string): Promise<StoredPhoto | null>;
  getThumb(id: string): Promise<Blob | null>;
  listMeta(templateId: string): Promise<PhotoMeta[]>;
  markSaved(id: string, kind: 'photo' | 'sheet', at?: number): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface PhotoStoreOptions {
  now?: () => number;
  makeThumb?: (blob: Blob) => Promise<Blob | null>;
}

export function createPhotoStore(storage: PhotoStorage, options: PhotoStoreOptions = {}): PhotoStore {
  const now = options.now ?? (() => Date.now());
  const makeThumb = options.makeThumb ?? makeThumbnail;

  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof PhotoStoreError) throw error;
      throw new PhotoStoreError(
        isStorageRefusal(error) ? 'quota' : 'unavailable',
        isStorageRefusal(error)
          ? 'Device storage is full or unavailable.'
          : 'The soft copy could not be stored on this device.',
      );
    }
  };

  const prune = async (): Promise<void> => {
    const metas = (await storage.listMetas()).sort((a, b) => a.createdAt - b.createdAt);
    let excess = metas.length - MAX_STORED_PHOTOS;
    if (excess <= 0) return;
    for (const meta of metas) {
      if (excess <= 0) break;
      // Only photos already downloaded to the device may be pruned;
      // an unsaved soft copy is never silently discarded.
      if (meta.savedPhotoAt !== null) {
        await storage.deletePhoto(meta.id);
        excess -= 1;
      }
    }
  };

  return {
    savePhoto(input) {
      return guard(async () => {
        const [photo, thumb] = await Promise.all([blobToStored(input.photo), makeThumb(input.photo)]);
        await storage.putBytes('photo', input.id, photo);
        if (thumb) await storage.putBytes('thumb', input.id, await blobToStored(thumb));
        const meta: PhotoMeta = {
          id: input.id,
          templateId: input.templateId,
          frameId: input.frameId,
          createdAt: input.createdAt ?? now(),
          hasSheet: false,
          savedPhotoAt: null,
          savedSheetAt: null,
        };
        await storage.putMeta(meta);
        await prune();
        return meta;
      });
    },

    attachSheet(id, sheet) {
      return guard(async () => {
        const meta = await storage.getMeta(id);
        if (!meta) return;
        await storage.putBytes('sheet', id, await blobToStored(sheet));
        if (!meta.hasSheet) await storage.putMeta({ ...meta, hasSheet: true });
      });
    },

    async getPhoto(id) {
      const meta = await storage.getMeta(id).catch(() => null);
      if (!meta) return null;
      const [photoRaw, sheetRaw, thumbRaw] = await Promise.all([
        storage.getBytes('photo', id).catch(() => null),
        storage.getBytes('sheet', id).catch(() => null),
        storage.getBytes('thumb', id).catch(() => null),
      ]);
      const photo = normalizeStoredBlob(photoRaw);
      if (!photo) return null;
      return { meta, photo, sheet: normalizeStoredBlob(sheetRaw), thumb: normalizeStoredBlob(thumbRaw) };
    },

    async getThumb(id) {
      return normalizeStoredBlob(await storage.getBytes('thumb', id).catch(() => null));
    },

    async listMeta(templateId) {
      const metas = await storage.listMetas().catch(() => []);
      return metas.filter((m) => m.templateId === templateId).sort((a, b) => b.createdAt - a.createdAt);
    },

    markSaved(id, kind, at) {
      return guard(async () => {
        const meta = await storage.getMeta(id);
        if (!meta) return;
        await storage.putMeta({
          ...meta,
          savedPhotoAt: kind === 'photo' ? (at ?? now()) : meta.savedPhotoAt,
          savedSheetAt: kind === 'sheet' ? (at ?? now()) : meta.savedSheetAt,
        });
      });
    },

    remove(id) {
      return guard(() => storage.deletePhoto(id));
    },
  };
}

/** The kiosk's soft-copy vault, persisted in IndexedDB. */
export const photoStore: PhotoStore = createPhotoStore(indexedDbPhotoStorage);

/** Download filename stem from a photo's timestamp, e.g. accurova-photobooth-20261218-1151. */
export function softCopyStem(createdAt: number): string {
  const d = new Date(createdAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `accurova-photobooth-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** Triggers a browser download of one blob to Files/Downloads. */
export function triggerDownload(blob: Blob, filename: string, doc: Document = document): void {
  const url = URL.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = url;
  link.download = filename;
  doc.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Downloads the soft copy — composed photo, then print sheet when held —
 * spaced so the browser accepts both, marking each saved as it goes.
 * Returns which kinds were downloaded.
 */
export async function downloadSoftCopy(
  store: PhotoStore,
  id: string,
  deps: { download?: (blob: Blob, filename: string) => void; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ photo: boolean; sheet: boolean }> {
  const download = deps.download ?? ((blob: Blob, filename: string) => triggerDownload(blob, filename));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const stored = await store.getPhoto(id);
  if (!stored) return { photo: false, sheet: false };
  const stem = softCopyStem(stored.meta.createdAt);
  download(stored.photo, `${stem}-photo.jpg`);
  await store.markSaved(id, 'photo');
  let sheet = false;
  if (stored.sheet) {
    await sleep(600);
    download(stored.sheet, `${stem}-sheet.jpg`);
    await store.markSaved(id, 'sheet');
    sheet = true;
  }
  return { photo: true, sheet };
}

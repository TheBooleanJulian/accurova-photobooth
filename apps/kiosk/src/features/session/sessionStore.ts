import type { CaptureRecord } from '@accurova/shared-types';
import { del, get, set } from 'idb-keyval';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { blobToStored, normalizeStoredBlob } from '../storage/blobStore';
import {
  initialSession,
  resumeSession,
  transition,
  type SessionEvent,
  type SessionState,
} from './sessionMachine';

/** Where a session survives a reload. The images and the state are stored apart. */
export interface SessionPersistence {
  loadState(): Promise<SessionState | null>;
  saveState(state: SessionState): Promise<void>;
  loadImage(): Promise<Blob | null>;
  saveImage(image: Blob | null): Promise<void>;
  /** Confirmed shots of a photo strip. Optional: without it a reload restarts the shots. */
  loadShots?(): Promise<Blob[] | null>;
  saveShots?(images: Blob[]): Promise<void>;
  /** The composed final photograph, so the result (and printing) survives a reload. */
  loadFinal?(): Promise<Blob | null>;
  saveFinal?(image: Blob | null): Promise<void>;
  clear(): Promise<void>;
}

/** IndexedDB persistence, one record set per template so kiosks never share state. */
export function indexedDbPersistence(templateId: string): SessionPersistence {
  const stateKey = `photobooth:${templateId}:session`;
  const imageKey = `photobooth:${templateId}:capture`;
  const shotsKey = `photobooth:${templateId}:shots`;
  const finalKey = `photobooth:${templateId}:final`;
  // Images persist as bytes+type, never raw Blobs: iPadOS can hand back
  // unreadable Blobs after a browser restart (see storage/blobStore).
  // Loads still accept legacy raw Blobs from older builds.
  const saveBlob = async (key: string, image: Blob | null) =>
    image ? set(key, await blobToStored(image)) : del(key);
  const loadBlob = async (key: string) => normalizeStoredBlob(await get(key));
  return {
    loadState: async () => (await get<SessionState>(stateKey)) ?? null,
    saveState: (state) => set(stateKey, state),
    loadImage: () => loadBlob(imageKey),
    saveImage: (image) => saveBlob(imageKey, image),
    loadShots: async () => {
      const stored = await get<unknown[]>(shotsKey);
      if (!stored) return null;
      const shots = stored.map(normalizeStoredBlob).filter((b): b is Blob => b !== null);
      return shots.length === stored.length ? shots : null;
    },
    saveShots: async (images) =>
      images.length ? set(shotsKey, await Promise.all(images.map(blobToStored))) : del(shotsKey),
    loadFinal: () => loadBlob(finalKey),
    saveFinal: (image) => saveBlob(finalKey, image),
    clear: async () => {
      await Promise.all([del(stateKey), del(imageKey), del(shotsKey), del(finalKey)]);
    },
  };
}

export function memoryPersistence(): SessionPersistence & {
  state: SessionState | null;
  image: Blob | null;
  shots: Blob[];
  final: Blob | null;
} {
  return {
    state: null,
    image: null,
    shots: [],
    final: null,
    async loadShots() {
      return this.shots;
    },
    async saveShots(images) {
      this.shots = images;
    },
    async loadState() {
      return this.state;
    },
    async saveState(state) {
      this.state = state;
    },
    async loadImage() {
      return this.image;
    },
    async saveImage(image) {
      this.image = image;
    },
    async loadFinal() {
      return this.final;
    },
    async saveFinal(image) {
      this.final = image;
    },
    async clear() {
      this.state = null;
      this.image = null;
      this.shots = [];
      this.final = null;
    },
  };
}

export interface SessionStore {
  session: SessionState;
  /** False until a previous session (if any) has been restored. */
  hydrated: boolean;
  /** The image under review, in memory. */
  captureImage: Blob | null;
  /** Confirmed shots, in window order. */
  shotImages: Blob[];
  /** The composed final photograph, printable before its upload lands. */
  finalImage: Blob | null;
  send(event: SessionEvent): void;
  /** Records a capture: keeps the original Blob untouched and moves to review. */
  setCapture(image: Blob, record: CaptureRecord): void;
  /** Records the composed photograph and persists it for reloads and reprints. */
  setFinal(image: Blob | null): void;
  hydrate(): Promise<void>;
}

export interface SessionStoreOptions {
  templateId: string;
  defaultLocale: string;
  persistence?: SessionPersistence;
  now?: () => number;
  /** Sessions older than this are not resumed after a reload. */
  maxAgeMs?: number;
  /** Photos per session (frame windows). Default 1. */
  shotCount?: number;
}

/**
 * The kiosk's session, with persistence. Persistence failures (private
 * browsing, full storage) are swallowed: the session then simply does not
 * survive a reload, which is safe.
 */
export function createSessionStore(options: SessionStoreOptions): StoreApi<SessionStore> {
  const persistence = options.persistence ?? indexedDbPersistence(options.templateId);
  const now = options.now ?? (() => Date.now());
  const safely = (work: Promise<void>) => void work.catch(() => undefined);

  return createStore<SessionStore>((setState, getState) => {
    const apply = (next: SessionState, image?: Blob | null) => {
      const previous = getState().session;
      if (next === previous && image === undefined) return;
      const current = getState();
      // A confirmed shot moves the image under review onto the strip.
      const confirmed = next.shots.length > previous.shots.length && current.captureImage !== null;
      const shotImages = next.shots.length === 0 ? [] : confirmed ? [...current.shotImages, current.captureImage!] : current.shotImages;
      const dropImage = image === undefined && next.capture === null && current.captureImage !== null;
      const captureImage = image !== undefined ? image : dropImage ? null : current.captureImage;
      // Discarding the photo (retake / back after a failure) discards its final too.
      const dropFinal = previous.localDeliveryId !== null && next.localDeliveryId === null;
      const finalImage = dropFinal ? null : current.finalImage;
      setState({ session: next, captureImage, shotImages, finalImage });
      if (next.stage === 'welcome') {
        safely(persistence.clear());
        return;
      }
      safely(persistence.saveState(next));
      if (image !== undefined || dropImage) safely(persistence.saveImage(captureImage));
      if (shotImages !== current.shotImages && persistence.saveShots) safely(persistence.saveShots(shotImages));
      if (dropFinal && persistence.saveFinal) safely(persistence.saveFinal(null));
    };

    return {
      session: initialSession(options.templateId, options.defaultLocale, options.shotCount ?? 1),
      hydrated: false,
      captureImage: null,
      shotImages: [],
      finalImage: null,

      send(event) {
        apply(transition(getState().session, event));
      },

      setCapture(image, record) {
        const next = transition(getState().session, { type: 'CAPTURED', capture: record });
        if (next !== getState().session) apply(next, image);
      },

      setFinal(image) {
        setState({ finalImage: image });
        if (persistence.saveFinal) safely(persistence.saveFinal(image));
      },

      async hydrate() {
        try {
          const saved = await persistence.loadState();
          if (saved && saved.templateId === options.templateId) {
            const withShots: SessionState = {
              ...saved,
              frameId: saved.frameId ?? null,
              shotCount: saved.shotCount ?? 1,
              shots: saved.shots ?? [],
              shotBackgrounds: saved.shotBackgrounds ?? [],
              localDeliveryId: saved.localDeliveryId ?? null,
            };
            const image = await persistence.loadImage();
            const shots = (await persistence.loadShots?.()) ?? [];
            const final = (await persistence.loadFinal?.()) ?? null;
            const imagesPresent =
              withShots.stage === 'review' ? image !== null : shots.length === withShots.shots.length;
            const resumed = resumeSession(withShots, {
              now: now(),
              hasCaptureImage: imagesPresent,
              hasFinalImage: final !== null,
              maxAgeMs: options.maxAgeMs ?? 15 * 60 * 1000,
            });
            setState({
              session: resumed,
              captureImage: resumed.capture ? image : null,
              shotImages: resumed.shots.length ? shots.slice(0, resumed.shots.length) : [],
              finalImage: resumed.stage === 'result' ? final : null,
            });
            if (resumed.stage === 'welcome') safely(persistence.clear());
          }
        } catch {
          // Unreadable storage: start fresh.
        }
        setState({ hydrated: true });
      },
    };
  });
}

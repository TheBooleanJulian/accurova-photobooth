import type { CaptureRecord } from '@accurova/shared-types';
import { del, get, set } from 'idb-keyval';
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  initialSession,
  resumeSession,
  transition,
  type SessionEvent,
  type SessionState,
} from './sessionMachine';

/** Where a session survives a reload. The image and the state are stored apart. */
export interface SessionPersistence {
  loadState(): Promise<SessionState | null>;
  saveState(state: SessionState): Promise<void>;
  loadImage(): Promise<Blob | null>;
  saveImage(image: Blob | null): Promise<void>;
  /** Confirmed shots of a photo strip. Optional: without it a reload restarts the shots. */
  loadShots?(): Promise<Blob[] | null>;
  saveShots?(images: Blob[]): Promise<void>;
  clear(): Promise<void>;
}

/** IndexedDB persistence, one record set per template so kiosks never share state. */
export function indexedDbPersistence(templateId: string): SessionPersistence {
  const stateKey = `photobooth:${templateId}:session`;
  const imageKey = `photobooth:${templateId}:capture`;
  const shotsKey = `photobooth:${templateId}:shots`;
  return {
    loadState: async () => (await get<SessionState>(stateKey)) ?? null,
    saveState: (state) => set(stateKey, state),
    loadImage: async () => (await get<Blob>(imageKey)) ?? null,
    saveImage: (image) => (image ? set(imageKey, image) : del(imageKey)),
    loadShots: async () => (await get<Blob[]>(shotsKey)) ?? null,
    saveShots: (images) => (images.length ? set(shotsKey, images) : del(shotsKey)),
    clear: async () => {
      await Promise.all([del(stateKey), del(imageKey), del(shotsKey)]);
    },
  };
}

export function memoryPersistence(): SessionPersistence & { state: SessionState | null; image: Blob | null; shots: Blob[] } {
  return {
    state: null,
    image: null,
    shots: [],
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
    async clear() {
      this.state = null;
      this.image = null;
      this.shots = [];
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
  send(event: SessionEvent): void;
  /** Records a capture: keeps the original Blob untouched and moves to review. */
  setCapture(image: Blob, record: CaptureRecord): void;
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
      setState({ session: next, captureImage, shotImages });
      if (next.stage === 'welcome') {
        safely(persistence.clear());
        return;
      }
      safely(persistence.saveState(next));
      if (image !== undefined || dropImage) safely(persistence.saveImage(captureImage));
      if (shotImages !== current.shotImages && persistence.saveShots) safely(persistence.saveShots(shotImages));
    };

    return {
      session: initialSession(options.templateId, options.defaultLocale, options.shotCount ?? 1),
      hydrated: false,
      captureImage: null,
      shotImages: [],

      send(event) {
        apply(transition(getState().session, event));
      },

      setCapture(image, record) {
        const next = transition(getState().session, { type: 'CAPTURED', capture: record });
        if (next !== getState().session) apply(next, image);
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
            };
            const image = await persistence.loadImage();
            const shots = (await persistence.loadShots?.()) ?? [];
            const imagesPresent =
              withShots.stage === 'review' ? image !== null : shots.length === withShots.shots.length;
            const resumed = resumeSession(withShots, {
              now: now(),
              hasCaptureImage: imagesPresent,
              maxAgeMs: options.maxAgeMs ?? 15 * 60 * 1000,
            });
            setState({
              session: resumed,
              captureImage: resumed.capture ? image : null,
              shotImages: resumed.shots.length ? shots.slice(0, resumed.shots.length) : [],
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

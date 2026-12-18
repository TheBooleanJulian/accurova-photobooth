import { describe, expect, it, vi } from 'vitest';
import { blobToStored, normalizeStoredBlob, storedToBlob } from '../blobStore';
import {
  createPhotoStore,
  downloadSoftCopy,
  memoryPhotoStorage,
  PhotoStoreError,
  softCopyStem,
  type PhotoStorage,
} from '../photoStore';

const jpeg = (text: string) => new Blob([text], { type: 'image/jpeg' });
const thumb = async () => jpeg('thumb-bytes');

async function bytesOf(blob: Blob): Promise<string> {
  const stored = await blobToStored(blob);
  return new TextDecoder().decode(stored.bytes);
}

describe('blobStore', () => {
  it('round-trips bytes and type', async () => {
    const stored = await blobToStored(jpeg('photo-bytes'));
    expect(stored.type).toBe('image/jpeg');
    expect(await bytesOf(storedToBlob(stored))).toBe('photo-bytes');
  });

  it('accepts legacy raw Blobs and rejects lost bytes', async () => {
    expect(await bytesOf(normalizeStoredBlob(jpeg('legacy'))!)).toBe('legacy');
    expect(normalizeStoredBlob(new Blob([]))).toBeNull();
    expect(normalizeStoredBlob({ bytes: new ArrayBuffer(0), type: 'image/jpeg' })).toBeNull();
    expect(normalizeStoredBlob(undefined)).toBeNull();
    expect(normalizeStoredBlob('nope')).toBeNull();
  });
});

describe('photoStore (offline soft-copy vault)', () => {
  it('persists photo, thumbnail and metadata, readable after a fresh store instance', async () => {
    const storage = memoryPhotoStorage();
    const store = createPhotoStore(storage, { makeThumb: thumb, now: () => 1_700_000_000_000 });
    const meta = await store.savePhoto({ id: 'p1', templateId: 'lrdt', frameId: 'std', photo: jpeg('photo-1') });
    expect(meta).toMatchObject({ id: 'p1', hasSheet: false, savedPhotoAt: null });

    // A new store over the same storage stands in for a browser restart.
    const reopened = createPhotoStore(storage, { makeThumb: thumb });
    const stored = await reopened.getPhoto('p1');
    expect(stored).not.toBeNull();
    expect(await bytesOf(stored!.photo)).toBe('photo-1');
    expect(await bytesOf(stored!.thumb!)).toBe('thumb-bytes');
    expect(stored!.sheet).toBeNull();
    expect(await bytesOf((await reopened.getThumb('p1'))!)).toBe('thumb-bytes');
  });

  it('attaches the print sheet and persists saved flags', async () => {
    const store = createPhotoStore(memoryPhotoStorage(), { makeThumb: thumb, now: () => 42 });
    await store.savePhoto({ id: 'p1', templateId: 'lrdt', frameId: null, photo: jpeg('photo') });
    await store.attachSheet('p1', jpeg('sheet'));
    const stored = await store.getPhoto('p1');
    expect(stored!.meta.hasSheet).toBe(true);
    expect(await bytesOf(stored!.sheet!)).toBe('sheet');

    await store.markSaved('p1', 'photo', 100);
    await store.markSaved('p1', 'sheet', 200);
    const after = await store.getPhoto('p1');
    expect(after!.meta.savedPhotoAt).toBe(100);
    expect(after!.meta.savedSheetAt).toBe(200);
  });

  it('lists metadata newest-first per template', async () => {
    const store = createPhotoStore(memoryPhotoStorage(), { makeThumb: thumb });
    await store.savePhoto({ id: 'a', templateId: 'lrdt', frameId: null, photo: jpeg('a'), createdAt: 1 });
    await store.savePhoto({ id: 'b', templateId: 'lrdt', frameId: null, photo: jpeg('b'), createdAt: 3 });
    await store.savePhoto({ id: 'c', templateId: 'other', frameId: null, photo: jpeg('c'), createdAt: 2 });
    expect((await store.listMeta('lrdt')).map((m) => m.id)).toEqual(['b', 'a']);
  });

  it('surfaces storage refusal as a PhotoStoreError, never silent loss', async () => {
    const refusing: PhotoStorage = {
      ...memoryPhotoStorage(),
      putBytes: async () => {
        const error = new Error('full');
        error.name = 'QuotaExceededError';
        throw error;
      },
    };
    const store = createPhotoStore(refusing, { makeThumb: thumb });
    await expect(
      store.savePhoto({ id: 'p1', templateId: 'lrdt', frameId: null, photo: jpeg('photo') }),
    ).rejects.toMatchObject({ name: 'PhotoStoreError', code: 'quota' });
    await expect(
      store.savePhoto({ id: 'p1', templateId: 'lrdt', frameId: null, photo: jpeg('photo') }),
    ).rejects.toBeInstanceOf(PhotoStoreError);
  });

  it('downloads photo then sheet and marks both saved', async () => {
    const store = createPhotoStore(memoryPhotoStorage(), { makeThumb: thumb, now: () => 7 });
    await store.savePhoto({
      id: 'p1',
      templateId: 'lrdt',
      frameId: null,
      photo: jpeg('photo'),
      createdAt: new Date(2026, 11, 18, 11, 51, 5).getTime(),
    });
    await store.attachSheet('p1', jpeg('sheet'));
    const download = vi.fn();
    const sleep = vi.fn(async () => undefined);
    const result = await downloadSoftCopy(store, 'p1', { download, sleep });
    expect(result).toEqual({ photo: true, sheet: true });
    expect(download.mock.calls.map((c) => c[1])).toEqual([
      'accurova-photobooth-20261218-115105-photo.jpg',
      'accurova-photobooth-20261218-115105-sheet.jpg',
    ]);
    const after = await store.getPhoto('p1');
    expect(after!.meta.savedPhotoAt).not.toBeNull();
    expect(after!.meta.savedSheetAt).not.toBeNull();
  });

  it('reports a miss instead of throwing when the photo is not vaulted', async () => {
    const store = createPhotoStore(memoryPhotoStorage(), { makeThumb: thumb });
    expect(await downloadSoftCopy(store, 'missing', { download: vi.fn() })).toEqual({ photo: false, sheet: false });
  });
});

describe('softCopyStem', () => {
  it('formats a sortable timestamp stem', () => {
    expect(softCopyStem(new Date(2026, 0, 2, 3, 4, 5).getTime())).toBe('accurova-photobooth-20260102-030405');
  });
});

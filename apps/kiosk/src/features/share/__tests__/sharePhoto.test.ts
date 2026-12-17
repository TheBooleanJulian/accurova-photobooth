import { describe, expect, it, vi } from 'vitest';
import { shareFilesSupported, sharePhoto } from '../sharePhoto';

const jpeg = () => new Blob(['jpeg-bytes'], { type: 'image/jpeg' });

describe('shareFilesSupported', () => {
  it('is true when the browser can share files', () => {
    expect(shareFilesSupported({ share: vi.fn(), canShare: () => true } as unknown as Navigator)).toBe(true);
  });

  it('is false without share, without canShare, or when files are refused', () => {
    expect(shareFilesSupported({} as Navigator)).toBe(false);
    expect(shareFilesSupported({ share: vi.fn() } as unknown as Navigator)).toBe(false);
    expect(shareFilesSupported({ share: vi.fn(), canShare: () => false } as unknown as Navigator)).toBe(false);
  });
});

describe('sharePhoto', () => {
  it('shares the photo as a JPEG file', async () => {
    const share = vi.fn(async (_data: ShareData) => undefined);
    const nav = { share, canShare: () => true } as unknown as Navigator;
    await expect(sharePhoto(jpeg(), 'photobooth-photo.jpg', nav)).resolves.toBe('shared');
    const data = share.mock.calls[0]![0];
    expect(data.files).toHaveLength(1);
    expect(data.files![0]).toMatchObject({ name: 'photobooth-photo.jpg', type: 'image/jpeg' });
  });

  it('reports a dismissed share sheet as cancelled, not failed', async () => {
    const abort = new Error('dismissed');
    abort.name = 'AbortError';
    const nav = { share: vi.fn(async () => { throw abort; }), canShare: () => true } as unknown as Navigator;
    await expect(sharePhoto(jpeg(), 'x.jpg', nav)).resolves.toBe('cancelled');
  });

  it('reports unsupported when the browser cannot share files', async () => {
    await expect(sharePhoto(jpeg(), 'x.jpg', {} as Navigator)).resolves.toBe('unsupported');
    const refusing = { share: vi.fn(), canShare: () => false } as unknown as Navigator;
    await expect(sharePhoto(jpeg(), 'x.jpg', refusing)).resolves.toBe('unsupported');
    expect(refusing.share).not.toHaveBeenCalled();
  });
});

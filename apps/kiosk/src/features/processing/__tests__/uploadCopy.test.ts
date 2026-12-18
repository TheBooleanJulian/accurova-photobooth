import { describe, expect, it, vi } from 'vitest';
import { UPLOAD_MAX_EDGE, makeUploadCopy } from '../uploadCopy';

const big = new Blob(['x'.repeat(10_000)], { type: 'image/jpeg' });
const small = new Blob(['x'.repeat(100)], { type: 'image/jpeg' });

const deps = (width: number, height: number, encoded: Blob) => ({
  decode: vi.fn(async () => ({ source: {} as CanvasImageSource, width, height, close: vi.fn() })),
  encode: vi.fn(async () => encoded),
});

describe('makeUploadCopy', () => {
  it('downscales an oversized capture to the upload cap', async () => {
    const d = deps(4032, 3024, small);
    await expect(makeUploadCopy(big, d)).resolves.toBe(small);
    expect(d.encode).toHaveBeenCalledWith(expect.anything(), UPLOAD_MAX_EDGE, 1536);
  });

  it('returns the original when it is already within the cap', async () => {
    const d = deps(1920, 1080, small);
    await expect(makeUploadCopy(big, d)).resolves.toBe(big);
    expect(d.encode).not.toHaveBeenCalled();
  });

  it('returns the original when re-encoding would not shrink it', async () => {
    const d = deps(4032, 3024, new Blob(['x'.repeat(20_000)], { type: 'image/jpeg' }));
    await expect(makeUploadCopy(big, d)).resolves.toBe(big);
  });

  it('falls back to the original when decoding fails', async () => {
    const d = {
      decode: vi.fn(async () => {
        throw new Error('no decoder here');
      }),
      encode: vi.fn(async () => small),
    };
    await expect(makeUploadCopy(big, d)).resolves.toBe(big);
  });
});

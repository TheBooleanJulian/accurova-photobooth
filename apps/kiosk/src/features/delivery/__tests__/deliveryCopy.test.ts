import { describe, expect, it, vi } from 'vitest';
import {
  DELIVERY_MAX_EDGE,
  deliverySize,
  makeDeliveryCopy,
  type DecodedImage,
} from '../deliveryCopy';

const jpegOf = (bytes: number) => new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });

describe('deliverySize', () => {
  it('caps the long edge at 1200 and keeps the aspect ratio', () => {
    expect(deliverySize(1630, 2172)).toEqual({ width: 901, height: 1200 });
    expect(deliverySize(2172, 1630)).toEqual({ width: 1200, height: 901 });
    expect(DELIVERY_MAX_EDGE).toBe(1200);
  });

  it('never upscales a smaller image', () => {
    expect(deliverySize(1080, 1350)).toEqual({ width: 960, height: 1200 });
    expect(deliverySize(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it('honours a custom cap and stays at least 1px', () => {
    expect(deliverySize(4000, 10, 1000)).toEqual({ width: 1000, height: 3 });
    expect(deliverySize(3, 4000, 100)).toEqual({ width: 1, height: 100 });
  });
});

describe('makeDeliveryCopy', () => {
  const decode =
    (width: number, height: number) =>
    async (): Promise<DecodedImage> => ({ source: {} as CanvasImageSource, width, height });

  it('re-encodes at the capped size', async () => {
    const original = jpegOf(900_000);
    const copy = jpegOf(300_000);
    const encode = vi.fn(async () => copy);
    const result = await makeDeliveryCopy(original, { decode: decode(1630, 2172), encode });
    expect(encode).toHaveBeenCalledWith(expect.anything(), 901, 1200);
    expect(result).toBe(copy);
  });

  it('honours a harder retry cap when asked', async () => {
    const original = jpegOf(900_000);
    const encode = vi.fn(async () => jpegOf(200_000));
    await makeDeliveryCopy(original, { decode: decode(1630, 2172), encode }, { maxEdge: 900, quality: 0.75 });
    expect(encode).toHaveBeenCalledWith(expect.anything(), 675, 900);
  });

  it('keeps the original when the re-encode would be larger', async () => {
    const original = jpegOf(50_000);
    const result = await makeDeliveryCopy(original, {
      decode: decode(800, 600),
      encode: async () => jpegOf(80_000),
    });
    expect(result).toBe(original);
  });

  it('falls back to the original when decoding fails', async () => {
    const original = jpegOf(1234);
    const result = await makeDeliveryCopy(original, {
      decode: async () => {
        throw new Error('no bitmap here');
      },
    });
    expect(result).toBe(original);
  });

  it('falls back to the original when encoding fails', async () => {
    const original = jpegOf(1234);
    const result = await makeDeliveryCopy(original, {
      decode: decode(2000, 2000),
      encode: async () => {
        throw new Error('canvas gone');
      },
    });
    expect(result).toBe(original);
  });
});

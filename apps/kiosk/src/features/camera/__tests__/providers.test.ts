import { describe, expect, it, vi } from 'vitest';
import { CameraManager } from '../CameraManager';
import { ImageCaptureProvider, type ImageCaptureLike } from '../ImageCaptureProvider';
import { NativeCaptureProvider } from '../NativeCaptureProvider';
import { SimulatedCaptureProvider } from '../SimulatedCaptureProvider';
import { drawFrame, StreamCaptureProvider, type FrameContext } from '../StreamCaptureProvider';
import { frontFramesMirrored } from '../mirroredFrames';
import { CameraError } from '../types';
import { FakeTrack, fakeMediaDevices, jpeg } from './fakes';

async function liveManager(...tracks: FakeTrack[]) {
  const devices = fakeMediaDevices(...(tracks.length ? tracks : [new FakeTrack()]));
  const manager = new CameraManager(
    () => devices,
    () => true,
  );
  await manager.start();
  return manager;
}

describe('StreamCaptureProvider (simulated)', () => {
  it('captures at the video frame size and never claims to be a native still', async () => {
    const manager = await liveManager();
    const encode = vi.fn(async () => jpeg(1234));
    // Portrait frame from a landscape track: the <video> is the source of truth.
    const video = { videoWidth: 1080, videoHeight: 1920, readyState: 4 };
    const provider = new StreamCaptureProvider(manager, () => video, { encode });

    const image = await provider.capture();
    expect(image).toMatchObject({
      width: 1080,
      height: 1920,
      captureMethod: 'stream',
      mimeType: 'image/jpeg',
      fileSize: 1234,
    });
    expect(image.metadata?.nativeStill).toBe(false);
    expect(encode).toHaveBeenCalledWith(video, 'image/jpeg', 0.95);

    const caps = await provider.getCapabilities();
    expect(caps).toMatchObject({ supported: true, automated: true, nativeStill: false });
  });

  it('reports the type the browser actually produced', async () => {
    const manager = await liveManager();
    const png = new Blob(['x'], { type: 'image/png' });
    const provider = new StreamCaptureProvider(manager, () => ({ videoWidth: 2, videoHeight: 2, readyState: 4 }), {
      mimeType: 'image/webp',
      encode: async () => png,
    });
    expect((await provider.capture()).mimeType).toBe('image/png');
  });

  it('refuses to capture without a live stream or a decoded frame', async () => {
    const manager = await liveManager();
    const encode = vi.fn();
    const noFrame = new StreamCaptureProvider(manager, () => ({ videoWidth: 0, videoHeight: 0, readyState: 1 }), {
      encode,
    });
    await expect(noFrame.capture()).rejects.toMatchObject({ code: 'not-ready' });

    manager.stop();
    const stopped = new StreamCaptureProvider(manager, () => ({ videoWidth: 10, videoHeight: 10, readyState: 4 }), {
      encode,
    });
    await expect(stopped.capture()).rejects.toMatchObject({ code: 'not-ready' });
    expect((await stopped.getCapabilities()).supported).toBe(false);
    expect(encode).not.toHaveBeenCalled();
  });
});

describe('ImageCaptureProvider (simulated)', () => {
  const measure = async () => ({ width: 3088, height: 2316 });

  function fakeImageCapture(impl: Partial<ImageCaptureLike> = {}) {
    const takePhoto = vi.fn(impl.takePhoto ?? (async () => jpeg(9000)));
    const instances: MediaStreamTrack[] = [];
    class Fake implements ImageCaptureLike {
      constructor(track: MediaStreamTrack) {
        instances.push(track);
      }
      takePhoto = takePhoto;
      getPhotoCapabilities =
        impl.getPhotoCapabilities ?? (async () => ({ imageWidth: { max: 3088 }, imageHeight: { max: 2316 } }));
    }
    return { Fake, takePhoto, instances };
  }

  it('is unsupported when the browser has no ImageCapture', async () => {
    const provider = new ImageCaptureProvider(await liveManager(), { ImageCapture: undefined, measure });
    await provider.initialize();
    expect(await provider.getCapabilities()).toMatchObject({ supported: false, nativeStill: true });
    await expect(provider.capture()).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('takes a still at the largest reported photo size and measures the real file', async () => {
    const { Fake, takePhoto } = fakeImageCapture();
    const provider = new ImageCaptureProvider(await liveManager(), { ImageCapture: Fake, measure });
    await provider.initialize();

    expect(await provider.getCapabilities()).toMatchObject({ supported: true, maxWidth: 3088, maxHeight: 2316 });
    const image = await provider.capture();
    expect(takePhoto).toHaveBeenCalledWith({ imageWidth: 3088, imageHeight: 2316 });
    expect(image).toMatchObject({ width: 3088, height: 2316, captureMethod: 'imagecapture', fileSize: 9000 });
    expect(image.metadata?.nativeStill).toBe(true);
  });

  it('retries with browser defaults when explicit photo sizes are rejected', async () => {
    const takePhoto = vi.fn().mockRejectedValueOnce(new Error('bad settings')).mockResolvedValueOnce(jpeg());
    const { Fake } = fakeImageCapture({ takePhoto });
    const provider = new ImageCaptureProvider(await liveManager(), { ImageCapture: Fake, measure });
    const image = await provider.capture();
    expect(takePhoto).toHaveBeenCalledTimes(2);
    expect(takePhoto.mock.calls[1]).toEqual([]);
    expect(image.metadata?.requestedMaxPhotoSize).toBe(false);
  });

  it('surfaces a failure instead of silently falling back to a stream frame', async () => {
    const { Fake } = fakeImageCapture({
      takePhoto: async () => {
        throw new Error('camera busy');
      },
      getPhotoCapabilities: async () => ({}),
    });
    const provider = new ImageCaptureProvider(await liveManager(), { ImageCapture: Fake, measure });
    await expect(provider.capture()).rejects.toThrow(/takePhoto\(\) failed: camera busy/);
  });

  it('rebinds to the new track after the stream restarts', async () => {
    const first = new FakeTrack();
    const second = new FakeTrack();
    const manager = await liveManager(first, second);
    const { Fake, instances } = fakeImageCapture();
    const provider = new ImageCaptureProvider(manager, { ImageCapture: Fake, measure });
    await provider.initialize();
    await manager.restart();
    await provider.capture();
    expect(instances).toEqual([first, second]);
  });
});

describe('NativeCaptureProvider (simulated)', () => {
  it('returns the picked file untouched and is never automated', async () => {
    const file = new File([new Uint8Array(5000)], 'IMG_0001.jpg', { type: 'image/jpeg' });
    const pick = vi.fn(async () => file);
    const provider = new NativeCaptureProvider({
      facing: 'user',
      pick,
      measure: async () => ({ width: 2316, height: 3088 }),
    });
    const image = await provider.capture();
    expect(pick).toHaveBeenCalledWith('user');
    expect(image.blob).toBe(file);
    expect(image).toMatchObject({ width: 2316, height: 3088, captureMethod: 'native', fileSize: 5000 });
    expect((await provider.getCapabilities()).automated).toBe(false);
  });

  it('propagates cancellation', async () => {
    const provider = new NativeCaptureProvider({
      pick: async () => {
        throw new CameraError('cancelled', 'dismissed');
      },
    });
    await expect(provider.capture()).rejects.toMatchObject({ code: 'cancelled' });
  });
});

/** A 2D context fake that tracks the current transform and where drawImage lands. */
class FakeFrameContext implements FrameContext {
  private m = [1, 0, 0, 1, 0, 0]; // a, b, c, d, e, f
  private stack: number[][] = [];
  drawn: Array<{ left: number; right: number; sourceLeftAt: number; sourceRightAt: number }> = [];

  save() {
    this.stack.push([...this.m]);
  }
  restore() {
    this.m = this.stack.pop() ?? this.m;
  }
  translate(x: number, y: number) {
    const [a, b, c, d, e, f] = this.m;
    this.m = [a!, b!, c!, d!, a! * x + c! * y + e!, b! * x + d! * y + f!];
  }
  scale(x: number, y: number) {
    const [a, b, c, d, e, f] = this.m;
    this.m = [a! * x, b! * x, c! * y, d! * y, e!, f!];
  }
  drawImage(_source: CanvasImageSource, dx: number, _dy: number, dw: number) {
    const x0 = this.mapX(dx);
    const x1 = this.mapX(dx + dw);
    this.drawn.push({
      left: Math.min(x0, x1),
      right: Math.max(x0, x1),
      sourceLeftAt: x0,
      sourceRightAt: x1,
    });
  }
  /** Where a source pixel column lands on the canvas. */
  mapX(x: number): number {
    return this.m[0]! * x + this.m[4]!;
  }
}

describe('drawFrame orientation', () => {
  const source = {} as CanvasImageSource;

  it('draws unmirrored frames straight through', () => {
    const ctx = new FakeFrameContext();
    drawFrame(ctx, source, 1080, 1920, false);
    expect(ctx.drawn).toEqual([{ left: 0, right: 1080, sourceLeftAt: 0, sourceRightAt: 1080 }]);
    expect(ctx.mapX(0)).toBe(0); // transform restored afterwards
  });

  it('un-mirrors a mirrored source: the left edge lands on the right', () => {
    const ctx = new FakeFrameContext();
    drawFrame(ctx, source, 1080, 1920, true);
    // The image still fills the canvas, but reversed: an asymmetric marker
    // (text, a raised hand) at the source's left appears at the right,
    // which is what turns an iOS-mirrored frame back to true orientation.
    expect(ctx.drawn).toEqual([{ left: 0, right: 1080, sourceLeftAt: 1080, sourceRightAt: 0 }]);
    expect(ctx.mapX(0)).toBe(0); // save/restore leaves no transform behind
  });
});

describe('frontFramesMirrored', () => {
  it('is true on iOS, including iPadOS desktop-UA', () => {
    expect(frontFramesMirrored({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5 })).toBe(true);
    expect(frontFramesMirrored({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 })).toBe(true);
    expect(frontFramesMirrored({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
  });

  it('is false on Android and desktop', () => {
    expect(frontFramesMirrored({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', platform: 'Linux armv8l', maxTouchPoints: 5 })).toBe(false);
    expect(frontFramesMirrored({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    expect(frontFramesMirrored({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', maxTouchPoints: 0 })).toBe(false);
  });
});

describe('StreamCaptureProvider flipHorizontal', () => {
  it('records the un-mirroring in capture metadata', async () => {
    const manager = await liveManager();
    const provider = new StreamCaptureProvider(manager, () => ({ videoWidth: 1080, videoHeight: 1920, readyState: 4 }), {
      encode: async () => jpeg(10),
      flipHorizontal: true,
    });
    const image = await provider.capture();
    expect(image.metadata?.flippedHorizontal).toBe(true);
  });
});

describe('SimulatedCaptureProvider', () => {
  it('tags its output as simulated', async () => {
    const provider = new SimulatedCaptureProvider({ width: 3000, height: 4000 });
    const image = await provider.capture();
    expect(image.metadata).toEqual({ simulated: true });
    expect(image.width).toBe(3000);
    await provider.dispose();
    expect(provider.disposed).toBe(true);
  });
});

describe('drawFrame raster orientation (asymmetric pattern)', () => {
  /** A 4-pixel rasterizer: applies the transform to each source pixel for real. */
  class RasterContext implements FrameContext {
    pixels = [0, 0, 0, 0];
    private a = 1;
    private e = 0;
    private stack: Array<[number, number]> = [];
    save() {
      this.stack.push([this.a, this.e]);
    }
    restore() {
      const s = this.stack.pop();
      if (s) [this.a, this.e] = s;
    }
    translate(x: number) {
      this.e += this.a * x;
    }
    scale(x: number) {
      this.a *= x;
    }
    drawImage(source: CanvasImageSource, dx: number, _dy: number, dw: number) {
      const src = (source as unknown as { pixels: number[] }).pixels;
      src.forEach((value, i) => {
        const dest = Math.floor(this.a * (dx + (i + 0.5) * (dw / src.length)) + this.e);
        this.pixels[dest] = value;
      });
    }
  }

  const pattern = { pixels: [1, 2, 3, 4] } as unknown as CanvasImageSource;

  it('keeps pixel order for true-orientation frames', () => {
    const ctx = new RasterContext();
    drawFrame(ctx, pattern, 4, 1, false);
    expect(ctx.pixels).toEqual([1, 2, 3, 4]);
  });

  it('reverses pixel order when un-mirroring — the shared capture both frames use', () => {
    // Capture happens once, before either frame is composed, so this single
    // reversal is what makes the strip AND the standard card true orientation.
    const ctx = new RasterContext();
    drawFrame(ctx, pattern, 4, 1, true);
    expect(ctx.pixels).toEqual([4, 3, 2, 1]);
  });
});

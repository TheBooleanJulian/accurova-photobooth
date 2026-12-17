import type { CameraManager } from './CameraManager';
import { CameraError, type CameraCapabilities, type CameraCaptureProvider, type CapturedImage } from './types';

export interface FrameSource {
  videoWidth: number;
  videoHeight: number;
  readyState: number;
}

/** Encodes the current frame of `source` at its full intrinsic size. */
export type FrameEncoder = (source: FrameSource, mimeType: string, quality: number) => Promise<Blob>;

/** The slice of a 2D context `drawFrame` needs; a fake can stand in for tests. */
export interface FrameContext {
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  drawImage(source: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
}

/**
 * Draws one video frame into a width×height context. With `flipHorizontal`
 * the frame is mirrored back to true orientation: iOS hands front-camera
 * frames to canvas already mirrored (the preview's CSS flip hides that
 * while posing), so without this the finished photo comes out reversed.
 */
export function drawFrame(
  ctx: FrameContext,
  source: CanvasImageSource,
  width: number,
  height: number,
  flipHorizontal: boolean,
): void {
  ctx.save();
  if (flipHorizontal) {
    ctx.translate(width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, 0, 0, width, height);
  ctx.restore();
}

/** A FrameEncoder that draws through `drawFrame`, optionally un-mirroring the frame. */
export function makeCanvasFrameEncoder(flipHorizontal = false): FrameEncoder {
  return (source, mimeType, quality) =>
    new Promise((resolve, reject) => {
      const canvas = document.createElement('canvas');
      canvas.width = source.videoWidth;
      canvas.height = source.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new CameraError('unknown', 'Canvas 2D is unavailable.'));
      drawFrame(ctx, source as HTMLVideoElement, canvas.width, canvas.height, flipHorizontal);
      canvas.toBlob(
        (blob) => {
          // Release the backing store promptly; iPadOS has a tight canvas memory budget.
          canvas.width = 0;
          canvas.height = 0;
          if (blob) resolve(blob);
          else reject(new CameraError('unknown', 'The frame could not be encoded.'));
        },
        mimeType,
        quality,
      );
    });
}

export const canvasFrameEncoder: FrameEncoder = makeCanvasFrameEncoder(false);

export interface StreamCaptureOptions {
  mimeType?: string;
  quality?: number;
  encode?: FrameEncoder;
  /**
   * Un-mirror the captured frame. Set when the platform delivers
   * front-camera frames already mirrored (iOS; see mirroredFrames).
   * The live preview keeps its own CSS mirror either way.
   */
  flipHorizontal?: boolean;
}

/**
 * Secondary capture path: grabs one frame of the preview stream.
 * The result is a VIDEO FRAME at the stream's resolution. It is always
 * labelled `stream` and must never be presented as a native still photograph.
 */
export class StreamCaptureProvider implements CameraCaptureProvider {
  readonly method = 'stream' as const;
  private readonly mimeType: string;
  private readonly quality: number;
  private readonly encode: FrameEncoder;
  private readonly flipHorizontal: boolean;

  constructor(
    private readonly manager: CameraManager,
    private readonly getVideo: () => FrameSource | null,
    options: StreamCaptureOptions = {},
  ) {
    this.mimeType = options.mimeType ?? 'image/jpeg';
    this.quality = options.quality ?? 0.95;
    this.flipHorizontal = options.flipHorizontal ?? false;
    this.encode = options.encode ?? makeCanvasFrameEncoder(this.flipHorizontal);
  }

  async initialize(): Promise<void> {}

  async getCapabilities(): Promise<CameraCapabilities> {
    const info = this.manager.getInfo();
    const live = this.manager.isLive();
    return {
      method: this.method,
      supported: live,
      automated: true,
      nativeStill: false,
      maxWidth: info?.maxWidth ?? info?.width,
      maxHeight: info?.maxHeight ?? info?.height,
      note: live
        ? 'Video frame at stream resolution, not a native still photograph.'
        : 'Start the camera stream first.',
    };
  }

  async capture(): Promise<CapturedImage> {
    const video = this.getVideo();
    // readyState 2 = HAVE_CURRENT_DATA: a frame is available to draw.
    if (!this.manager.isLive() || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      throw new CameraError('not-ready', 'The camera preview has no frame to capture yet.');
    }
    const width = video.videoWidth;
    const height = video.videoHeight;
    const blob = await this.encode(video, this.mimeType, this.quality);
    const info = this.manager.getInfo();
    return {
      blob,
      width,
      height,
      // Browsers silently fall back to PNG for unsupported types: report what we got.
      mimeType: blob.type || this.mimeType,
      fileSize: blob.size,
      captureMethod: this.method,
      metadata: {
        nativeStill: false,
        encoderQuality: this.quality,
        flippedHorizontal: this.flipHorizontal,
        trackWidth: info?.width,
        trackHeight: info?.height,
        frameRate: info?.frameRate,
        cameraLabel: info?.label,
      },
    };
  }

  async dispose(): Promise<void> {}
}

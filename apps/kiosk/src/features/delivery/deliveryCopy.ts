/**
 * The delivery copy: a downscaled JPEG for the upload that produces the
 * visitor's QR download link.
 *
 * The composed photograph is print-resolution (long edge ~2172 px), and
 * uploading it over weak venue WiFi left the result screen sitting on
 * "Your download link is on its way". The download only needs a
 * phone-friendly copy, so delivery uploads this instead — long edge capped
 * at 1200 px, quality 0.8 (field fix v0.1.18: on a weak hotspot a ~500 KB
 * upload repeatedly died against the request timeout; ~200 KB lands) —
 * while the full-resolution blob stays on the device for printing and
 * Recent-photo reprints.
 *
 * Failure-safe: if decoding or encoding is unavailable or fails, the
 * original blob is returned, so delivery is never blocked by the downscale.
 */

export const DELIVERY_MAX_EDGE = 1200;
export const DELIVERY_QUALITY = 0.8;
/** A delivery copy bigger than this is regenerated smaller before upload. */
export const DELIVERY_MAX_BYTES = 700_000;
/** Second-pass sizing when the first copy is still too heavy for the link. */
export const DELIVERY_RETRY_MAX_EDGE = 900;
export const DELIVERY_RETRY_QUALITY = 0.75;

/** Scales width×height so the long edge is at most `maxEdge`; never upscales. */
export function deliverySize(
  width: number,
  height: number,
  maxEdge: number = DELIVERY_MAX_EDGE,
): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  close?: () => void;
}

export interface DeliveryCopyDeps {
  decode?: (blob: Blob) => Promise<DecodedImage>;
  encode?: (image: DecodedImage, width: number, height: number) => Promise<Blob>;
}

const decodeWithBitmap = async (blob: Blob): Promise<DecodedImage> => {
  const bitmap = await createImageBitmap(blob);
  return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
};

const encodeWithCanvas =
  (quality: number) =>
  (image: DecodedImage, width: number, height: number): Promise<Blob> =>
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
          else reject(new Error('The delivery copy could not be encoded.'));
        },
        'image/jpeg',
        quality,
      );
    });

export interface DeliveryCopyOptions {
  maxEdge?: number;
  quality?: number;
}

/**
 * Returns a delivery-sized JPEG copy of `blob`, or `blob` itself when it is
 * already small enough that re-encoding would not shrink it, or when the
 * downscale cannot run here.
 */
export async function makeDeliveryCopy(
  blob: Blob,
  deps: DeliveryCopyDeps = {},
  options: DeliveryCopyOptions = {},
): Promise<Blob> {
  const decode = deps.decode ?? decodeWithBitmap;
  const encode = deps.encode ?? encodeWithCanvas(options.quality ?? DELIVERY_QUALITY);
  let image: DecodedImage | undefined;
  try {
    image = await decode(blob);
    const size = deliverySize(image.width, image.height, options.maxEdge ?? DELIVERY_MAX_EDGE);
    const copy = await encode(image, size.width, size.height);
    // A re-encode that grew the file (tiny or already-lean originals) helps nobody.
    return copy.size < blob.size ? copy : blob;
  } catch {
    return blob;
  } finally {
    image?.close?.();
  }
}

import { deliverySize, type DeliveryCopyDeps, type DecodedImage } from '../delivery/deliveryCopy';

/**
 * The upload copy: a downscaled JPEG for the capture sent to server-side
 * background removal.
 *
 * The camera capture is full-resolution; uploading it untouched over a
 * shaky venue hotspot is where server-side compose stalls. Segmentation
 * does not need every pixel — the foreground returns at upload resolution
 * and is composited onto a 2172 px canvas, so a 2048 px long edge at
 * quality 0.85 keeps the cut-out crisp while roughly halving the bytes on
 * the wire. The original capture stays on the device for the raw-photo
 * fallback and on-device paths.
 *
 * Failure-safe, like the delivery copy: if decoding or encoding fails, the
 * original blob is returned, so the upload is never blocked by the
 * downscale.
 */

export const UPLOAD_MAX_EDGE = 2048;
export const UPLOAD_QUALITY = 0.85;

const decodeWithBitmap = async (blob: Blob): Promise<DecodedImage> => {
  const bitmap = await createImageBitmap(blob);
  return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
};

const encodeWithCanvas = (image: DecodedImage, width: number, height: number): Promise<Blob> =>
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
        else reject(new Error('The upload copy could not be encoded.'));
      },
      'image/jpeg',
      UPLOAD_QUALITY,
    );
  });

/**
 * Returns an upload-sized JPEG copy of `blob`, or `blob` itself when it is
 * already within the size cap, when re-encoding would not shrink it, or
 * when the downscale cannot run here.
 */
export async function makeUploadCopy(blob: Blob, deps: DeliveryCopyDeps = {}): Promise<Blob> {
  const decode = deps.decode ?? decodeWithBitmap;
  const encode = deps.encode ?? encodeWithCanvas;
  let image: DecodedImage | undefined;
  try {
    image = await decode(blob);
    if (Math.max(image.width, image.height) <= UPLOAD_MAX_EDGE) return blob;
    const size = deliverySize(image.width, image.height, UPLOAD_MAX_EDGE);
    const copy = await encode(image, size.width, size.height);
    return copy.size < blob.size ? copy : blob;
  } catch {
    return blob;
  } finally {
    image?.close?.();
  }
}

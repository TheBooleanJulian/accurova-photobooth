import { coverCrop, coverCropNormalized, type Drawable } from '@accurova/image-engine';
import { ApiError } from '../../services/api';

/**
 * Background removal on the tablet itself (MediaPipe selfie multiclass model),
 * so no GPU server is needed. The model runs on a downscaled copy; its soft
 * mask is then scaled up and applied to the full-resolution capture.
 */

/**
 * On by default. A build with VITE_SEGMENTATION=server uses the API's segmenter
 * instead (CI does, because its fake camera shows no person).
 */
export const ON_DEVICE = import.meta.env.VITE_SEGMENTATION !== 'server';

const VERSION = '1.2.3'; // keep in step with @mediapipe/tasks-vision in package.json
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite';

/** Longest edge the model sees. Larger is slower and barely sharper (the model is 256 px). */
const WORK_EDGE = 1024;
/** Longest edge of a cut-out. Final images are 2172 px tall; more only costs tablet memory. */
const CUTOUT_EDGE = 1800;

type Segmenter = import('@mediapipe/tasks-vision').ImageSegmenter;
const segmenters: Partial<Record<'IMAGE' | 'VIDEO', Promise<Segmenter>>> = {};

/** Loads (once) and returns the segmenter. Call early to hide the download. */
export function loadSegmenter(mode: 'IMAGE' | 'VIDEO' = 'IMAGE'): Promise<Segmenter> {
  segmenters[mode] ??= (async () => {
    const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision');
    const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: mode,
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    });
    try {
      return await ImageSegmenter.createFromOptions(fileset, options('GPU'));
    } catch {
      return ImageSegmenter.createFromOptions(fileset, options('CPU'));
    }
  })();
  const pending = segmenters[mode]!;
  pending.catch(() => delete segmenters[mode]); // allow a retry after a failed download
  return pending;
}

/** Soft edge: below `lo` is background, above `hi` is person, linear in between. */
const edge = (p: number, lo = 0.35, hi = 0.65) => (p <= lo ? 0 : p >= hi ? 1 : (p - lo) / (hi - lo));

/**
 * Turns a person-probability map into an alpha canvas and the person's bounds.
 * `personProbability(i)` returns 0..1 for pixel i of a w×h map.
 */
export function maskToAlpha(
  w: number,
  h: number,
  personProbability: (i: number) => number,
): { alpha: ImageData; box: [number, number, number, number] | null } {
  const alpha = new ImageData(w, h);
  let left = w, top = h, right = -1, bottom = -1;
  let count = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const p = personProbability(i);
      const a = edge(p);
      alpha.data[i * 4 + 3] = Math.round(a * 255);
      if (p > 0.5) {
        count++;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  // Fewer than 1 % of pixels look like a person: nobody is in the picture.
  if (count < w * h * 0.01) return { alpha, box: null };
  return { alpha, box: [left, top, right + 1, bottom + 1] };
}

function canvas(width: number, height: number) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

/** Person probability for pixel i: 1 minus the model's background confidence. */
function personFrom(masks: import('@mediapipe/tasks-vision').MPMask[]) {
  const background = masks[0]!.getAsFloat32Array();
  return (i: number) => 1 - background[i]!;
}

export interface Cutout {
  foreground: Drawable<CanvasImageSource>;
  subjectBox: [number, number, number, number];
}

/** Removes the background from a capture. Rejects with a `no-subject` job failure when nobody is found. */
export async function removeBackground(capture: Blob): Promise<Cutout> {
  const segmenter = await loadSegmenter('IMAGE');
  const bitmap = await createImageBitmap(capture);
  const { width, height } = bitmap;
  const scale = Math.min(1, WORK_EDGE / Math.max(width, height));
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);

  const small = canvas(w, h);
  small.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
  const result = segmenter.segment(small);
  const masks = result.confidenceMasks;
  if (!masks?.length) {
    result.close();
    throw new ApiError('job-failed', 'Segmentation returned no mask.', undefined, 'internal-error');
  }
  const { alpha, box } = maskToAlpha(masks[0]!.width, masks[0]!.height, personFrom(masks));
  const maskW = masks[0]!.width;
  const maskH = masks[0]!.height;
  result.close();
  if (!box) throw new ApiError('job-failed', 'Nobody was found in the photo.', undefined, 'no-subject');

  const alphaCanvas = canvas(maskW, maskH);
  alphaCanvas.getContext('2d')!.putImageData(alpha, 0, 0);

  // The cut-out: the photo, kept only where the (smoothly upscaled) mask is opaque.
  const k = Math.min(1, CUTOUT_EDGE / Math.max(width, height));
  const ow = Math.round(width * k);
  const oh = Math.round(height * k);
  const out = canvas(ow, oh);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, ow, oh);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(alphaCanvas, 0, 0, ow, oh);
  ctx.globalCompositeOperation = 'source-over';
  bitmap.close();

  const sx = ow / maskW;
  const sy = oh / maskH;
  return {
    foreground: { source: out, width: ow, height: oh },
    subjectBox: [
      Math.floor(box[0] * sx),
      Math.floor(box[1] * sy),
      Math.min(ow, Math.ceil(box[2] * sx)),
      Math.min(oh, Math.ceil(box[3] * sy)),
    ],
  };
}

const cutouts = new WeakMap<Blob, Promise<Cutout>>();

/** removeBackground, done once per photo: the review screen and processing share the result. */
export function cutout(capture: Blob): Promise<Cutout> {
  let pending = cutouts.get(capture);
  if (!pending) {
    pending = removeBackground(capture);
    cutouts.set(capture, pending);
    pending.catch(() => cutouts.delete(capture));
  }
  return pending;
}

export interface LiveLayout {
  /** Width / height of the frame window this shot goes into. */
  aspect: number;
}

export interface LiveWork {
  small: HTMLCanvasElement;
  alpha: HTMLCanvasElement;
  person: HTMLCanvasElement;
}

export function liveWork(): LiveWork {
  return { small: canvas(1, 1), alpha: canvas(1, 1), person: canvas(1, 1) };
}

/**
 * Live preview: segments one video frame and draws exactly what this shot's
 * frame window will show (WYSIWYG): the backdrop cover-cropped to the
 * window with the shared coverCrop, and the visitor mapped by the same
 * normalised capture crop the final compose applies (placeCapture) — no
 * auto-centring, no auto-scaling. The crop is computed from the VIDEO
 * frame's geometry and applied as fractions to the mask-sized person
 * canvas, so preview and final agree at any resolution. `mirror` flips
 * the video frame before segmentation for a selfie-style view; callers
 * pass the platform-corrected flip (see previewCanvasFlip) so the
 * preview is mirrored exactly once. `mirrorBackdrop` flips the backdrop
 * horizontally so the whole scene reads as a selfie mirror; it is
 * independent of `mirror` because iOS video pixels already arrive mirrored.
 * Captured frames never pass through here and stay un-mirrored. Returns
 * false when it could not draw (model still loading).
 */
export async function drawLivePreview(
  video: HTMLVideoElement,
  target: HTMLCanvasElement,
  backdrop: HTMLImageElement | null,
  work: LiveWork,
  timestamp: number,
  mirror: boolean,
  layout: LiveLayout,
  mirrorBackdrop = false,
): Promise<boolean> {
  if (video.readyState < 2 || !video.videoWidth) return false;
  const segmenter = await loadSegmenter('VIDEO');
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const scale = Math.min(1, 512 / Math.max(vw, vh));
  const w = Math.round(vw * scale);
  const h = Math.round(vh * scale);
  resize(work.small, w, h);
  const sctx = work.small.getContext('2d')!;
  sctx.save();
  if (mirror) {
    sctx.translate(w, 0);
    sctx.scale(-1, 1);
  }
  sctx.drawImage(video, 0, 0, w, h);
  sctx.restore();

  const result = segmenter.segmentForVideo(work.small, timestamp);
  const masks = result.confidenceMasks;
  if (!masks?.length) {
    result.close();
    return false;
  }
  const mw = masks[0]!.width;
  const mh = masks[0]!.height;
  const { alpha, box } = maskToAlpha(mw, mh, personFrom(masks));
  result.close();
  resize(work.alpha, mw, mh);
  work.alpha.getContext('2d')!.putImageData(alpha, 0, 0);

  // The visitor alone, on transparency.
  resize(work.person, mw, mh);
  const pctx = work.person.getContext('2d')!;
  pctx.globalCompositeOperation = 'source-over';
  pctx.clearRect(0, 0, mw, mh);
  pctx.drawImage(work.small, 0, 0, mw, mh);
  pctx.globalCompositeOperation = 'destination-in';
  pctx.drawImage(work.alpha, 0, 0);
  pctx.globalCompositeOperation = 'source-over';

  // The window, at a comfortable preview resolution.
  const H = 1100;
  const W = Math.round(H * layout.aspect);
  resize(target, W, H);
  const ctx = target.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  if (backdrop && backdrop.naturalWidth) {
    const crop = coverCrop({ width: backdrop.naturalWidth, height: backdrop.naturalHeight }, { width: W, height: H });
    ctx.save();
    if (mirrorBackdrop) {
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(backdrop, crop.x, crop.y, crop.width, crop.height, 0, 0, W, H);
    ctx.restore();
  } else {
    ctx.fillStyle = '#F7F0E3';
    ctx.fillRect(0, 0, W, H);
  }
  if (box) {
    // The person canvas is a mask-sized copy of the video frame. Map it
    // with the video frame's normalised window crop — the identical
    // fractions placeCapture applies to the full-resolution capture — so
    // the guest's framing (position and size in the window) matches the
    // final photo pixel-for-pixel in normalised terms.
    const crop = coverCropNormalized({ width: vw, height: vh }, { width: W, height: H });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(work.person, crop.x * mw, crop.y * mh, crop.width * mw, crop.height * mh, 0, 0, W, H);
  }
  return true;
}

function resize(c: HTMLCanvasElement, width: number, height: number) {
  if (c.width !== width || c.height !== height) {
    c.width = width;
    c.height = height;
  }
}

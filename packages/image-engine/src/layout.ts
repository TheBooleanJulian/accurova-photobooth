/**
 * Pure layout maths for the final composite. No canvas, no DOM: every function
 * maps numbers to numbers, so the geometry is testable and identical wherever
 * it runs.
 *
 * Coordinate spaces used below:
 *   canvas      pixels of the final image
 *   background  pixels of the background photograph
 *   foreground  pixels of the segmented visitor image
 *   normalised  0..1 fractions, as stored in template.json
 */

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

/** [left, top, right, bottom] in foreground pixels, as reported by the API. */
export type SubjectBox = readonly [number, number, number, number];

/**
 * @deprecated WYSIWYG compose (v0.1.19) places the visitor by capture
 * geometry only — see placeCapture. Templates may still carry composition
 * values; they no longer influence placement and are kept only so older
 * template files keep validating.
 */
export interface Composition {
  subjectAnchorX: number;
  subjectAnchorY: number;
  subjectScale: number;
}

/** "9:16" -> 0.5625 (width / height). */
export function parseAspectRatio(value: string): number {
  const match = /^(\d+):(\d+)$/.exec(value);
  const w = Number(match?.[1]);
  const h = Number(match?.[2]);
  if (!match || !(w > 0) || !(h > 0)) throw new Error(`Invalid aspect ratio "${value}"`);
  return w / h;
}

/** Pixel size of the final image for an aspect ratio and a longest edge. */
export function outputSize(aspectRatio: string, longestEdge: number): Size {
  const ratio = parseAspectRatio(aspectRatio);
  return ratio >= 1
    ? { width: longestEdge, height: Math.round(longestEdge / ratio) }
    : { width: Math.round(longestEdge * ratio), height: longestEdge };
}

/** Normalised rectangle -> pixels of `size`, snapped to whole pixels. */
export function denormalize(box: Rect, size: Size): Rect {
  const x = Math.round(box.x * size.width);
  const y = Math.round(box.y * size.height);
  return {
    x,
    y,
    width: Math.round((box.x + box.width) * size.width) - x,
    height: Math.round((box.y + box.height) * size.height) - y,
  };
}

/**
 * The centred region of `source` that fills `target` exactly when scaled
 * uniformly (CSS `object-fit: cover`). Returned in source pixels.
 *
 * This is THE window crop for the whole booth: the live preview, the
 * review render and the final compose all derive their background crop
 * and their subject mapping from this one function, so what the guest
 * frames is what prints (WYSIWYG). Do not reimplement it elsewhere.
 */
export function coverCrop(source: Size, target: Size): Rect {
  const scale = Math.max(target.width / source.width, target.height / source.height);
  const width = target.width / scale;
  const height = target.height / scale;
  return { x: (source.width - width) / 2, y: (source.height - height) / 2, width, height };
}

/**
 * coverCrop as 0..1 fractions of the source. The live preview works in
 * mask-sized pixels while the final works in capture pixels; applying the
 * same normalised crop to both keeps preview and final identical whatever
 * resolution each side runs at.
 */
export function coverCropNormalized(source: Size, target: Size): Rect {
  const crop = coverCrop(source, target);
  return {
    x: crop.x / source.width,
    y: crop.y / source.height,
    width: crop.width / source.width,
    height: crop.height / source.height,
  };
}

/** Fits `source` inside `box` without distortion (CSS `object-fit: contain`). */
export function fitContain(source: Size, box: Rect, align: 'left' | 'center' | 'right' = 'center'): Rect {
  const scale = Math.min(box.width / source.width, box.height / source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  const free = box.width - width;
  const x = box.x + (align === 'left' ? 0 : align === 'right' ? free : free / 2);
  return { x, y: box.y + (box.height - height) / 2, width, height };
}

export interface SubjectPlacement {
  /** Where to draw the WHOLE foreground image, in canvas pixels. */
  rect: Rect;
  /** Where the person ends up, in canvas pixels. */
  subject: Rect;
  /** Canvas pixels per foreground pixel. Above 1 means the visitor is enlarged. */
  scale: number;
  /** Centre of the feet, in canvas pixels. */
  anchor: { x: number; y: number };
  /** Always false: WYSIWYG placement never clamps or rescales. Kept for report consumers. */
  clamped: boolean;
}

/**
 * WYSIWYG placement: the capture fills the window exactly as framed.
 *
 * The whole foreground frame is mapped into the window through the same
 * coverCrop the preview uses — no auto-centring on an anchor, no
 * rescaling to a template subject height, no width/headroom clamps. A
 * guest who framed themselves left-of-centre, close, or small in the
 * preview appears left-of-centre, close, or small in the final photo;
 * parts of the capture outside the window crop are clipped by the
 * window, exactly as the preview showed them clipped. The subject box
 * is only mapped through the same transform (for the contact shadow and
 * reporting); it never influences the placement.
 */
export function placeCapture(foreground: Size, subjectBox: SubjectBox, window: Rect): SubjectPlacement {
  const [left, top, right, bottom] = subjectBox;
  if (!(right - left > 0) || !(bottom - top > 0)) throw new Error('The subject box is empty');

  const crop = coverCrop(foreground, window);
  const scale = window.width / crop.width; // canvas pixels per foreground pixel
  const subject: Rect = {
    x: window.x + (left - crop.x) * scale,
    y: window.y + (top - crop.y) * scale,
    width: (right - left) * scale,
    height: (bottom - top) * scale,
  };
  return {
    rect: {
      x: window.x - crop.x * scale,
      y: window.y - crop.y * scale,
      width: foreground.width * scale,
      height: foreground.height * scale,
    },
    subject,
    scale,
    anchor: { x: subject.x + subject.width / 2, y: subject.y + subject.height },
    clamped: false,
  };
}

export interface PaddedSize {
  size: Size;
  /** Where the original image's top-left corner lands inside the padded canvas. */
  offset: { x: number; y: number };
}

/**
 * Grows `size` with padding until it matches `aspect` (width / height),
 * centred. Used to make a composed card exactly its print cell's shape, so
 * even a fill-crop print (e.g. from a phone's photo app) can only ever eat
 * padding, never artwork.
 */
export function padToAspect(size: Size, aspect: number): PaddedSize {
  if (!(aspect > 0)) throw new Error('A pad aspect must be positive');
  const current = size.width / size.height;
  if (Math.abs(current - aspect) / aspect < 0.001) return { size, offset: { x: 0, y: 0 } };
  if (current < aspect) {
    const width = Math.round(size.height * aspect);
    return { size: { width, height: size.height }, offset: { x: Math.round((width - size.width) / 2), y: 0 } };
  }
  const height = Math.round(size.width / aspect);
  return { size: { width: size.width, height }, offset: { x: 0, y: Math.round((height - size.height) / 2) } };
}

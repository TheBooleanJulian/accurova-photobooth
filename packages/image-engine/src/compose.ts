import { coverCrop, fitContain, padToAspect, placeSubject, type Composition, type Rect, type Size, type SubjectBox, type SubjectPlacement } from './layout';

/** Anything a 2D canvas can draw, with its intrinsic pixel size. */
export interface Drawable<Source = unknown> extends Size {
  source: Source;
}

/** The subset of CanvasRenderingContext2D the compositor uses. */
export interface Context2D {
  globalAlpha: number;
  fillStyle: unknown;
  save(): void;
  restore(): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): {
    addColorStop(offset: number, color: string): void;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  drawImage(image: any, ...args: number[]): void;
}

export interface SponsorLayer {
  id: string;
  image: Drawable;
  /** Slot rectangle in canvas pixels; the logo is fitted inside, aspect ratio preserved. */
  box: Rect;
  align?: 'left' | 'center' | 'right';
  /**
   * Group this logo into the single sponsor block: one bordered panel is
   * drawn behind the union of all chipped slots and the logo is fitted
   * inside its slot's padded interior, so sponsor marks stay legible over
   * busy frame artwork without per-logo chips.
   */
  chip?: boolean;
}

/** Chip padding as a fraction of the slot box, mirrored by the legibility tests. */
export const SPONSOR_CHIP_PAD = { x: 0.05, y: 0.06 } as const;
const SPONSOR_CHIP_BORDER = '#D9C6A5';
const SPONSOR_CHIP_SURFACE = '#FFFBF3';

/** One visitor photo in one window (photo strips have several). */
export interface CompositeShot {
  window: Rect;
  /** Absent: the window shows only its backdrop (a shot not taken yet). */
  foreground?: Drawable;
  subjectBox?: SubjectBox;
  /** This window's own backdrop; defaults to the input's. */
  background?: Drawable;
  composition?: Composition;
}

export interface CompositeInput {
  output: Size;
  /** Transparent area of the frame, in canvas pixels. */
  window: Rect;
  background: Drawable;
  composition: Composition;
  foreground: Drawable;
  subjectBox: SubjectBox;
  frame: Drawable;
  sponsors?: SponsorLayer[];
  /** 0 disables the contact shadow. */
  shadowOpacity?: number;
  /** Photo strips: every window with its own shot. Replaces window/foreground/subjectBox when given. */
  shots?: CompositeShot[];
  /** Places each visitor relative to its window rather than the background photograph. */
  windowComposition?: Composition;
}

export interface CompositeReport {
  placement: SubjectPlacement;
  /** Order in which layers were drawn, bottom first. */
  layers: string[];
  /** Above 1 the visitor was enlarged beyond the captured pixels. */
  subjectUpscale: number;
}

/**
 * Draws the final image, bottom to top:
 *   1. background (cover-cropped into the frame's window)
 *   2. contact shadow under the feet
 *   3. segmented visitor
 *   4. frame artwork (over the whole canvas)
 *   5. sponsor logos (inside their slots)
 * Layers 1-3 are clipped to the window so nothing bleeds under a translucent frame.
 */
export function drawComposite(ctx: Context2D, input: CompositeInput): CompositeReport {
  const { output, frame } = input;
  const layers: string[] = [];
  const shots = input.shots ?? [{ window: input.window, foreground: input.foreground, subjectBox: input.subjectBox }];
  if (shots.length === 0) throw new Error('A composite needs at least one window');
  let first: SubjectPlacement | null = null;
  for (const shot of shots) {
    const placement = drawShot(ctx, input, shot, layers);
    first ??= placement;
  }
  // No visitor in any window: a raw-photo fallback composite (background
  // removal failed, the capture itself fills the window). Report the
  // window-cover placement so callers still get a usable report.
  first ??= coverPlacement(input, shots[0]!);

  ctx.drawImage(frame.source, 0, 0, output.width, output.height);
  layers.push('frame');

  // Chipped sponsors share ONE block: a single bordered panel behind the
  // union of their slots, logos fitted in their padded interiors with no
  // per-logo chips, so frame artwork never shows between sponsor marks.
  const chipped = (input.sponsors ?? []).filter((s) => s.chip);
  if (chipped.length > 0) {
    const x = Math.min(...chipped.map((s) => s.box.x));
    const y = Math.min(...chipped.map((s) => s.box.y));
    const right = Math.max(...chipped.map((s) => s.box.x + s.box.width));
    const bottom = Math.max(...chipped.map((s) => s.box.y + s.box.height));
    ctx.fillStyle = SPONSOR_CHIP_BORDER;
    ctx.fillRect(x, y, right - x, bottom - y);
    ctx.fillStyle = SPONSOR_CHIP_SURFACE;
    ctx.fillRect(x + 2, y + 2, right - x - 4, bottom - y - 4);
    layers.push('sponsor-panel');
  }

  for (const sponsor of input.sponsors ?? []) {
    const { box } = sponsor;
    let logoBox = box;
    if (sponsor.chip) {
      const padX = box.width * SPONSOR_CHIP_PAD.x;
      const padY = box.height * SPONSOR_CHIP_PAD.y;
      logoBox = { x: box.x + padX, y: box.y + padY, width: box.width - padX * 2, height: box.height - padY * 2 };
    }
    const fitted = fitContain(sponsor.image, logoBox, sponsor.align);
    ctx.drawImage(sponsor.image.source, fitted.x, fitted.y, fitted.width, fitted.height);
    layers.push(`sponsor:${sponsor.id}`);
  }

  return { placement: first, layers, subjectUpscale: first.scale };
}

/** The placement a visitor-less window reports: its picture cover-fills the window. */
function coverPlacement(input: CompositeInput, shot: CompositeShot): SubjectPlacement {
  const background = shot.background ?? input.background;
  const { window } = shot;
  const scale = Math.max(window.width / background.width, window.height / background.height);
  return {
    rect: { ...window },
    subject: { ...window },
    scale,
    anchor: { x: window.x + window.width / 2, y: window.y + window.height },
    clamped: false,
  };
}

/** Background, shadow and visitor for one window, clipped to it. Null when the window has no visitor yet. */
function drawShot(ctx: Context2D, input: CompositeInput, shot: CompositeShot, layers: string[]): SubjectPlacement | null {
  const background = shot.background ?? input.background;
  const { window, foreground } = shot;
  if (!foreground || !shot.subjectBox) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(window.x, window.y, window.width, window.height);
    ctx.clip();
    const crop = coverCrop(background, window);
    ctx.drawImage(background.source, crop.x, crop.y, crop.width, crop.height, window.x, window.y, window.width, window.height);
    layers.push('background');
    ctx.restore();
    return null;
  }
  // With a window composition the visitor is placed against the window itself.
  const placement = placeSubject({
    foreground,
    subjectBox: shot.subjectBox,
    background: input.windowComposition ? { width: window.width, height: window.height } : background,
    window,
    composition: input.windowComposition ?? shot.composition ?? input.composition,
  });

  ctx.save();
  ctx.beginPath();
  ctx.rect(window.x, window.y, window.width, window.height);
  ctx.clip();

  const crop = coverCrop(background, window);
  ctx.drawImage(background.source, crop.x, crop.y, crop.width, crop.height, window.x, window.y, window.width, window.height);
  layers.push('background');

  const opacity = input.shadowOpacity ?? 0;
  if (opacity > 0) {
    const radius = placement.subject.width * 0.55;
    ctx.save();
    ctx.translate(placement.anchor.x, placement.anchor.y);
    ctx.scale(1, 0.22); // squash a circle into a ground-plane ellipse
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    gradient.addColorStop(0, `rgba(0, 0, 0, ${opacity})`);
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    ctx.restore();
    layers.push('shadow');
  }

  const { rect } = placement;
  ctx.drawImage(foreground.source, rect.x, rect.y, rect.width, rect.height);
  layers.push('visitor');
  ctx.restore();
  return placement;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext(type: '2d'): Context2D | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string, quality?: number): void;
}

export interface ComposeOptions {
  jpegQuality?: number;
  createCanvas?: (size: Size) => CanvasLike;
  /**
   * Pad the finished card to this aspect ratio (width / height) with `color`,
   * so the delivered image is exactly its print cell's shape and a fill-crop
   * print can only eat padding. The artwork itself is never scaled.
   */
  padToAspect?: { aspect: number; color: string };
}

export interface ComposeResult {
  blob: Blob;
  width: number;
  height: number;
  report: CompositeReport;
}

/** Renders the composite and encodes it once, as the final JPEG. */
export async function composeFinal(input: CompositeInput, options: ComposeOptions = {}): Promise<ComposeResult> {
  const createCanvas =
    options.createCanvas ??
    ((size: Size) => {
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      return canvas as unknown as CanvasLike;
    });
  const padded = options.padToAspect
    ? padToAspect(input.output, options.padToAspect.aspect)
    : { size: input.output, offset: { x: 0, y: 0 } };
  const canvas = createCanvas(padded.size);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable');

  // JPEG has no transparency: anything the frame leaves uncovered must be opaque.
  ctx.fillStyle = options.padToAspect?.color ?? '#000000';
  ctx.fillRect(0, 0, padded.size.width, padded.size.height);
  ctx.save();
  ctx.translate(padded.offset.x, padded.offset.y);
  const report = drawComposite(ctx, input);
  ctx.restore();

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error('The final image could not be encoded'))),
      'image/jpeg',
      options.jpegQuality ?? 0.93,
    ),
  );
  const { width, height } = padded.size;
  // Release canvas memory promptly; tablets have tight budgets.
  canvas.width = 0;
  canvas.height = 0;
  return { blob, width, height, report };
}

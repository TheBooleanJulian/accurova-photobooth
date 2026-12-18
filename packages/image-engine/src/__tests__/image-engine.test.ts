import { describe, expect, it } from 'vitest';
import {
  composeFinal,
  coverCrop,
  coverCropNormalized,
  denormalize,
  drawComposite,
  fitContain,
  outputSize,
  padToAspect,
  parseAspectRatio,
  placeCapture,
  type CanvasLike,
  type CompositeInput,
  type Context2D,
} from '../index';

describe('sizes', () => {
  it('parses aspect ratios and rejects nonsense', () => {
    expect(parseAspectRatio('9:16')).toBeCloseTo(0.5625);
    expect(() => parseAspectRatio('9x16')).toThrow();
    expect(() => parseAspectRatio('0:16')).toThrow();
  });

  it('derives the output size from the longest edge', () => {
    expect(outputSize('9:16', 1920)).toEqual({ width: 1080, height: 1920 });
    expect(outputSize('16:9', 1920)).toEqual({ width: 1920, height: 1080 });
    expect(outputSize('1:1', 2000)).toEqual({ width: 2000, height: 2000 });
  });

  it('turns normalised boxes into whole pixels without gaps', () => {
    const window = denormalize({ x: 0.0407, y: 0.1146, width: 0.9185, height: 0.7448 }, { width: 1080, height: 1920 });
    expect(window).toEqual({ x: 44, y: 220, width: 992, height: 1430 });
  });
});

describe('coverCrop / fitContain', () => {
  it('crops the sides of a wide source and the top/bottom of a tall one', () => {
    expect(coverCrop({ width: 4000, height: 2000 }, { width: 500, height: 1000 })).toEqual({
      x: 1500,
      y: 0,
      width: 1000,
      height: 2000,
    });
    expect(coverCrop({ width: 1000, height: 4000 }, { width: 1000, height: 1000 })).toEqual({
      x: 0,
      y: 1500,
      width: 1000,
      height: 1000,
    });
  });

  it('keeps logo aspect ratios inside a sponsor slot', () => {
    const slot = { x: 100, y: 50, width: 300, height: 100 };
    expect(fitContain({ width: 600, height: 100 }, slot)).toEqual({ x: 100, y: 75, width: 300, height: 50 });
    expect(fitContain({ width: 100, height: 100 }, slot)).toEqual({ x: 200, y: 50, width: 100, height: 100 });
    expect(fitContain({ width: 100, height: 100 }, slot, 'left').x).toBe(100);
    expect(fitContain({ width: 100, height: 100 }, slot, 'right').x).toBe(300);
  });
});

describe('placeCapture (WYSIWYG)', () => {
  // The standard frame's square window, and a 4:3 landscape capture.
  const window = { x: 76, y: 435, width: 927, height: 927 };
  const foreground = { width: 4000, height: 3000 };

  it('maps the whole capture through the window cover crop, nothing else', () => {
    const p = placeCapture(foreground, [600, 300, 1400, 2700], window);
    const crop = coverCrop(foreground, window);
    const scale = window.width / crop.width;
    expect(p.scale).toBeCloseTo(scale);
    expect(p.clamped).toBe(false);
    // The foreground is drawn so the crop region lands exactly on the window.
    expect(p.rect.x + crop.x * scale).toBeCloseTo(window.x);
    expect(p.rect.y + crop.y * scale).toBeCloseTo(window.y);
    expect(p.rect.width).toBeCloseTo(foreground.width * scale);
    // The subject box is mapped through the same transform.
    expect(p.subject.x).toBeCloseTo(window.x + (600 - crop.x) * scale);
    expect(p.subject.height).toBeCloseTo(2400 * scale);
    expect(p.anchor).toEqual({ x: p.subject.x + p.subject.width / 2, y: p.subject.y + p.subject.height });
  });

  it('does not re-centre: a guest framed left stays left', () => {
    const p = placeCapture(foreground, [600, 300, 1400, 2700], window);
    const centreFraction = (p.subject.x + p.subject.width / 2 - window.x) / window.width;
    // The old anchor placement forced this to 0.5.
    expect(centreFraction).toBeLessThan(0.3);
    const right = placeCapture(foreground, [2600, 300, 3400, 2700], window);
    expect((right.subject.x + right.subject.width / 2 - window.x) / window.width).toBeGreaterThan(0.7);
  });

  it('does not auto-scale: subject size follows the capture, not a template height', () => {
    const tall = placeCapture(foreground, [1600, 100, 2400, 2900], window);
    const short = placeCapture(foreground, [1600, 1500, 2400, 2900], window);
    // Same feet, half the captured height → half the placed height.
    // (Auto-scaling forced both to the same fraction of the window.)
    expect(short.subject.height).toBeCloseTo(tall.subject.height / 2);
    expect(short.subject.y + short.subject.height).toBeCloseTo(tall.subject.y + tall.subject.height);
  });

  it('never clamps: a subject wider than the window is clipped, not shrunk', () => {
    const p = placeCapture(foreground, [0, 0, 4000, 3000], window);
    expect(p.clamped).toBe(false);
    expect(p.subject.width).toBeGreaterThan(window.width);
    expect(p.subject.x).toBeLessThan(window.x);
  });

  it('preview and final agree: identical normalised placement at any resolution', () => {
    // Final: full-resolution capture. Preview: the same frame at video size,
    // subject box scaled by the same factor.
    const box = [600, 300, 1400, 2700] as const;
    const k = 512 / 4000;
    const previewBox = [box[0] * k, box[1] * k, box[2] * k, box[3] * k] as const;
    const final = placeCapture(foreground, box, window);
    const previewWindow = { x: 0, y: 0, width: 550, height: 550 };
    const preview = placeCapture({ width: 512, height: 384 }, previewBox, previewWindow);
    const norm = (p: typeof final, w: typeof window) => ({
      x: (p.subject.x - w.x) / w.width,
      y: (p.subject.y - w.y) / w.height,
      width: p.subject.width / w.width,
      height: p.subject.height / w.height,
    });
    const a = norm(final, window);
    const b = norm(preview, previewWindow);
    expect(b.x).toBeCloseTo(a.x, 6);
    expect(b.y).toBeCloseTo(a.y, 6);
    expect(b.width).toBeCloseTo(a.width, 6);
    expect(b.height).toBeCloseTo(a.height, 6);
  });

  it('rejects an empty subject box', () => {
    expect(() => placeCapture(foreground, [10, 10, 10, 50], window)).toThrow(/empty/);
  });
});

describe('coverCropNormalized (shared preview/final crop)', () => {
  it('gives the same fractions for the same window aspect at any pixel size', () => {
    const background = { width: 2400, height: 1600 };
    const final = coverCropNormalized(background, { width: 927, height: 927 });
    const preview = coverCropNormalized(background, { width: 550, height: 550 });
    expect(preview).toEqual(final);
    // And it is exactly coverCrop expressed as fractions.
    const crop = coverCrop(background, { width: 927, height: 927 });
    expect(final.x).toBeCloseTo(crop.x / background.width);
    expect(final.width).toBeCloseTo(crop.width / background.width);
  });

  it('matches the crop placeCapture applies to the subject', () => {
    const foreground = { width: 4032, height: 3024 };
    const window = { x: 76, y: 435, width: 927, height: 927 };
    const p = placeCapture(foreground, [1000, 200, 2000, 2800], window);
    const cropN = coverCropNormalized(foreground, window);
    // The crop's left edge in the capture lands on the window's left edge.
    expect(p.rect.x + cropN.x * foreground.width * p.scale).toBeCloseTo(window.x);
    expect(p.rect.y + cropN.y * foreground.height * p.scale).toBeCloseTo(window.y);
  });
});

/** Records every call so layer order and clipping can be asserted without a real canvas. */
function recordingContext() {
  const calls: Array<[string, ...unknown[]]> = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const ctx = {
    globalAlpha: 1,
    fillStyle: '' as unknown,
    save: record('save'),
    restore: record('restore'),
    beginPath: record('beginPath'),
    rect: record('rect'),
    clip: record('clip'),
    fillRect: record('fillRect'),
    translate: record('translate'),
    scale: record('scale'),
    drawImage: record('drawImage'),
    createRadialGradient: (...args: number[]) => {
      calls.push(['createRadialGradient', ...args]);
      return { addColorStop: record('addColorStop') };
    },
  } satisfies Context2D;
  return { ctx, calls };
}

const input = (over: Partial<CompositeInput> = {}): CompositeInput => ({
  output: { width: 1080, height: 1920 },
  window: { x: 44, y: 220, width: 992, height: 1430 },
  background: { source: 'BG', width: 1080, height: 1920 },
  foreground: { source: 'FG', width: 1500, height: 2000 },
  subjectBox: [500, 200, 1000, 1900],
  frame: { source: 'FRAME', width: 1080, height: 1920 },
  sponsors: [
    { id: 'sponsor-primary', image: { source: 'S1', width: 340, height: 120 }, box: { x: 90, y: 1690, width: 340, height: 120 } },
    { id: 'sponsor-secondary', image: { source: 'S2', width: 200, height: 200 }, box: { x: 650, y: 1690, width: 340, height: 120 } },
  ],
  shadowOpacity: 0.28,
  ...over,
});

describe('drawComposite', () => {
  it('draws background, shadow, visitor, frame, sponsors in that order', () => {
    const { ctx, calls } = recordingContext();
    const report = drawComposite(ctx, input());
    expect(report.layers).toEqual(['background', 'shadow', 'visitor', 'frame', 'sponsor:sponsor-primary', 'sponsor:sponsor-secondary']);
    expect(calls.filter(([name]) => name === 'drawImage').map(([, source]) => source)).toEqual(['BG', 'FG', 'FRAME', 'S1', 'S2']);
  });

  it('clips the photograph to the window and draws the frame over the full canvas', () => {
    const { ctx, calls } = recordingContext();
    drawComposite(ctx, input());
    const names = calls.map(([name]) => name);
    const clip = names.indexOf('clip');
    const frame = calls.findIndex(([name, source]) => name === 'drawImage' && source === 'FRAME');
    expect(calls[names.indexOf('rect')]).toEqual(['rect', 44, 220, 992, 1430]);
    expect(clip).toBeGreaterThan(-1);
    // The clip is lifted (restore) before the frame is drawn.
    expect(names.lastIndexOf('restore')).toBeLessThan(frame);
    expect(calls[frame]).toEqual(['drawImage', 'FRAME', 0, 0, 1080, 1920]);
  });

  it('skips the shadow when disabled and preserves sponsor aspect ratios', () => {
    const { ctx, calls } = recordingContext();
    const report = drawComposite(ctx, input({ shadowOpacity: 0 }));
    expect(report.layers).not.toContain('shadow');
    expect(calls.find(([name, source]) => name === 'drawImage' && source === 'S2')).toEqual(['drawImage', 'S2', 760, 1690, 120, 120]);
  });

  it('composes a visitor-less fallback: the raw photo fills the window under the frame', () => {
    const { ctx, calls } = recordingContext();
    const report = drawComposite(
      ctx,
      input({
        shots: [{ window: { x: 44, y: 220, width: 992, height: 1430 }, background: { source: 'RAW', width: 1080, height: 1920 } }],
      }),
    );
    expect(report.layers).toEqual(['background', 'frame', 'sponsor:sponsor-primary', 'sponsor:sponsor-secondary']);
    expect(calls.filter(([name]) => name === 'drawImage').map(([, source]) => source)).toEqual(['RAW', 'FRAME', 'S1', 'S2']);
    // The reported placement is the window cover-fill.
    expect(report.placement.rect).toEqual({ x: 44, y: 220, width: 992, height: 1430 });
    expect(report.subjectUpscale).toBeCloseTo(Math.max(992 / 1080, 1430 / 1920));
  });

  it('draws chipped sponsors in one shared block and fits each logo inside its padding', () => {
    const { ctx, calls } = recordingContext();
    const report = drawComposite(
      ctx,
      input({
        shadowOpacity: 0,
        sponsors: [
          { id: 'sponsor-chipped', image: { source: 'S3', width: 340, height: 120 }, box: { x: 90, y: 1690, width: 340, height: 120 }, chip: true },
          { id: 'sponsor-second', image: { source: 'S4', width: 200, height: 100 }, box: { x: 450, y: 1690, width: 200, height: 120 }, chip: true },
        ],
      }),
    );
    expect(report.layers).toEqual(['background', 'visitor', 'frame', 'sponsor-panel', 'sponsor:sponsor-chipped', 'sponsor:sponsor-second']);
    // One block: a single border rect spanning the union of both slots, then
    // one surface inset by 2px — no per-logo chips.
    const fills = calls.filter(([name]) => name === 'fillRect').map(([, ...args]) => args);
    expect(fills).toContainEqual([90, 1690, 560, 120]);
    expect(fills).toContainEqual([92, 1692, 556, 116]);
    expect(fills).not.toContainEqual([90, 1690, 340, 120]);
    expect(fills).not.toContainEqual([450, 1690, 200, 120]);
    // Logo fitted into the padded interior (padX 5% of 340, padY 6% of 120).
    const draw = calls.find(([name, source]) => name === 'drawImage' && source === 'S3')!;
    const [, , x, y, w, h] = draw as [string, string, number, number, number, number];
    expect(w / h).toBeCloseTo(340 / 120);
    expect(x).toBeGreaterThanOrEqual(90 + 340 * 0.05);
    expect(y).toBeGreaterThanOrEqual(1690 + 120 * 0.06);
    expect(x + w).toBeLessThanOrEqual(90 + 340 * 0.95);
    expect(y + h).toBeLessThanOrEqual(1690 + 120 * 0.94);
  });

  it('draws the background with the shared window crop and the visitor by capture geometry', () => {
    const { ctx, calls } = recordingContext();
    const inp = input();
    drawComposite(ctx, inp);
    // Background: source rect is exactly coverCrop(background, window) —
    // the same crop the live preview computes for this window.
    const crop = coverCrop(inp.background, inp.window);
    expect(calls.find(([name, source]) => name === 'drawImage' && source === 'BG')).toEqual([
      'drawImage',
      'BG',
      crop.x,
      crop.y,
      crop.width,
      crop.height,
      inp.window.x,
      inp.window.y,
      inp.window.width,
      inp.window.height,
    ]);
    // Visitor: drawn at the placeCapture rect (capture framing preserved).
    const placement = placeCapture(inp.foreground, inp.subjectBox, inp.window);
    expect(calls.find(([name, source]) => name === 'drawImage' && source === 'FG')).toEqual([
      'drawImage',
      'FG',
      placement.rect.x,
      placement.rect.y,
      placement.rect.width,
      placement.rect.height,
    ]);
  });

  it('reports when the visitor is enlarged beyond the captured pixels', () => {
    const { ctx } = recordingContext();
    const small = drawComposite(ctx, input({ foreground: { source: 'FG', width: 300, height: 400 }, subjectBox: [100, 40, 200, 380] }));
    expect(small.subjectUpscale).toBeGreaterThan(1);
    expect(drawComposite(ctx, input()).subjectUpscale).toBeLessThan(1);
  });
});

describe('composeFinal', () => {
  it('fills an opaque base, encodes one JPEG at the configured quality and frees the canvas', async () => {
    const { ctx, calls } = recordingContext();
    const encoded: Array<[string | undefined, number | undefined]> = [];
    const canvas: CanvasLike = {
      width: 0,
      height: 0,
      getContext: () => ctx,
      toBlob: (callback, type, quality) => {
        encoded.push([type, quality]);
        callback(new Blob(['jpeg'], { type: 'image/jpeg' }));
      },
    };
    const result = await composeFinal(input(), {
      jpegQuality: 0.95,
      createCanvas: (size) => Object.assign(canvas, size),
    });
    expect(calls[0]).toEqual(['fillRect', 0, 0, 1080, 1920]);
    expect(encoded).toEqual([['image/jpeg', 0.95]]);
    expect(result).toMatchObject({ width: 1080, height: 1920 });
    expect(result.blob.type).toBe('image/jpeg');
    expect(canvas.width).toBe(0);
  });

  it('fails loudly when encoding fails', async () => {
    const { ctx } = recordingContext();
    const canvas: CanvasLike = { width: 0, height: 0, getContext: () => ctx, toBlob: (callback) => callback(null) };
    await expect(composeFinal(input(), { createCanvas: () => canvas })).rejects.toThrow(/could not be encoded/);
  });
});

describe('padToAspect', () => {
  it('pads a 9:16 card to the 4R ratio with side padding only', () => {
    const padded = padToAspect({ width: 1080, height: 1920 }, 100 / 148);
    expect(padded.size).toEqual({ width: 1297, height: 1920 });
    expect(padded.offset).toEqual({ x: 109, y: 0 });
    expect(padded.size.width / padded.size.height).toBeCloseTo(100 / 148, 3);
  });

  it('pads top and bottom when the card is too wide, and no-ops when it already matches', () => {
    expect(padToAspect({ width: 1920, height: 1080 }, 100 / 148)).toEqual({
      size: { width: 1920, height: 2842 },
      offset: { x: 0, y: 881 },
    });
    expect(padToAspect({ width: 1000, height: 1480 }, 100 / 148)).toEqual({
      size: { width: 1000, height: 1480 },
      offset: { x: 0, y: 0 },
    });
  });
});

describe('composeFinal print padding', () => {
  it('renders the card centred on a 4R-ratio canvas filled with the pad colour', async () => {
    const { ctx, calls } = recordingContext();
    const canvas: CanvasLike = {
      width: 0,
      height: 0,
      getContext: () => ctx,
      toBlob: (callback) => callback(new Blob(['jpeg'], { type: 'image/jpeg' })),
    };
    let created: { width: number; height: number } | null = null;
    const result = await composeFinal(input(), {
      createCanvas: (size) => {
        created = size;
        return Object.assign(canvas, size);
      },
      padToAspect: { aspect: 100 / 148, color: '#F7F0E3' },
    });
    expect(created).toEqual({ width: 1297, height: 1920 });
    expect(calls[0]).toEqual(['fillRect', 0, 0, 1297, 1920]);
    expect(calls).toContainEqual(['translate', 109, 0]);
    // The frame artwork itself is drawn unscaled, at its own size.
    expect(calls).toContainEqual(['drawImage', 'FRAME', 0, 0, 1080, 1920]);
    expect(result).toMatchObject({ width: 1297, height: 1920 });
  });
});

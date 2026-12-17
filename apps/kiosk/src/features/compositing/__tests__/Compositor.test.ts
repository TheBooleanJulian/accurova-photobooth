import type { ComposeResult, CompositeInput } from '@accurova/image-engine';
import type { BackgroundConfig, TemplateConfig } from '@accurova/template-engine';
import { describe, expect, it, vi } from 'vitest';
import type { LoadedFrame } from '../../frames/FrameEngine';
import { printPadFor, renderFinalImage } from '../Compositor';

const drawable = (source: string) => ({ source: source as unknown as CanvasImageSource, width: 1080, height: 1920 });

const template = {
  output: { aspectRatio: '9:16', longestEdge: 1920, jpegQuality: 0.9, shadowOpacity: 0.28 },
} as unknown as TemplateConfig;
const background = { id: 'bg', image: 'bg.jpg', composition: { subjectAnchorX: 0.5, subjectAnchorY: 0.88, subjectScale: 0.72 } } as BackgroundConfig;
const frame = {
  config: { id: 'strip', targetAspectRatio: '9:16' },
  window: { x: 44, y: 220, width: 992, height: 1430 },
  windows: [{ x: 44, y: 220, width: 992, height: 1430 }],
  image: drawable('FRAME'),
  sponsors: [],
} as unknown as LoadedFrame;

function setup() {
  const compose = vi.fn(async (_input: CompositeInput) => ({ blob: new Blob(['x']), width: 1, height: 1, report: {} }) as ComposeResult);
  const deps = {
    assetUrl: (p: string) => `/assets/${p}`,
    loadBackground: vi.fn(async () => drawable('BG')),
    compose,
  };
  return { compose, deps };
}

describe('renderFinalImage raw-photo fallback', () => {
  it('passes the raw photo as the window picture with no visitor layer and no shadow', async () => {
    const { compose, deps } = setup();
    const rawPhoto = drawable('RAW');
    await renderFinalImage({ template, background, frame, rawPhoto }, deps);
    const input = compose.mock.calls[0]![0];
    expect(input.shots).toEqual([{ window: frame.window, background: rawPhoto }]);
    expect(input.shadowOpacity).toBe(0);
    // No backdrop asset needed for a fallback window.
    expect(deps.loadBackground).toHaveBeenCalledTimes(1); // only the top-level background slot
  });

  it('keeps cut-out shots on the normal path', async () => {
    const { compose, deps } = setup();
    await renderFinalImage(
      { template, background, frame, foreground: drawable('FG'), subjectBox: [10, 20, 300, 400] },
      deps,
    );
    const input = compose.mock.calls[0]![0];
    expect(input.shots).toBeUndefined();
    expect(input.foreground).toEqual(drawable('FG'));
    expect(input.shadowOpacity).toBe(0.28);
  });
});

describe('printPadFor (4R-ratio-safe composed cards)', () => {
  const printable = {
    print: { enabled: true, paper: { widthMm: 100, heightMm: 148 }, dpi: 300, copies: 2, safeMarginMm: 4, frames: ['std', 'strip'] },
    branding: { colors: { background: '#F7F0E3' } },
  } as unknown as TemplateConfig;

  it('pads the standard card to the full-sheet 4R ratio in template cream', () => {
    expect(printPadFor(printable, { id: 'std', printCopies: 1 }, { width: 1222, height: 2172 })).toEqual({
      aspect: 100 / 148,
      color: '#F7F0E3',
    });
  });

  it('leaves the strip unpadded: it already matches its half-sheet cell within 2%', () => {
    expect(printPadFor(printable, { id: 'strip', printCopies: 2 }, { width: 724, height: 2172 })).toBeUndefined();
  });

  it('does not pad frames that cannot print', () => {
    const stdOnly = { ...printable, print: { ...printable.print!, frames: ['std'] } } as unknown as TemplateConfig;
    expect(printPadFor(stdOnly, { id: 'strip', printCopies: 2 }, { width: 724, height: 2172 })).toBeUndefined();
  });
});

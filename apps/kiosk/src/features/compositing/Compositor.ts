import {
  composeFinal,
  outputSize,
  type ComposeResult,
  type Drawable,
  type Rect,
  type Size,
  type SubjectBox,
} from '@accurova/image-engine';
import type { BackgroundConfig, FrameConfig, TemplateConfig } from '@accurova/template-engine';
import { loadDrawable } from '../frames/adapters/FrameAdapters';
import type { LoadedFrame } from '../frames/FrameEngine';

export interface CompositeShotRequest {
  /** The segmented visitor (RGBA) and the person's bounds within it. */
  foreground?: Drawable<CanvasImageSource>;
  subjectBox?: SubjectBox;
  background?: BackgroundConfig;
  /**
   * The raw capture, shown cover-cropped in the window with no background
   * replacement. Used when background removal failed: the guest still gets
   * their photo in the frame instead of an error screen.
   */
  rawPhoto?: Drawable<CanvasImageSource>;
}

export interface CompositeRequest {
  template: TemplateConfig;
  background: BackgroundConfig;
  frame: LoadedFrame;
  /** The segmented visitor (RGBA) and the person's bounds within it. */
  foreground?: Drawable<CanvasImageSource>;
  subjectBox?: SubjectBox;
  /** Single-shot form of the raw-photo fallback (see CompositeShotRequest.rawPhoto). */
  rawPhoto?: Drawable<CanvasImageSource>;
  /** One cut-out per frame window (photo strips), each optionally with its own backdrop. */
  shots?: CompositeShotRequest[];
  /**
   * Windows beyond the last shot: 'repeat' the last shot (default) or show just the
   * backdrop ('backdrop', used while reviewing a strip that is not finished yet).
   */
  emptyWindows?: 'repeat' | 'backdrop';
}

export interface CompositorDeps {
  assetUrl: (relativePath: string) => string;
  loadBackground?: (url: string, size: Size) => Promise<Drawable<CanvasImageSource>>;
  compose?: typeof composeFinal;
}

type LoadedShot = {
  foreground?: Drawable<CanvasImageSource>;
  subjectBox?: SubjectBox;
  background?: Drawable;
  composition?: BackgroundConfig['composition'];
};

/** Window i gets shot i; windows beyond the last shot repeat it or show only the backdrop. */
function fillWindows(windows: Rect[], shots: LoadedShot[], emptyWindows: 'repeat' | 'backdrop') {
  return windows.map((window, i) => {
    if (i < shots.length) return { window, ...shots[i]! };
    return emptyWindows === 'backdrop' ? { window } : { window, ...shots[shots.length - 1]! };
  });
}

/**
 * Padding that makes the composed card exactly its print cell's shape: the
 * full sheet for a one-copy frame, half the sheet for a two-copy strip. A
 * fill-crop print from a photo app then eats only padding. Skipped when the
 * card already matches its cell within 2% (the strip: its artwork sits far
 * enough inside the edges that the residual crop cannot reach it).
 */
export function printPadFor(
  template: TemplateConfig,
  frame: Pick<FrameConfig, 'id' | 'printCopies'>,
  output: Size,
): { aspect: number; color: string } | undefined {
  const print = template.print;
  if (!print?.enabled) return undefined;
  if (print.frames && !print.frames.includes(frame.id)) return undefined;
  const copies = frame.printCopies ?? print.copies;
  const cellAspect = print.paper.widthMm / copies / print.paper.heightMm;
  const cardAspect = output.width / output.height;
  if (Math.abs(cardAspect - cellAspect) / cellAspect <= 0.02) return undefined;
  return { aspect: cellAspect, color: template.branding?.colors.background ?? '#ffffff' };
}

export function templateOutputSize(template: TemplateConfig): Size {
  return outputSize(template.output.aspectRatio, template.output.longestEdge);
}

/** Each frame renders at its own aspect ratio, at the template's longest edge. */
export function frameOutputSize(template: TemplateConfig, frame: Pick<FrameConfig, 'targetAspectRatio'>): Size {
  return outputSize(frame.targetAspectRatio, template.output.longestEdge);
}

/**
 * Produces the finished JPEG from the three layers. All sizes, quality and
 * placement come from the template; nothing here is client-specific.
 */
export async function renderFinalImage(request: CompositeRequest, deps: CompositorDeps): Promise<ComposeResult> {
  const { template, background, frame } = request;
  const output = frameOutputSize(template, frame.config);
  const loadBackground = deps.loadBackground ?? loadDrawable;
  const image = await loadBackground(deps.assetUrl(background.image), output);
  // Each shot may have its own backdrop; load each distinct one once.
  const loaded = new Map<string, Promise<Drawable<CanvasImageSource>>>([[background.image, Promise.resolve(image)]]);
  const backdrop = (config: BackgroundConfig) => {
    if (!loaded.has(config.image)) loaded.set(config.image, loadBackground(deps.assetUrl(config.image), output));
    return loaded.get(config.image)!;
  };
  const requested: CompositeShotRequest[] = request.shots?.length
    ? request.shots
    : [{ foreground: request.foreground, subjectBox: request.subjectBox, rawPhoto: request.rawPhoto }];
  const shots: LoadedShot[] = await Promise.all(
    requested.map(async (shot) => {
      // Raw-photo fallback: the capture itself becomes the window's picture
      // (drawn cover-cropped, no visitor layer), so no backdrop is loaded.
      if (shot.rawPhoto) return { background: shot.rawPhoto };
      const own = shot.background;
      return own
        ? { foreground: shot.foreground, subjectBox: shot.subjectBox, background: await backdrop(own), composition: own.composition }
        : { foreground: shot.foreground, subjectBox: shot.subjectBox };
    }),
  );
  const anyFallback = shots.some((shot) => !shot.foreground);
  // composeFinal's top-level foreground/subjectBox are only read when no
  // shots are given; a fallback render always passes shots, so fill them
  // from the first shot (or the raw photo) purely to satisfy the type.
  const firstDrawable = shots.find((shot) => shot.foreground)?.foreground ?? shots[0]?.background ?? image;
  const firstBox: SubjectBox =
    shots.find((shot) => shot.subjectBox)?.subjectBox ?? [0, 0, firstDrawable.width, firstDrawable.height];
  return (deps.compose ?? composeFinal)(
    {
      output,
      window: frame.window,
      background: image,
      composition: background.composition,
      foreground: firstDrawable,
      subjectBox: firstBox,
      frame: frame.image,
      sponsors: frame.sponsors,
      shadowOpacity: anyFallback ? 0 : template.output.shadowOpacity,
      windowComposition: frame.config.windowComposition,
      shots:
        frame.windows.length > 1 || requested.length > 1 || anyFallback
          ? fillWindows(frame.windows, shots, request.emptyWindows ?? 'repeat')
          : undefined,
    },
    { jpegQuality: template.output.jpegQuality, padToAspect: printPadFor(template, frame.config, output) },
  );
}

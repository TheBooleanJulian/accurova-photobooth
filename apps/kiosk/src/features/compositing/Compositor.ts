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

export interface CompositeRequest {
  template: TemplateConfig;
  background: BackgroundConfig;
  frame: LoadedFrame;
  /** The segmented visitor (RGBA) and the person's bounds within it. */
  foreground: Drawable<CanvasImageSource>;
  subjectBox: SubjectBox;
  /** One cut-out per frame window (photo strips). Window i gets shot i, the last shot repeats. */
  shots?: Array<{ foreground: Drawable<CanvasImageSource>; subjectBox: SubjectBox }>;
}

export interface CompositorDeps {
  assetUrl: (relativePath: string) => string;
  loadBackground?: (url: string, size: Size) => Promise<Drawable<CanvasImageSource>>;
  compose?: typeof composeFinal;
}

/** Window i gets shot i; with fewer shots than windows the last one repeats. */
function fillWindows(windows: Rect[], request: CompositeRequest) {
  const shots = request.shots?.length ? request.shots : [{ foreground: request.foreground, subjectBox: request.subjectBox }];
  return windows.map((window, i) => ({ window, ...shots[Math.min(i, shots.length - 1)]! }));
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
  return (deps.compose ?? composeFinal)(
    {
      output,
      window: frame.window,
      background: image,
      composition: background.composition,
      foreground: request.foreground,
      subjectBox: request.subjectBox,
      frame: frame.image,
      sponsors: frame.sponsors,
      shadowOpacity: template.output.shadowOpacity,
      windowComposition: frame.config.windowComposition,
      shots: frame.windows.length > 1 ? fillWindows(frame.windows, request) : undefined,
    },
    { jpegQuality: template.output.jpegQuality },
  );
}

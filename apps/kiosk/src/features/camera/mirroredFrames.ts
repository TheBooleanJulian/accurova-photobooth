/**
 * Does this platform hand front-camera frames to canvas already mirrored?
 *
 * iOS (every browser there runs WebKit) delivers user-facing camera frames
 * flipped horizontally, so a canvas capture is a mirror image even though
 * the preview looks right once its CSS flip is applied. Android and desktop
 * browsers deliver true-orientation frames. Captures taken through
 * StreamCaptureProvider must be un-mirrored on the mirrored platforms, or
 * the finished photo comes out reversed.
 */

export interface PlatformHints {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
}

export function frontFramesMirrored(hints?: PlatformHints): boolean {
  const { userAgent, platform, maxTouchPoints } =
    hints ??
    (typeof navigator !== 'undefined'
      ? { userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints }
      : { userAgent: '', platform: '', maxTouchPoints: 0 });
  // iPhone/iPad/iPod in the UA, or iPadOS reporting a desktop Mac platform
  // with touch points.
  return /iP(hone|ad|od)/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
}

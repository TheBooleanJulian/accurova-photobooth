import { describe, expect, it } from 'vitest';
import { frontFramesMirrored, previewCanvasFlip, type PlatformHints } from '../mirroredFrames';

const ipad: PlatformHints = {
  userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
  platform: 'iPad',
  maxTouchPoints: 5,
};
const ipadDesktopUa: PlatformHints = {
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
  platform: 'MacIntel',
  maxTouchPoints: 5,
};
const android: PlatformHints = {
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36',
  platform: 'Linux armv8l',
  maxTouchPoints: 5,
};
const desktop: PlatformHints = {
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  platform: 'Win32',
  maxTouchPoints: 0,
};

describe('frontFramesMirrored (capture un-mirror gate)', () => {
  it('detects iOS platforms whose canvas frames arrive mirrored', () => {
    expect(frontFramesMirrored(ipad)).toBe(true);
    expect(frontFramesMirrored(ipadDesktopUa)).toBe(true);
    expect(frontFramesMirrored(android)).toBe(false);
    expect(frontFramesMirrored(desktop)).toBe(false);
  });
});

describe('previewCanvasFlip (mirror isolation)', () => {
  it('mirrors the preview exactly once on every platform', () => {
    // iOS canvas pixels arrive mirrored: flipping again would cancel the
    // mirror, so no flip. Android/desktop pixels are true: flip creates it.
    expect(previewCanvasFlip('user', ipad)).toBe(false);
    expect(previewCanvasFlip('user', ipadDesktopUa)).toBe(false);
    expect(previewCanvasFlip('user', android)).toBe(true);
    expect(previewCanvasFlip('user', desktop)).toBe(true);
  });

  it('never mirrors a rear-camera preview', () => {
    expect(previewCanvasFlip('environment', ipad)).toBe(false);
    expect(previewCanvasFlip('environment', android)).toBe(false);
  });

  it('is the exact complement of the capture un-mirror for front cameras', () => {
    // Preview flip XOR platform mirroring = mirrored preview; capture
    // un-mirror stays keyed to platform mirroring alone, so final output
    // is true orientation (text reads correctly) on every platform.
    for (const hints of [ipad, ipadDesktopUa, android, desktop]) {
      expect(previewCanvasFlip('user', hints)).toBe(!frontFramesMirrored(hints));
    }
  });
});

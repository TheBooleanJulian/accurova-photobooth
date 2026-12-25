import { describe, expect, it } from 'vitest';
import { frontFramesMirrored, type PlatformHints } from '../mirroredFrames';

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

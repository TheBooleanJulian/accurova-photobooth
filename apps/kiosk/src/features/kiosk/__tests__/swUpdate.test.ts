import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyUpdateIfSafe,
  markUpdatePending,
  resetSwUpdateForTests,
  shouldApplyUpdate,
  updatePending,
} from '../swUpdate';

afterEach(() => resetSwUpdateForTests());

describe('shouldApplyUpdate', () => {
  it('allows welcome and complete screens', () => {
    expect(shouldApplyUpdate('welcome', false)).toBe(true);
    expect(shouldApplyUpdate('complete', false)).toBe(true);
  });

  it('never interrupts a guest mid-flow', () => {
    for (const stage of ['instructions', 'frame', 'camera', 'review', 'background', 'processing', 'result']) {
      expect(shouldApplyUpdate(stage, false)).toBe(false);
    }
    expect(shouldApplyUpdate(null, false)).toBe(false);
  });

  it('allows any stage while the page is hidden', () => {
    expect(shouldApplyUpdate('processing', true)).toBe(true);
    expect(shouldApplyUpdate(null, true)).toBe(true);
  });
});

describe('deferred update application', () => {
  it('waits for a safe moment, then applies exactly once', () => {
    const apply = vi.fn();
    markUpdatePending(apply);
    expect(updatePending()).toBe(true);
    expect(applyUpdateIfSafe('camera', false)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(applyUpdateIfSafe('welcome', false)).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(updatePending()).toBe(false);
    expect(applyUpdateIfSafe('welcome', false)).toBe(false);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('does nothing when no update is pending', () => {
    expect(applyUpdateIfSafe('welcome', false)).toBe(false);
  });
});

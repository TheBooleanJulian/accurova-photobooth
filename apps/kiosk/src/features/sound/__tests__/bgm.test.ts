import { describe, expect, it, vi } from 'vitest';
import { BGM_PATTERN, BGM_SCALE, BgmPlayer, bgmNoteAt } from '../bgm';

describe('bgm melody pattern', () => {
  it('is deterministic and pentatonic', () => {
    expect(BGM_PATTERN).toHaveLength(32);
    expect(bgmNoteAt(0)).toBe(BGM_SCALE[0]);
    expect(bgmNoteAt(1)).toBeNull();
    expect(bgmNoteAt(2)).toBe(BGM_SCALE[2]);
    for (let step = 0; step < 64; step++) {
      const note = bgmNoteAt(step);
      if (note !== null) expect(BGM_SCALE).toContain(note);
    }
  });

  it('wraps around the loop', () => {
    expect(bgmNoteAt(32)).toBe(bgmNoteAt(0));
    expect(bgmNoteAt(-1)).toBe(bgmNoteAt(31));
  });
});

describe('BgmPlayer', () => {
  function fakeAudio() {
    const oscillators: Array<{ type: string; frequency: number }> = [];
    const gains: Array<{ value: number }> = [];
    const ctx = {
      currentTime: 0,
      destination: {},
      resume: vi.fn(async () => undefined),
      createGain: () => {
        const gain = { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
        gains.push(gain);
        return { gain, connect: () => ({ connect: () => undefined }) };
      },
      createBiquadFilter: () => ({ type: '', frequency: { value: 0 }, connect: () => ({}) }),
      createOscillator: () => {
        const osc = {
          type: 'sine',
          frequency: { value: 0, setValueAtTime: (v: number) => { osc.frequency.value = v; } },
          connect: () => ({ connect: () => undefined }),
          start: vi.fn(),
          stop: vi.fn(),
        };
        oscillators.push(osc as unknown as { type: string; frequency: number });
        return osc;
      },
    };
    return { ctx, oscillators, gains };
  }

  it('starts on the scheduler, plays scale notes, and stops cleanly', () => {
    const { ctx, oscillators } = fakeAudio();
    let tick: (() => void) | null = null;
    const clearIntervalFn = vi.fn();
    const player = new BgmPlayer({
      createContext: () => ctx as unknown as AudioContext,
      setIntervalFn: (cb) => { tick = cb; return 7; },
      clearIntervalFn,
    });

    player.start();
    expect(player.playing).toBe(true);
    expect(tick).not.toBeNull();

    ctx.currentTime = 2;
    tick!();
    expect(oscillators.length).toBeGreaterThan(0);
    for (const osc of oscillators) {
      const f = (osc as unknown as { frequency: { value: number } }).frequency.value;
      expect(BGM_SCALE.some((n) => f === n || f === n * 2)).toBe(true);
    }

    player.stop();
    expect(player.playing).toBe(false);
    expect(clearIntervalFn).toHaveBeenCalledWith(7);
  });

  it('starting twice does not double-schedule, and mute silences the master gain', () => {
    const { ctx, gains } = fakeAudio();
    const setIntervalFn = vi.fn(() => 1);
    const player = new BgmPlayer({
      createContext: () => ctx as unknown as AudioContext,
      setIntervalFn,
      clearIntervalFn: vi.fn(),
    });
    player.start();
    player.start();
    expect(setIntervalFn).toHaveBeenCalledTimes(1);
    player.setMuted(true);
    expect(gains[0]!.value).toBe(0);
    player.setMuted(false);
    expect(gains[0]!.value).toBeGreaterThan(0);
    player.stop();
  });
});

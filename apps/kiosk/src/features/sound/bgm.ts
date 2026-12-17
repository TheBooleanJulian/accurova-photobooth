/**
 * Gentle Peranakan-inspired background music, synthesized live with Web
 * Audio — no audio files, nothing to license. A soft pentatonic (pelog-
 * flavoured) plucked melody over a slow two-bar loop, kept quiet under the
 * booth's own sounds. Safari only allows audio after a tap, so the kiosk
 * starts this from its first pointer interaction and pauses it on the
 * result/print screens and while the tab is hidden.
 */

/** Pelog-flavoured pentatonic scale around D4 (Hz), low to high. */
export const BGM_SCALE = [293.66, 349.23, 392.0, 440.0, 523.25, 587.33, 698.46] as const;

/** Two bars of eighth notes as scale degrees; null is a rest. */
export const BGM_PATTERN: ReadonlyArray<number | null> = [
  0, null, 2, null, 4, null, 3, 2,
  1, null, 2, null, 3, null, 2, null,
  0, null, 2, null, 4, null, 5, 4,
  3, 2, 1, null, 2, null, null, null,
];

/** Seconds per eighth-note step (~71 bpm). */
export const BGM_STEP_SECONDS = 0.42;

export const BGM_VOLUME = 0.05;

/** The frequency for a pattern step (wraps), or null for a rest. Deterministic. */
export function bgmNoteAt(step: number): number | null {
  const index = ((step % BGM_PATTERN.length) + BGM_PATTERN.length) % BGM_PATTERN.length;
  const degree = BGM_PATTERN[index];
  return degree === null || degree === undefined ? null : BGM_SCALE[degree % BGM_SCALE.length]!;
}

export interface BgmDeps {
  createContext?: () => AudioContext | null;
  setIntervalFn?: (callback: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
}

function defaultContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return Ctor ? new Ctor() : null;
}

/**
 * Lookahead scheduler: a timer keeps ~0.35s of notes queued on the audio
 * clock, so timing stays steady even when the main thread is busy.
 */
export class BgmPlayer {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private timer: unknown = null;
  private step = 0;
  private nextTime = 0;
  private muted = false;
  playing = false;

  constructor(private readonly deps: BgmDeps = {}) {}

  start(): void {
    if (this.playing) return;
    this.ctx ??= (this.deps.createContext ?? defaultContext)();
    const ctx = this.ctx;
    if (!ctx) return;
    void ctx.resume().catch(() => undefined);
    if (!this.master) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1400;
      this.master = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : BGM_VOLUME;
      this.master.connect(filter).connect(ctx.destination);
    }
    this.step = 0;
    this.nextTime = ctx.currentTime + 0.1;
    const setIntervalFn = this.deps.setIntervalFn ?? ((cb: () => void, ms: number) => setInterval(cb, ms));
    this.timer = setIntervalFn(() => this.schedule(), 120);
    this.playing = true;
  }

  stop(): void {
    if (this.timer !== null) {
      (this.deps.clearIntervalFn ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>)))(this.timer);
      this.timer = null;
    }
    this.playing = false;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master) this.master.gain.value = muted ? 0 : BGM_VOLUME;
  }

  /** Queues every note due in the lookahead window. Called by the timer. */
  schedule(): void {
    const ctx = this.ctx;
    if (!ctx || !this.playing) return;
    while (this.nextTime < ctx.currentTime + 0.35) {
      const frequency = bgmNoteAt(this.step);
      if (frequency !== null) this.pluck(frequency, this.nextTime);
      this.step += 1;
      this.nextTime += BGM_STEP_SECONDS;
    }
  }

  /** A soft gamelan-like pluck: sine body with a quiet octave shimmer. */
  private pluck(frequency: number, at: number): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.5, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.4);
    gain.connect(master);
    for (const [type, mult, level] of [['sine', 1, 1], ['triangle', 2, 0.18]] as const) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(frequency * mult, at);
      const voice = ctx.createGain();
      voice.gain.value = level;
      osc.connect(voice).connect(gain);
      osc.start(at);
      osc.stop(at + 1.45);
    }
  }
}

const player = new BgmPlayer();

export function startBgm(): void {
  player.start();
}

export function stopBgm(): void {
  player.stop();
}

export function setBgmMuted(muted: boolean): void {
  player.setMuted(muted);
}

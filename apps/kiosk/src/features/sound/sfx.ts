/**
 * Small synthesized sound effects (Web Audio), so there are no audio files to
 * host or license. Safari only allows audio after a tap: call `unlockSound()`
 * from a button handler (the welcome screen's Start does).
 */

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  ctx ??= new Ctor();
  return ctx;
}

/** Call from a tap handler; harmless to call repeatedly. */
export function unlockSound(): void {
  const a = audio();
  if (a && a.state === 'suspended') void a.resume().catch(() => undefined);
}

function tone(frequency: number, start: number, duration: number, volume = 0.25, type: OscillatorType = 'sine') {
  const a = audio();
  if (!a || a.state !== 'running') return;
  const t0 = a.currentTime + start;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, t0);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain).connect(a.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
}

/** One countdown second. The last tick is higher. */
export function playTick(last = false): void {
  tone(last ? 1320 : 880, 0, 0.15, 0.22, 'sine');
}

/** Camera shutter: a short filtered noise burst. */
export function playShutter(): void {
  const a = audio();
  if (!a || a.state !== 'running') return;
  const length = Math.floor(a.sampleRate * 0.12);
  const buffer = a.createBuffer(1, length, a.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
  const source = a.createBufferSource();
  source.buffer = buffer;
  const filter = a.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.value = 1800;
  const gain = a.createGain();
  gain.gain.value = 0.6;
  source.connect(filter).connect(gain).connect(a.destination);
  source.start();
}

/** The photo is ready: a rising three-note chime. */
export function playSuccess(): void {
  tone(784, 0, 0.25, 0.2, 'triangle');
  tone(988, 0.12, 0.25, 0.2, 'triangle');
  tone(1319, 0.24, 0.45, 0.2, 'triangle');
}

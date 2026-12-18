import type { CaptureRecord } from '@accurova/shared-types';
import { describe, expect, it } from 'vitest';
import {
  initialSession,
  isBusy,
  resumeSession,
  transition,
  type SessionEvent,
  type SessionState,
} from '../sessionMachine';
import { createSessionStore, memoryPersistence } from '../sessionStore';

const capture: CaptureRecord = {
  captureMethod: 'stream',
  width: 1080,
  height: 1920,
  megapixels: 2.07,
  mimeType: 'image/jpeg',
  fileSize: 400_000,
  latencyMs: 90,
  capturedAt: '2026-11-12T01:00:00.000Z',
  nativeStill: false,
};
const T0 = Date.parse('2026-11-12T01:00:00Z');
const run = (events: SessionEvent[], from = initialSession('lrdt', 'en')) => events.reduce(transition, from);

// welcome -> instructions -> frame -> background -> camera -> review -> processing (one shot)
const toProcessing: SessionEvent[] = [
  { type: 'START', at: T0 },
  { type: 'READY' },
  { type: 'SELECT_FRAME', frameId: 'classic', shotCount: 1 },
  { type: 'CONFIRM_FRAME' },
  { type: 'SELECT_BACKGROUND', backgroundId: 'marina-bay-sands' },
  { type: 'CONFIRM_BACKGROUND' },
  { type: 'CAPTURED', capture },
  { type: 'CONFIRM_PHOTO' },
];
const delivered: SessionEvent = { type: 'DELIVERED', token: 'tok', expiresAt: '2026-11-13T01:00:00Z' };

describe('session machine', () => {
  it('walks the whole visitor flow', () => {
    const stages: string[] = [];
    let state = initialSession('lrdt', 'en');
    for (const event of [...toProcessing, { type: 'SESSION_CREATED', sessionId: 's1' }, { type: 'JOB_STARTED', jobId: 'j1' }, delivered, { type: 'DONE' }] as SessionEvent[]) {
      state = transition(state, event);
      stages.push(state.stage);
    }
    expect(stages).toEqual(['instructions', 'frame', 'frame', 'background', 'background', 'camera', 'review', 'processing', 'processing', 'processing', 'result', 'complete']);
    expect(state).toMatchObject({ sessionId: 's1', jobId: 'j1', backgroundId: 'marina-bay-sands', delivery: { token: 'tok' } });
  });

  it('ignores events that do not belong to the current stage', () => {
    const welcome = initialSession('lrdt', 'en');
    for (const event of [{ type: 'READY' }, { type: 'CONFIRM_PHOTO' }, delivered, { type: 'DONE' }, { type: 'RETAKE' }] as SessionEvent[]) {
      expect(transition(welcome, event)).toBe(welcome);
    }
    const frame = run(toProcessing.slice(0, 2));
    expect(transition(frame, { type: 'CONFIRM_FRAME' })).toBe(frame); // nothing selected yet
    const background = run(toProcessing.slice(0, 4));
    expect(transition(background, { type: 'CONFIRM_BACKGROUND' })).toBe(background); // nothing selected yet
    const processing = run(toProcessing);
    // Back always leaves processing (the persistent nav must work mid-compose);
    // Retake still needs a failure first.
    expect(transition(processing, { type: 'BACK' })).toMatchObject({ stage: 'background', shots: [], capture: null });
    expect(transition(processing, { type: 'RETAKE' })).toBe(processing);
  });

  it('only allows changing language before starting', () => {
    expect(run([{ type: 'SET_LOCALE', locale: 'zh-CN' }]).locale).toBe('zh-CN');
    expect(run([{ type: 'START', at: T0 }, { type: 'SET_LOCALE', locale: 'zh-CN' }]).locale).toBe('en');
  });

  it('counts retakes and discards everything made from the old photo', () => {
    const state = run([...toProcessing.slice(0, 7), { type: 'RETAKE' }]);
    expect(state).toMatchObject({ stage: 'camera', capture: null, retakes: 1 });
  });

  it('takes one shot per frame window before processing', () => {
    const strip = initialSession('lrdt', 'en');
    const stripEvents = toProcessing.map((e) => (e.type === 'SELECT_FRAME' ? { ...e, frameId: 'strip', shotCount: 2 } : e));
    const afterFirst = run(stripEvents, strip);
    // The second photo gets its own backdrop choice; the first one stays selected.
    expect(afterFirst).toMatchObject({
      stage: 'background',
      shots: [capture],
      shotBackgrounds: ['marina-bay-sands'],
      backgroundId: 'marina-bay-sands',
      capture: null,
    });
    expect(transition(afterFirst, { type: 'BACK' })).toBe(afterFirst); // no changing the frame mid-strip
    const second = run([{ type: 'SELECT_BACKGROUND', backgroundId: 'merlion' }, { type: 'CONFIRM_BACKGROUND' }], afterFirst);
    expect(second).toMatchObject({ stage: 'camera', shots: [capture] });
    // Going back from the camera keeps the first photo.
    expect(transition(second, { type: 'BACK' })).toMatchObject({ stage: 'background', shots: [capture] });
    // A retake of the second shot keeps the first.
    const retaken = run([{ type: 'CAPTURED', capture }, { type: 'RETAKE' }], second);
    expect(retaken).toMatchObject({ stage: 'camera', shots: [capture], retakes: 1 });
    const done = run([{ type: 'CAPTURED', capture }, { type: 'CONFIRM_PHOTO' }], retaken);
    expect(done).toMatchObject({ stage: 'processing', shots: [capture, capture], shotBackgrounds: ['marina-bay-sands', 'merlion'] });
    // A failed strip that needs a retake starts all shots again.
    const failed = transition(done, { type: 'FAILED', error: { code: 'no-subject', retryable: false, retake: true } });
    expect(transition(failed, { type: 'RETAKE' })).toMatchObject({ stage: 'camera', shots: [] });
    expect(afterFirst).toMatchObject({ frameId: 'strip', shotCount: 2 });
  });

  it('handles processing failures: retry in place, retake, or go back', () => {
    const processing = run([...toProcessing, { type: 'SESSION_CREATED', sessionId: 's1' }, { type: 'JOB_STARTED', jobId: 'j1' }]);
    expect(isBusy(processing)).toBe(true);

    const network = transition(processing, { type: 'FAILED', error: { code: 'network', retryable: true, retake: false } });
    expect(isBusy(network)).toBe(false);
    expect(transition(network, { type: 'RETRY' })).toMatchObject({ stage: 'processing', error: null, sessionId: 's1' });
    expect(transition(network, { type: 'BACK' })).toMatchObject({ stage: 'background', error: null, shots: [] });

    const noSubject = transition(processing, { type: 'FAILED', error: { code: 'no-subject', retryable: false, retake: true } });
    expect(transition(noSubject, { type: 'RETRY' })).toBe(noSubject); // not retryable
    expect(transition(noSubject, { type: 'RETAKE' })).toMatchObject({ stage: 'camera', capture: null, jobId: null, sessionId: 's1', retakes: 1 });
  });

  it('forgets the job when a new server session is created', () => {
    const state = run([...toProcessing, { type: 'SESSION_CREATED', sessionId: 's1' }, { type: 'JOB_STARTED', jobId: 'j1' }, { type: 'SESSION_CREATED', sessionId: 's2' }]);
    expect(state).toMatchObject({ sessionId: 's2', jobId: null });
  });

  it('resets from anywhere, keeping the template and language', () => {
    const state = transition(run([{ type: 'SET_LOCALE', locale: 'zh-CN' }, ...toProcessing]), { type: 'RESET' });
    expect(state).toEqual(initialSession('lrdt', 'zh-CN'));
  });
});

describe('resumeSession', () => {
  const context = { now: T0 + 60_000, hasCaptureImage: true, maxAgeMs: 15 * 60_000 };
  const at = (events: SessionEvent[]) => run(events);

  it('resumes early stages and stages whose photograph survived', () => {
    expect(resumeSession(at(toProcessing.slice(0, 1)), context).stage).toBe('instructions');
    expect(resumeSession(at(toProcessing.slice(0, 3)), context).stage).toBe('frame');
    expect(resumeSession(at(toProcessing.slice(0, 5)), context).stage).toBe('background');
    expect(resumeSession(at(toProcessing.slice(0, 6)), context).stage).toBe('camera');
    expect(resumeSession(at(toProcessing.slice(0, 7)), context).stage).toBe('review');
    // A compose never resumes after a reload: back to the camera instead.
    expect(resumeSession(at(toProcessing), context)).toMatchObject({ stage: 'camera', shots: [], capture: null });
  });

  it('sends the visitor back to the camera when the photograph is gone', () => {
    const resumed = resumeSession(at(toProcessing), { ...context, hasCaptureImage: false });
    expect(resumed).toMatchObject({ stage: 'camera', capture: null, backgroundId: 'marina-bay-sands' });
  });

  it('abandons stale, finished and never-started sessions', () => {
    const fresh = initialSession('lrdt', 'en');
    expect(resumeSession(at(toProcessing), { ...context, now: T0 + 16 * 60_000 })).toEqual(fresh);
    expect(resumeSession(at([...toProcessing, delivered, { type: 'DONE' }]), context)).toEqual(fresh);
    expect(resumeSession(fresh, context)).toEqual(fresh);
  });

  it('keeps showing a result only while its link is valid', () => {
    const result = at([...toProcessing, delivered]);
    expect(resumeSession(result, context).stage).toBe('result');
    const expired: SessionState = { ...result, startedAt: Date.parse('2026-11-13T00:55:00Z') };
    expect(resumeSession(expired, { ...context, now: Date.parse('2026-11-13T01:00:01Z') }).stage).toBe('welcome');
  });
});

describe('session store', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const image = new Blob(['original-bytes'], { type: 'image/jpeg' });

  it('persists the state and the untouched capture, and restores them after a reload', async () => {
    const persistence = memoryPersistence();
    const store = createSessionStore({ templateId: 'lrdt', defaultLocale: 'en', persistence, now: () => T0 + 1000 });
    await store.getState().hydrate();
    store.getState().send({ type: 'START', at: T0 });
    store.getState().send({ type: 'READY' });
    store.getState().send({ type: 'SELECT_FRAME', frameId: 'classic', shotCount: 1 });
    store.getState().send({ type: 'CONFIRM_FRAME' });
    store.getState().send({ type: 'SELECT_BACKGROUND', backgroundId: 'marina-bay-sands' });
    store.getState().send({ type: 'CONFIRM_BACKGROUND' });
    store.getState().setCapture(image, capture);
    await flush();
    expect(persistence.image).toBe(image); // the same Blob, never re-encoded
    expect(persistence.state?.stage).toBe('review');

    const reloaded = createSessionStore({ templateId: 'lrdt', defaultLocale: 'en', persistence, now: () => T0 + 5000 });
    expect(reloaded.getState().hydrated).toBe(false);
    await reloaded.getState().hydrate();
    expect(reloaded.getState()).toMatchObject({ hydrated: true, captureImage: image, session: { stage: 'review' } });

    // Confirming moves the image onto the strip; processing resumes with it.
    reloaded.getState().send({ type: 'CONFIRM_PHOTO' });
    await flush();
    expect(reloaded.getState()).toMatchObject({ captureImage: null, shotImages: [image], session: { stage: 'processing' } });
    expect(persistence.shots).toEqual([image]);
  });

  it('drops the stored image on retake and clears everything on reset', async () => {
    const persistence = memoryPersistence();
    const store = createSessionStore({ templateId: 'lrdt', defaultLocale: 'en', persistence });
    store.getState().send({ type: 'START', at: T0 });
    store.getState().send({ type: 'READY' });
    store.getState().send({ type: 'SELECT_FRAME', frameId: 'classic', shotCount: 1 });
    store.getState().send({ type: 'CONFIRM_FRAME' });
    store.getState().send({ type: 'SELECT_BACKGROUND', backgroundId: 'marina-bay-sands' });
    store.getState().send({ type: 'CONFIRM_BACKGROUND' });
    store.getState().setCapture(image, capture);
    store.getState().send({ type: 'RETAKE' });
    await flush();
    expect(store.getState().captureImage).toBeNull();
    expect(persistence.image).toBeNull();

    store.getState().setCapture(image, capture);
    store.getState().send({ type: 'RESET' });
    await flush();
    expect(store.getState()).toMatchObject({ captureImage: null, session: { stage: 'welcome' } });
    expect(persistence.state).toBeNull();
    expect(persistence.image).toBeNull();
  });

  it('refuses a capture outside the camera stage', () => {
    const store = createSessionStore({ templateId: 'lrdt', defaultLocale: 'en', persistence: memoryPersistence() });
    store.getState().setCapture(image, capture);
    expect(store.getState()).toMatchObject({ captureImage: null, session: { stage: 'welcome' } });
  });

  it('ignores another template’s saved session and survives broken storage', async () => {
    const persistence = memoryPersistence();
    persistence.state = { ...run(toProcessing, initialSession('other', 'en')) };
    const store = createSessionStore({ templateId: 'lrdt', defaultLocale: 'en', persistence, now: () => T0 });
    await store.getState().hydrate();
    expect(store.getState().session.stage).toBe('welcome');

    const broken = { ...memoryPersistence(), loadState: async () => Promise.reject(new Error('blocked')), saveState: async () => Promise.reject(new Error('full')) };
    const fragile = createSessionStore({ templateId: 'lrdt', defaultLocale: 'en', persistence: broken });
    await fragile.getState().hydrate();
    fragile.getState().send({ type: 'START', at: T0 });
    await flush();
    expect(fragile.getState()).toMatchObject({ hydrated: true, session: { stage: 'instructions' } });
  });
});

describe('offline result (composed before delivery)', () => {
  const composed: SessionEvent = { type: 'COMPOSED', localDeliveryId: 'local-1', sessionId: null };

  it('reaches the result on compose, with no delivery yet', () => {
    const state = run([...toProcessing, composed]);
    expect(state).toMatchObject({ stage: 'result', localDeliveryId: 'local-1', delivery: null, error: null });
  });

  it('accepts the delivery token and server session after the result is showing', () => {
    const state = run([...toProcessing, composed, { type: 'SESSION_CREATED', sessionId: 's9' }, delivered]);
    expect(state).toMatchObject({ stage: 'result', sessionId: 's9', delivery: { token: 'tok' } });
  });

  it('still ignores COMPOSED outside processing', () => {
    const welcome = initialSession('lrdt', 'en');
    expect(transition(welcome, composed)).toBe(welcome);
  });

  it('resumes an undelivered result from the persisted photo, and only then', () => {
    const context = { now: T0 + 60_000, hasCaptureImage: true, maxAgeMs: 15 * 60_000 };
    const result = run([...toProcessing, composed]);
    expect(resumeSession(result, { ...context, hasFinalImage: true })).toMatchObject({ stage: 'result', localDeliveryId: 'local-1' });
    expect(resumeSession(result, { ...context, hasFinalImage: false }).stage).toBe('welcome');
  });

  it('resumes straight to the result when composing finished before a reload', () => {
    const context = { now: T0 + 60_000, hasCaptureImage: true, maxAgeMs: 15 * 60_000 };
    const processing = { ...run(toProcessing), localDeliveryId: 'local-1' };
    expect(resumeSession(processing, { ...context, hasFinalImage: true })).toMatchObject({ stage: 'result', error: null });
    // No composed photo survived: never resume the dead compose.
    expect(resumeSession(processing, { ...context, hasFinalImage: false })).toMatchObject({
      stage: 'camera',
      shots: [],
      localDeliveryId: null,
    });
  });

  it('lets the persistent nav leave review and processing, and recovers from a watchdog timeout', () => {
    const review = run(toProcessing.slice(0, 7));
    expect(transition(review, { type: 'BACK' })).toMatchObject({ stage: 'camera', capture: null });

    const processing = run(toProcessing);
    const timedOut = transition(processing, {
      type: 'FAILED',
      error: { code: 'processing', retryable: true, retake: false, ref: 'COMPOSE_TIMEOUT' },
    });
    expect(timedOut).toMatchObject({ stage: 'processing', error: { ref: 'COMPOSE_TIMEOUT' } });
    expect(isBusy(timedOut)).toBe(false);
    expect(transition(timedOut, { type: 'RETRY' })).toMatchObject({ stage: 'processing', error: null });
    expect(transition(timedOut, { type: 'RESET' }).stage).toBe('welcome');
    // Start over works mid-compose too, before any failure.
    expect(transition(processing, { type: 'RESET' }).stage).toBe('welcome');
  });
});

describe('session store final photo', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const finalBlob = new Blob(['final-bytes'], { type: 'image/jpeg' });

  it('persists the composed photo and restores the printable result after a reload', async () => {
    const persistence = memoryPersistence();
    const store = createSessionStore({ templateId: 'lrdt', defaultLocale: 'en', persistence, now: () => T0 + 1000 });
    await store.getState().hydrate();
    for (const event of toProcessing) store.getState().send(event);
    store.getState().setFinal(finalBlob);
    store.getState().send({ type: 'COMPOSED', localDeliveryId: 'local-1', sessionId: null });
    await flush();
    expect(persistence.final).toBe(finalBlob);
    expect(store.getState()).toMatchObject({ finalImage: finalBlob, session: { stage: 'result', delivery: null } });

    const reloaded = createSessionStore({ templateId: 'lrdt', defaultLocale: 'en', persistence, now: () => T0 + 5000 });
    await reloaded.getState().hydrate();
    expect(reloaded.getState()).toMatchObject({
      finalImage: finalBlob,
      session: { stage: 'result', localDeliveryId: 'local-1', delivery: null },
    });

    reloaded.getState().send({ type: 'RESET' });
    await flush();
    expect(reloaded.getState().finalImage).toBeNull();
    expect(persistence.final).toBeNull();
  });
});

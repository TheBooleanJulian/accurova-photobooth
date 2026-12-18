import type { CaptureRecord, SessionStage } from '@accurova/shared-types';

/**
 * The visitor flow as a pure state machine. No timers, no network, no DOM:
 * screens send events, this decides the next state. Invalid events are
 * ignored, so a double tap or a late callback can never skip a step.
 *
 *   welcome → instructions → frame → background → (camera ⇄ review) × shotCount → processing → result → complete
 *
 * The backdrop is chosen before the camera so the camera can preview the visitor on it.
 *
 * The result stage is reached as soon as the photograph is composed
 * (COMPOSED): printing works from the local photo immediately, and the
 * download delivery (DELIVERED) may land afterwards, whenever the offline
 * upload queue drains.
 */

export type SessionErrorCode =
  | 'camera'
  | 'network'
  | 'timeout'
  | 'no-subject'
  | 'processing'
  | 'not-configured'
  | 'delivery';

export interface SessionError {
  code: SessionErrorCode;
  /** The same step can be tried again as it is. */
  retryable: boolean;
  /** The photograph itself is the problem: send the visitor back to the camera. */
  retake: boolean;
  /**
   * Short guest-safe diagnostic code (e.g. SEG_TIMEOUT) shown on the error
   * screen so a field report names the failing step. Never carries internals.
   */
  ref?: string;
}

export interface SessionState {
  stage: SessionStage;
  templateId: string;
  locale: string;
  /** When the visitor pressed start (epoch ms). Used to expire stale sessions after a reload. */
  startedAt: number | null;
  /** Facts about the capture under review. The image itself is stored separately. */
  capture: CaptureRecord | null;
  /** The frame the visitor chose; null until chosen. */
  frameId: string | null;
  /** How many photos this session takes (one per window of the chosen frame). */
  shotCount: number;
  /** Confirmed shots so far, in window order. Images are stored separately. */
  shots: CaptureRecord[];
  /** The backdrop chosen for each confirmed shot (same order as `shots`). */
  shotBackgrounds: string[];
  retakes: number;
  backgroundId: string | null;
  /** Server-side ids, kept so a reload can resume the same idempotent job. */
  sessionId: string | null;
  jobId: string | null;
  /** Local delivery-queue id for the composed photo, while its upload is pending. */
  localDeliveryId: string | null;
  delivery: { token: string; expiresAt: string } | null;
  error: SessionError | null;
}

export type SessionEvent =
  | { type: 'SET_LOCALE'; locale: string }
  | { type: 'START'; at: number }
  | { type: 'READY' }
  | { type: 'BACK' }
  | { type: 'CAPTURED'; capture: CaptureRecord }
  | { type: 'RETAKE' }
  | { type: 'CONFIRM_PHOTO' }
  | { type: 'SELECT_FRAME'; frameId: string; shotCount: number }
  | { type: 'CONFIRM_FRAME' }
  | { type: 'SELECT_BACKGROUND'; backgroundId: string }
  | { type: 'CONFIRM_BACKGROUND' }
  | { type: 'SESSION_CREATED'; sessionId: string }
  | { type: 'JOB_STARTED'; jobId: string }
  /** The photograph is composed and persisted locally; printing is unlocked. */
  | { type: 'COMPOSED'; localDeliveryId: string; sessionId?: string | null }
  | { type: 'DELIVERED'; token: string; expiresAt: string }
  | { type: 'FAILED'; error: SessionError }
  | { type: 'RETRY' }
  | { type: 'DONE' }
  | { type: 'RESET' };

export function initialSession(templateId: string, locale: string, shotCount = 1): SessionState {
  return {
    stage: 'welcome',
    templateId,
    locale,
    startedAt: null,
    capture: null,
    frameId: null,
    shotCount,
    shots: [],
    shotBackgrounds: [],
    retakes: 0,
    backgroundId: null,
    sessionId: null,
    jobId: null,
    localDeliveryId: null,
    delivery: null,
    error: null,
  };
}

/** Clears every photograph and what was derived from it, keeping the server session for reuse. */
const discardPhoto = (state: SessionState): SessionState => ({
  ...state,
  capture: null,
  shots: [],
  shotBackgrounds: [],
  jobId: null,
  localDeliveryId: null,
  delivery: null,
  error: null,
});

export function transition(state: SessionState, event: SessionEvent): SessionState {
  if (event.type === 'RESET') return initialSession(state.templateId, state.locale, state.shotCount);

  switch (state.stage) {
    case 'welcome':
      if (event.type === 'SET_LOCALE') return { ...state, locale: event.locale };
      if (event.type === 'START') return { ...state, stage: 'instructions', startedAt: event.at };
      return state;

    case 'instructions':
      if (event.type === 'READY') return { ...state, stage: 'frame' };
      if (event.type === 'BACK') return { ...state, stage: 'welcome', startedAt: null };
      return state;

    case 'frame':
      if (event.type === 'SELECT_FRAME') {
        return { ...state, frameId: event.frameId, shotCount: Math.max(1, event.shotCount) };
      }
      if (event.type === 'CONFIRM_FRAME' && state.frameId) return { ...state, stage: 'background' };
      if (event.type === 'BACK') return { ...state, stage: 'instructions' };
      return state;

    case 'camera':
      if (event.type === 'CAPTURED') return { ...state, stage: 'review', capture: event.capture, error: null };
      if (event.type === 'FAILED') return { ...state, error: event.error };
      if (event.type === 'RETRY') return { ...state, error: null };
      // Back to this shot's backdrop; earlier confirmed shots stay.
      if (event.type === 'BACK') return { ...state, capture: null, error: null, stage: 'background' };
      return state;

    case 'review':
      // A retake replaces only the shot under review; earlier confirmed shots stay.
      if (event.type === 'RETAKE') return { ...state, capture: null, error: null, stage: 'camera', retakes: state.retakes + 1 };
      // The persistent Back control returns to the camera for this shot.
      if (event.type === 'BACK') return { ...state, capture: null, error: null, stage: 'camera' };
      if (event.type === 'CONFIRM_PHOTO' && state.capture && state.backgroundId) {
        const shots = [...state.shots, state.capture];
        const shotBackgrounds = [...state.shotBackgrounds, state.backgroundId];
        const done = shots.length >= state.shotCount;
        // Each further shot gets its own backdrop choice (the last one stays selected).
        return { ...state, shots, shotBackgrounds, capture: null, stage: done ? 'processing' : 'background', error: null };
      }
      return state;

    case 'background':
      if (event.type === 'SELECT_BACKGROUND') return { ...state, backgroundId: event.backgroundId };
      if (event.type === 'CONFIRM_BACKGROUND' && state.backgroundId) return { ...state, stage: 'camera', error: null };
      // Changing the frame is only possible before the first photo is kept.
      if (event.type === 'BACK' && state.shots.length === 0) return { ...state, stage: 'frame' };
      return state;

    case 'processing':
      if (event.type === 'SESSION_CREATED') return { ...state, sessionId: event.sessionId, jobId: null };
      if (event.type === 'JOB_STARTED') return { ...state, jobId: event.jobId };
      if (event.type === 'COMPOSED') {
        return {
          ...state,
          stage: 'result',
          localDeliveryId: event.localDeliveryId,
          sessionId: event.sessionId ?? state.sessionId,
          error: null,
        };
      }
      if (event.type === 'DELIVERED') {
        return { ...state, stage: 'result', delivery: { token: event.token, expiresAt: event.expiresAt }, error: null };
      }
      if (event.type === 'FAILED') return { ...state, error: event.error };
      if (event.type === 'RETRY' && state.error?.retryable) return { ...state, error: null };
      // A failure lets the visitor retake; Back always leaves processing —
      // the persistent nav must work even while a compose is running (the
      // screen aborts the in-flight pipeline as it unmounts).
      if (event.type === 'RETAKE' && state.error) {
        return { ...discardPhoto(state), stage: 'camera', retakes: state.retakes + 1 };
      }
      if (event.type === 'BACK') return { ...discardPhoto(state), stage: 'background' };
      return state;

    case 'result':
      // The upload queue may deliver after the photo is already printable:
      // record the server session and the token whenever they land.
      if (event.type === 'SESSION_CREATED') return { ...state, sessionId: event.sessionId };
      if (event.type === 'DELIVERED') {
        return { ...state, delivery: { token: event.token, expiresAt: event.expiresAt }, error: null };
      }
      if (event.type === 'DONE') return { ...state, stage: 'complete' };
      return state;

    case 'complete':
      return state;
  }
}

/** True while the visitor is waiting on the machine, not the other way round. */
export const isBusy = (state: SessionState) => state.stage === 'processing' && state.error === null;

export interface ResumeContext {
  now: number;
  /** Whether the captured image survived the reload. */
  hasCaptureImage: boolean;
  /** Whether the composed final photograph survived the reload. */
  hasFinalImage?: boolean;
  /** Sessions older than this are abandoned rather than resumed. */
  maxAgeMs: number;
}

/**
 * Decides where to continue after Safari reloads the page or the tablet
 * wakes up. The rule: never show a stage whose inputs are gone, and never
 * resume something stale.
 */
export function resumeSession(saved: SessionState, context: ResumeContext): SessionState {
  const fresh = initialSession(saved.templateId, saved.locale);
  if (saved.stage === 'welcome' || saved.stage === 'complete') return fresh;
  if (saved.startedAt === null || context.now - saved.startedAt > context.maxAgeMs) return fresh;

  if (saved.stage === 'result') {
    // Printable from the persisted photo even before (or without) delivery;
    // otherwise the result needs a still-valid download link.
    const valid = saved.delivery && Date.parse(saved.delivery.expiresAt) > context.now;
    return valid || context.hasFinalImage ? { ...saved, error: null } : fresh;
  }
  // A compose never survives a reload: its pipeline died with the page, and
  // resuming the stage would restart a spinner that may hang the same way.
  // If the photograph was already composed, show the printable result;
  // otherwise send the visitor back to the camera so a refresh always
  // unsticks the booth.
  if (saved.stage === 'processing') {
    return context.hasFinalImage
      ? { ...saved, stage: 'result', error: null }
      : { ...discardPhoto(saved), stage: 'camera' };
  }
  if (saved.stage === 'instructions' || saved.stage === 'camera') return { ...saved, error: null };

  if (saved.stage === 'frame') return { ...discardPhoto(saved), error: null };
  if (saved.stage === 'background' && saved.shots.length === 0) return { ...saved, error: null };
  // review and a later shot's backdrop need their photographs.
  const needsImages = saved.stage === 'review' ? saved.capture !== null : saved.shots.length > 0;
  if (!needsImages || !context.hasCaptureImage) {
    return { ...discardPhoto(saved), stage: 'camera' };
  }
  return { ...saved, error: null };
}

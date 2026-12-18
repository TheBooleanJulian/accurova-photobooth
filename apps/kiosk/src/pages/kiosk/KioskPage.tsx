import { TemplateLoadError, type LocaleStrings, type TemplateConfig } from '@accurova/template-engine';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useStore, type StoreApi } from 'zustand';
import { frameOutputSize } from '../../features/compositing/Compositor';
import { useUploadQueueDrain } from '../../features/delivery/useUploadQueue';
import type { QueuedDelivery } from '../../features/delivery/uploadQueue';
import { addHistory } from '../../features/history/history';
import { setBgmMuted, startBgm, stopBgm } from '../../features/sound/bgm';
import { unlockSound } from '../../features/sound/sfx';
import { FrameEngine, FrameError, type LoadedFrame } from '../../features/frames';
import { createTranslate, type Translate } from '../../features/i18n/strings';
import { IdleTimer, watchActivity } from '../../features/kiosk/IdleTimer';
import { applyUpdateIfSafe } from '../../features/kiosk/swUpdate';
import { WakeLockController } from '../../features/kiosk/WakeLock';
import { isBusy, type SessionEvent } from '../../features/session/sessionMachine';
import { createSessionStore, type SessionStore } from '../../features/session/sessionStore';
import { createAssetCache, templateAssetPaths, type AssetCache } from '../../features/templates/assetCache';
import { templateRegistry } from '../../features/templates/registry';
import { CameraStage, FrameStage, InstructionsStage, ReviewStage, WelcomeStage } from './CaptureStages';
import { BackgroundStage, CompleteStage, ProcessingStage, ResultStage } from './ResultStages';
import { OfflineChip, themeStyle, type KioskContext } from './ui';

interface Booth {
  template: TemplateConfig;
  /** Every usable frame; the template's default first. */
  frames: LoadedFrame[];
  store: StoreApi<SessionStore>;
  /** Template artwork held as blob URLs, so compose never fetches mid-flow. */
  assets: AssetCache;
}

/** Loads everything a booth needs before a visitor can start: template, frame, saved session. */
function useBooth(templateId: string) {
  const [booth, setBooth] = useState<Booth | null>(null);
  const [problem, setProblem] = useState<{ message: string; details: string[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let assets: AssetCache | null = null;
    setBooth(null);
    setProblem(null);
    (async () => {
      const template = await templateRegistry.load(templateId);
      // Fetch every artwork file now, while the connection works: compose
      // loads backgrounds at render time, and a hotspot drop mid-flow must
      // not take a guest's photo down with it.
      assets = createAssetCache();
      const cache = assets;
      const assetUrl = (path: string) => cache.resolve(templateRegistry.assetUrl(template.id, path));
      await cache.preload(templateAssetPaths(template).map((path) => templateRegistry.assetUrl(template.id, path)));
      const engine = new FrameEngine(assetUrl);
      // Validate every frame now, so broken artwork is caught before anyone queues up.
      // A broken extra frame is left out; a broken default frame stops the booth.
      const frames: LoadedFrame[] = [];
      for (const config of template.frames) {
        try {
          frames.push(await engine.load(config, frameOutputSize(template, config)));
        } catch (error) {
          if (config.id === template.defaultFrameId) throw error;
        }
      }
      frames.sort((a, b) => Number(b.config.id === template.defaultFrameId) - Number(a.config.id === template.defaultFrameId));
      const store = createSessionStore({
        templateId: template.id,
        defaultLocale: template.defaultLocale,
        shotCount: frames[0]!.windows.length,
      });
      await store.getState().hydrate();
      if (!cancelled) setBooth({ template, frames, store, assets: cache });
      else cache.clear();
    })().catch((error: Error) => {
      assets?.clear();
      if (cancelled) return;
      const details =
        error instanceof TemplateLoadError ? error.issues : error instanceof FrameError ? error.validation.errors : [];
      setProblem({ message: error.message, details });
    });
    return () => {
      cancelled = true;
    };
  }, [templateId]);

  return { booth, problem };
}

const IDLE_WARNING_SECONDS = 15;

/**
 * Navigation that is always on screen, on every stage after welcome —
 * including while a photo is being created. Back returns one step where
 * the flow allows it; Start over abandons the session (which also aborts
 * any in-flight compose as its screen unmounts). The welcome screen needs
 * neither, and the complete screen carries its own Start over.
 */
function NavBar({ t, session, send }: { t: Translate; session: KioskContext['session']; send: KioskContext['send'] }) {
  const { stage } = session;
  if (stage === 'welcome' || stage === 'complete') return null;
  const canBack =
    stage === 'instructions' ||
    stage === 'frame' ||
    stage === 'camera' ||
    stage === 'review' ||
    stage === 'processing' ||
    (stage === 'background' && session.shots.length === 0);
  const look =
    'min-h-14 rounded-full border-2 border-[var(--k-primary)] bg-[var(--k-surface)]/85 px-6 text-lg font-semibold text-[var(--k-primary)] transition-transform active:scale-[0.97]';
  return (
    <nav aria-label="Booth navigation" className="fixed bottom-4 left-4 z-40 flex gap-3">
      {canBack && (
        <button type="button" onClick={() => send({ type: 'BACK' })} className={look}>
          {t('action.back')}
        </button>
      )}
      <button type="button" onClick={() => send({ type: 'RESET' })} className={look}>
        {t('action.startOver')}
      </button>
    </nav>
  );
}

/** "Are you still there?" with a countdown; any tap keeps the session. */
function IdleWarning({ t, onStay, onTimeout }: { t: Translate; onStay: () => void; onTimeout: () => void }) {
  const [left, setLeft] = useState(IDLE_WARNING_SECONDS);
  useEffect(() => {
    if (left <= 0) {
      onTimeout();
      return;
    }
    const timer = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [left, onTimeout]);
  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-8 bg-black/75 px-10 text-center text-white"
      onPointerDown={onStay}
    >
      <p className="text-5xl font-semibold">{t('idle.title')}</p>
      <p className="text-3xl opacity-85">{t('idle.body', { n: left })}</p>
      <button
        type="button"
        onClick={onStay}
        className="min-h-24 min-w-72 rounded-full bg-white px-12 text-3xl font-semibold text-black active:scale-[0.97]"
      >
        {t('idle.continue')}
      </button>
    </div>
  );
}

/** The visitor-facing kiosk for one template. Contains no admin controls or links. */
export function KioskPage() {
  const { templateId = '' } = useParams();
  const { booth, problem } = useBooth(templateId);

  if (problem) {
    return (
      <main className="mx-auto flex h-full max-w-xl flex-col justify-center gap-4 px-6">
        <h1 className="text-2xl font-semibold">This booth is not available</h1>
        <p className="text-muted">{problem.message}</p>
        {problem.details.length > 0 && (
          <ul className="list-disc pl-5 font-mono text-sm text-warn">
            {problem.details.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
          </ul>
        )}
      </main>
    );
  }
  if (!booth) return <main className="grid h-full place-items-center text-muted">Loading…</main>;
  return <Kiosk key={booth.template.id} {...booth} />;
}

function Kiosk({ template, frames, store, assets }: Booth) {
  const session = useStore(store, (state) => state.session);
  const captureImage = useStore(store, (state) => state.captureImage);
  const shotImages = useStore(store, (state) => state.shotImages);
  const finalImage = useStore(store, (state) => state.finalImage);
  const [strings, setStrings] = useState<LocaleStrings>({});
  const [musicOn, setMusicOn] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);
  const unlockedRef = useRef(false);
  const rootRef = useRef<HTMLElement>(null);

  const send = useCallback((event: SessionEvent) => store.getState().send(event), [store]);
  // Preloaded blob URLs where available: asset loads stay local all session.
  const assetUrl = useCallback(
    (path: string) => assets.resolve(templateRegistry.assetUrl(template.id, path)),
    [assets, template.id],
  );
  const setFinal = useCallback((image: Blob) => store.getState().setFinal(image), [store]);

  // Locale strings. A failed load falls back to the built-in English copy.
  useEffect(() => {
    let cancelled = false;
    templateRegistry
      .loadLocale(template.id, session.locale)
      .then((loaded) => !cancelled && setStrings(loaded))
      .catch(() => !cancelled && setStrings({}));
    document.documentElement.lang = session.locale;
    return () => {
      cancelled = true;
    };
  }, [template.id, session.locale]);
  const t = useMemo(() => createTranslate(strings), [strings]);

  // Keep the screen awake while the kiosk is open (best effort; see WakeLock.ts).
  useEffect(() => {
    const wakeLock = new WakeLockController();
    void wakeLock.enable();
    return () => void wakeLock.disable();
  }, []);

  // Reset abandoned sessions, after a visible warning. Idle never counts while the booth itself is working.
  const idleRef = useRef<IdleTimer>(null);
  const [idleWarning, setIdleWarning] = useState(false);
  useEffect(() => {
    const timer = new IdleTimer(template.session.idleResetSeconds * 1000, () => setIdleWarning(true));
    idleRef.current = timer;
    const detach = watchActivity(window, timer);
    return () => {
      detach();
      timer.stop();
    };
  }, [template.session.idleResetSeconds, send]);
  const waiting = session.stage === 'welcome' || isBusy(session);
  useEffect(() => {
    const timer = idleRef.current;
    setIdleWarning(false);
    if (!timer) return;
    if (waiting) timer.stop();
    else timer.start();
  }, [waiting, session.stage]);
  const stillHere = useCallback(() => {
    setIdleWarning(false);
    idleRef.current?.start();
  }, []);
  const giveUp = useCallback(() => {
    setIdleWarning(false);
    send({ type: 'RESET' });
  }, [send]);

  // Remember delivered photos so the welcome screen can show them again.
  const delivered = session.delivery;
  useEffect(() => {
    if (delivered) {
      addHistory(template.id, {
        token: delivered.token,
        expiresAt: delivered.expiresAt,
        at: Date.now(),
        frameId: store.getState().session.frameId ?? template.defaultFrameId,
      });
    }
  }, [delivered, template.id, template.defaultFrameId, store]);

  // The offline delivery queue drains for as long as the kiosk is open —
  // across guests, reloads and network drops. A photo delivered after its
  // guest has gone still lands in Recent photos for a later scan or reprint.
  useUploadQueueDrain(
    useCallback(
      (record: QueuedDelivery) => {
        if (!record.delivery) return;
        const current = store.getState().session;
        if (record.id === current.localDeliveryId) {
          if (record.serverSessionId && record.serverSessionId !== current.sessionId) {
            send({ type: 'SESSION_CREATED', sessionId: record.serverSessionId });
          }
          send({ type: 'DELIVERED', token: record.delivery.token, expiresAt: record.delivery.expiresAt });
        }
        if (record.templateId === template.id) {
          addHistory(template.id, {
            token: record.delivery.token,
            expiresAt: record.delivery.expiresAt,
            at: Date.now(),
            frameId: record.frameId ?? template.defaultFrameId,
          });
        }
      },
      [send, store, template.id, template.defaultFrameId],
    ),
  );

  // Background music: welcome through capture, quiet or off elsewhere. It
  // can only start after the first tap (Safari audio rules), pauses while
  // the tab is hidden, and stops for processing/result/complete so it never
  // competes with printing or the success chime.
  useEffect(() => {
    const onVisibility = () => setTabVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  const musicStage = ['welcome', 'instructions', 'frame', 'camera', 'review', 'background'].includes(session.stage);
  useEffect(() => {
    setBgmMuted(!musicOn);
    if (musicOn && musicStage && tabVisible && unlockedRef.current) startBgm();
    else stopBgm();
  }, [musicOn, musicStage, tabVisible, session.stage]);
  useEffect(() => () => stopBgm(), []);

  // A waiting app update activates only at a guest-safe moment (welcome
  // or complete screen, or while the page is hidden) — never mid-flow.
  useEffect(() => {
    applyUpdateIfSafe(session.stage, document.visibilityState === 'hidden');
  }, [session.stage]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') applyUpdateIfSafe(session.stage, true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [session.stage]);

  const frame = frames.find((f) => f.config.id === session.frameId) ?? frames[0]!;
  const ctx: KioskContext = { template, frame, frames, t, session, store, send, assetUrl };

  return (
    <main
      ref={rootRef}
      style={themeStyle(template)}
      className="h-full w-full touch-manipulation overflow-hidden select-none"
      onContextMenu={(event) => event.preventDefault()}
      // Safari only plays audio after a tap; every tap unlocks it (cheap when already running).
      onPointerDown={() => {
        unlockSound();
        if (!unlockedRef.current) {
          unlockedRef.current = true;
          if (musicOn && musicStage) startBgm();
        }
      }}
    >
      {session.stage === 'welcome' && <WelcomeStage ctx={ctx} onLocale={(locale) => send({ type: 'SET_LOCALE', locale })} />}
      {session.stage === 'instructions' && <InstructionsStage ctx={ctx} />}
      {session.stage === 'frame' && <FrameStage ctx={ctx} />}
      {session.stage === 'camera' && <CameraStage ctx={ctx} />}
      {session.stage === 'review' && <ReviewStage ctx={ctx} image={captureImage} shots={shotImages} />}
      {session.stage === 'background' && <BackgroundStage ctx={ctx} />}
      {session.stage === 'processing' && (
        <ProcessingStage ctx={ctx} capture={shotImages[0] ?? null} captures={shotImages} onFinal={setFinal} />
      )}
      {session.stage === 'result' && <ResultStage ctx={ctx} finalImage={finalImage} />}
      {session.stage === 'complete' && <CompleteStage ctx={ctx} />}
      {(session.stage === 'welcome' || session.stage === 'result' || session.stage === 'complete') && (
        <OfflineChip t={t} />
      )}
      <NavBar t={t} session={session} send={send} />
      <button
        type="button"
        aria-pressed={!musicOn}
        onClick={() => setMusicOn((on) => !on)}
        className="fixed right-4 bottom-4 z-40 min-h-11 rounded-full border-2 border-[var(--k-primary)] bg-[var(--k-surface)]/85 px-5 text-base text-[var(--k-primary)]"
      >
        {musicOn ? t('sound.musicOff') : t('sound.musicOn')}
      </button>
      {idleWarning && <IdleWarning t={t} onStay={stillHere} onTimeout={giveUp} />}
    </main>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { coverCrop } from '@accurova/image-engine';
import {
  CameraManager,
  CameraPreview,
  ImageCaptureProvider,
  StreamCaptureProvider,
  evaluateQuality,
  frontFramesMirrored,
  previewCanvasFlip,
  selectProvider,
  stillSmallerThanStream,
  toCameraError,
  toCaptureRecord,
  type CameraCaptureProvider,
} from '../../features/camera';
import { LOCALE_NAMES } from '../../features/i18n/strings';
import { resolveBackground } from '../../features/backgrounds/BackgroundLibrary';
import { renderFinalImage } from '../../features/compositing/Compositor';
import { ON_DEVICE, cutout, drawLivePreview, liveWork, loadSegmenter } from '../../features/segmentation/onDevice';
import { playShutter, playTick } from '../../features/sound/sfx';
import { APP_VERSION_LABEL } from '../../version';
import { HistoryPanel } from './HistoryPanel';
import { FloatingLogo, WelcomeBackdrop } from './WelcomeAmbience';
import { KioskButton, PositioningGuide, Screen, Spinner, Title, type KioskContext } from './ui';

/** Formats the API accepts as an original capture. Anything else falls back to a stream frame. */
const UPLOADABLE = new Set(['image/jpeg', 'image/png']);

export function WelcomeStage({ ctx, onLocale }: { ctx: KioskContext; onLocale: (locale: string) => void }) {
  const { template, t, session, send, assetUrl } = ctx;
  // Staff deep link: ?calibrate=1 opens Recent photos straight onto the
  // print-calibration sheet (M4), so size checks need no guest flow.
  const [autoCalibrate] = useState(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('calibrate'),
  );
  const [showHistory, setShowHistory] = useState(autoCalibrate);
  const closeHistory = useCallback(() => setShowHistory(false), []);
  // Fetch the background-removal model while the visitor is still on the welcome screen.
  useEffect(() => {
    if (!ON_DEVICE) return;
    void loadSegmenter().catch(() => undefined);
    void loadSegmenter('VIDEO').catch(() => undefined);
  }, []);
  return (
    <Screen className="relative isolate justify-between overflow-hidden">
      <WelcomeBackdrop />
      <div className="relative flex w-full items-center justify-between gap-3">
        {/* Always shown, so staff can find earlier photos; the panel says when there are none yet. */}
        <button
          type="button"
          onClick={() => setShowHistory(true)}
          className="min-h-14 rounded-full border-2 border-[var(--k-primary)] px-7 text-xl text-[var(--k-primary)]"
        >
          {t('history.open')}
        </button>
        <div className="flex gap-3" aria-label={t('welcome.language')}>
        {template.locales.length > 1 &&
          template.locales.map((locale) => (
            <button
              key={locale}
              type="button"
              onClick={() => onLocale(locale)}
              aria-pressed={locale === session.locale}
              className={`min-h-14 rounded-full border-2 border-[var(--k-primary)] px-7 text-xl ${
                locale === session.locale ? 'bg-[var(--k-primary)] text-[var(--k-surface)]' : 'text-[var(--k-primary)]'
              }`}
            >
              {LOCALE_NAMES[locale] ?? locale}
            </button>
          ))}
      </div>
      </div>

      <div className="relative flex flex-col items-center gap-14">
        <div className="flex flex-col items-center gap-3">
          <FloatingLogo src={assetUrl(template.branding.logo)} alt={template.name} />
          <p className="text-2xl font-semibold tracking-[0.25em] text-[var(--k-primary)] uppercase">{t('welcome.tour')}</p>
        </div>
        <KioskButton onClick={() => send({ type: 'START', at: Date.now() })} className="k-pulse min-h-24 min-w-72 text-3xl">
          {t('welcome.start')}
        </KioskButton>
      </div>

      <div className="relative flex flex-col items-center gap-4">
        {(template.sponsors ?? []).filter((sponsor) => sponsor.enabled).length > 0 && (
          <div className="flex flex-col items-center gap-2">
            <p className="text-sm tracking-[0.2em] uppercase opacity-60">{t('welcome.sponsors')}</p>
            <div className="flex flex-wrap items-stretch justify-center gap-3">
              {(template.sponsors ?? [])
                .filter((sponsor) => sponsor.enabled)
                .map((sponsor) => (
                  <div
                    key={sponsor.id}
                    className="flex items-center justify-center rounded-2xl border border-[#D9C6A5] bg-[var(--k-surface)] px-5 py-3 shadow-sm"
                  >
                    <img src={assetUrl(sponsor.asset)} alt={sponsor.name} className="h-14 w-auto max-w-44 object-contain" />
                  </div>
                ))}
            </div>
          </div>
        )}
        <p className="max-w-2xl text-base leading-relaxed opacity-70">{t('welcome.privacy')}</p>
        {/* TBJ habit: every app shows its version on the main menu so the
            running build is identifiable at a glance during support. */}
        <p className="text-sm opacity-50" data-testid="app-version">
          {APP_VERSION_LABEL}
        </p>
      </div>
      {showHistory && <HistoryPanel ctx={ctx} onClose={closeHistory} autoCalibrate={autoCalibrate} />}
    </Screen>
  );
}

/** The visitor picks a frame first; it decides how many photos they take and what the camera previews. */
export function FrameStage({ ctx }: { ctx: KioskContext }) {
  const { frames, t, session, send, assetUrl } = ctx;

  // Nothing chosen yet: start on the default (listed first).
  useEffect(() => {
    if (!frames.some((f) => f.config.id === session.frameId) && frames[0]) {
      send({ type: 'SELECT_FRAME', frameId: frames[0].config.id, shotCount: frames[0].windows.length });
    }
  }, [frames, session.frameId, send]);

  return (
    <Screen className="justify-between gap-6">
      <Title>{t('frame.title')}</Title>
      <div className="flex min-h-0 w-full flex-1 items-center justify-center gap-10 p-2">
        {frames.map((frame) => {
          const selected = frame.config.id === session.frameId;
          const shots = frame.windows.length;
          const label = t(`frame.name.${frame.config.id}`) || frame.config.name;
          return (
            <button
              key={frame.config.id}
              type="button"
              aria-pressed={selected}
              onClick={() => send({ type: 'SELECT_FRAME', frameId: frame.config.id, shotCount: shots })}
              className={`flex h-full max-w-[45%] flex-col items-center gap-3 rounded-2xl p-3 transition-transform active:scale-[0.98] ${
                selected ? 'bg-[var(--k-surface)] ring-[6px] ring-[var(--k-primary)]' : 'opacity-75'
              }`}
            >
              <img
                src={assetUrl(frame.config.asset)}
                alt={label}
                className="min-h-0 flex-1 rounded-lg object-contain shadow-lg"
                style={{ background: 'repeating-conic-gradient(#0001 0 25%, #0000 0 50%) 0 0 / 24px 24px' }}
              />
              <span className="text-xl font-medium">
                {label} · {shots === 1 ? t('frame.shot') : t('frame.shots', { n: shots })}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap justify-center gap-5">
        <KioskButton variant="secondary" onClick={() => send({ type: 'BACK' })}>
          {t('frame.back')}
        </KioskButton>
        <KioskButton onClick={() => send({ type: 'CONFIRM_FRAME' })} disabled={!session.frameId}>
          {t('frame.confirm')}
        </KioskButton>
      </div>
    </Screen>
  );
}

export function InstructionsStage({ ctx }: { ctx: KioskContext }) {
  const { t, send } = ctx;
  return (
    <Screen className="justify-between">
      <Title>{t('instructions.title')}</Title>
      <div className="flex flex-col items-center gap-8">
        <div className="relative h-[38vh] w-[28vh] rounded-3xl bg-[var(--k-text)]/85">
          <PositioningGuide />
        </div>
        <ul className="flex max-w-xl flex-col gap-3 text-2xl leading-snug">
          <li>{t('instructions.stand')}</li>
          <li>{t('instructions.fullBody')}</li>
        </ul>
      </div>
      <div className="flex flex-col items-center gap-3">
        <KioskButton onClick={() => send({ type: 'READY' })}>{t('instructions.continue')}</KioskButton>
        <KioskButton variant="quiet" onClick={() => send({ type: 'BACK' })} className="min-h-14 text-xl">
          {t('instructions.back')}
        </KioskButton>
      </div>
    </Screen>
  );
}

type CameraPhase = 'starting' | 'ready' | 'countdown' | 'capturing' | 'error';

export function CameraStage({ ctx }: { ctx: KioskContext }) {
  const { template, t, send, store, session, assetUrl, frame } = ctx;
  const liveRef = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);
  const managerRef = useRef<CameraManager>(null);
  managerRef.current ??= new CameraManager();
  const manager = managerRef.current;
  const videoRef = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [phase, setPhase] = useState<CameraPhase>('starting');
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null);
  const hasFrame = frameSize !== null;
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const measure = () => setStageSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The picture's on-screen rectangle (object-fit: contain), so the outline sits on the video.
  const box =
    frameSize && stageSize
      ? (() => {
          const scale = Math.min(stageSize.width / frameSize.width, stageSize.height / frameSize.height);
          return { width: frameSize.width * scale, height: frameSize.height * scale };
        })()
      : null;
  const [count, setCount] = useState(0);
  const facing = template.capture.facingMode;

  // WYSIWYG guide for the plain-camera fallback (live cut-out preview not
  // running): the rectangle of the camera frame that will fill this
  // shot's window, from the same coverCrop the final compose applies.
  // The crop is centred, so the rectangle is correct under the mirrored
  // preview too.
  const slot = frame.windows[Math.min(session.shots.length, frame.windows.length - 1)]!;
  const cropGuide =
    frameSize && box
      ? (() => {
          const crop = coverCrop(frameSize, { width: slot.width, height: slot.height });
          const scale = box.width / frameSize.width;
          return {
            left: crop.x * scale,
            top: crop.y * scale,
            width: crop.width * scale,
            height: crop.height * scale,
          };
        })()
      : null;

  // Live preview: the visitor already cut out and standing on the chosen backdrop.
  // Falls back to the plain camera picture if the model cannot run here.
  useEffect(() => {
    if (!stream || !ON_DEVICE) return;
    let stopped = false;
    let backdrop: HTMLImageElement | null = null;
    const chosen = resolveBackground(template, session.backgroundId);
    const image = new Image();
    image.onload = () => (backdrop = image);
    image.src = assetUrl(chosen.image);
    // The window this shot goes into. WYSIWYG: the preview maps the
    // capture into it with the final compose's own crop maths.
    const slot = frame.windows[Math.min(session.shots.length, frame.windows.length - 1)]!;
    const layout = { aspect: slot.width / slot.height };
    // Mirror the preview exactly once: iOS canvas pixels arrive mirrored
    // already, so the flip is platform-corrected (previewCanvasFlip). The
    // backdrop still mirrors for a user-facing camera, so the whole scene
    // reads as a selfie mirror.
    const flip = previewCanvasFlip(facing);
    const mirrorBackdrop = facing === 'user';
    const work = liveWork();
    const loop = async () => {
      while (!stopped) {
        const video = videoRef.current;
        const target = liveRef.current;
        if (!video || !target) break;
        try {
          const drawn = await drawLivePreview(
            video,
            target,
            backdrop,
            work,
            performance.now(),
            flip,
            layout,
            mirrorBackdrop,
          );
          if (drawn && !stopped) setLive(true);
        } catch {
          setLive(false);
          break;
        }
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    };
    void loop();
    return () => {
      stopped = true;
      setLive(false);
    };
  }, [stream, template, session.backgroundId, session.shots.length, frame, assetUrl, facing]);

  const start = useCallback(async () => {
    setPhase('starting');
    setFrameSize(null);
    try {
      // Ask for the largest 4:3 mode; the browser delivers the closest it supports.
      await manager.start({ facingMode: facing, width: 4032, height: 3024 });
      setStream(manager.getStream());
      setPhase('ready');
    } catch (error) {
      if (toCameraError(error).code !== 'interrupted') {
        setStream(null);
        setPhase('error');
      }
    }
  }, [manager, facing]);

  useEffect(() => {
    void start();
    const recover = () => {
      // Safari stops the camera when the tab is hidden or the tablet sleeps.
      if (document.visibilityState === 'visible' && !manager.isLive()) void start();
    };
    const off = manager.onEvent((event) => event === 'ended' && recover());
    document.addEventListener('visibilitychange', recover);
    return () => {
      off();
      document.removeEventListener('visibilitychange', recover);
      manager.stop(); // always release the camera when leaving this screen
    };
  }, [manager, start]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    // The frame size can change on rotation; the guide follows the picture, not the screen.
    const ready = () => setFrameSize(video.videoWidth > 0 ? { width: video.videoWidth, height: video.videoHeight } : null);
    video.addEventListener('loadeddata', ready);
    video.addEventListener('resize', ready);
    return () => {
      video.removeEventListener('loadeddata', ready);
      video.removeEventListener('resize', ready);
    };
  }, []);

  const capture = useCallback(async () => {
    setPhase('capturing');
    try {
      const still = new ImageCaptureProvider(manager);
      await still.initialize();
      // iOS delivers front-camera frames mirrored; un-mirror stream captures
      // there so the finished photo is true orientation (preview stays CSS-mirrored).
      const frame = new StreamCaptureProvider(manager, () => videoRef.current, {
        flipHorizontal: facing === 'user' && frontFramesMirrored(),
      });
      const capabilities = await Promise.all([still.getCapabilities(), frame.getCapabilities()]);
      // Native capture needs a person at the system camera UI, so the kiosk never uses it.
      const override = template.capture.providerOverride === 'native' ? 'auto' : template.capture.providerOverride;
      const selection = selectProvider(capabilities, override);
      if (!selection.method) throw new Error('No capture method is available');

      const take = async (provider: CameraCaptureProvider) => {
        const started = performance.now();
        const image = await provider.capture();
        return { image, latency: performance.now() - started };
      };
      let shot = await take(selection.method === 'imagecapture' ? still : frame);
      if (
        selection.method === 'imagecapture' &&
        (!UPLOADABLE.has(shot.image.mimeType) || stillSmallerThanStream(shot.image, manager.getInfo()))
      ) {
        // The still is in a format the pipeline cannot read (e.g. HEIC), or Safari
        // handed back a still smaller than the live stream: use a stream frame
        // instead. It is recorded as `stream`, never passed off as a still.
        shot = await take(frame);
      }

      const { quality } = template.capture;
      const verdict = evaluateQuality(shot.image.width, shot.image.height, quality);
      if (verdict === 'below-minimum' && quality.belowMinimumPolicy === 'block') {
        throw new Error('The capture is below the minimum resolution for this template');
      }
      store.getState().setCapture(shot.image.blob, toCaptureRecord(shot.image, shot.latency));
    } catch {
      setPhase('error');
    }
  }, [manager, store, template.capture]);

  // Countdown: one tick per second, then the shutter.
  useEffect(() => {
    if (phase !== 'countdown') return;
    if (count <= 0) {
      playShutter();
      void capture();
      return;
    }
    playTick(count === 1);
    const timer = setTimeout(() => setCount((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [phase, count, capture]);

  const begin = () => {
    setCount(template.capture.countdownSeconds);
    setPhase('countdown');
  };

  return (
    <section className="relative h-full w-full overflow-hidden bg-black text-white">
      {/* A box with the picture's own aspect ratio, so the outline sits on the video, not on letterboxing. */}
      <div ref={stageRef} className="absolute inset-0 grid place-items-center">
        <div className="relative" style={box ?? { width: '100%', height: '100%' }}>
          <CameraPreview
            ref={videoRef}
            stream={stream}
            mirrored={facing === 'user'}
            className="absolute inset-0 h-full w-full object-contain"
          />
          {phase !== 'error' && hasFrame && !live && cropGuide && (
            <div
              aria-hidden
              className="pointer-events-none absolute rounded-sm border-[3px] border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]"
              style={cropGuide}
            >
              <PositioningGuide />
            </div>
          )}
        </div>
      </div>
      {/* Live preview: exactly this shot's frame window, edge to edge, over the camera picture. */}
      <canvas
        ref={liveRef}
        aria-hidden
        className={`absolute inset-0 h-full w-full bg-black object-contain ${live ? '' : 'invisible'}`}
      />

      {session.shotCount > 1 && phase !== 'error' && (
        <p className="absolute inset-x-0 top-[max(1.5rem,env(safe-area-inset-top))] text-center text-3xl font-semibold drop-shadow">
          {t('camera.shot', { n: session.shots.length + 1, total: session.shotCount })}
        </p>
      )}

      {phase === 'starting' && (
        <p className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-2xl">{t('camera.starting')}</p>
      )}

      {phase === 'countdown' && (
        <div className="absolute inset-0 grid place-items-center" aria-live="assertive">
          <span key={count} className="animate-[ping_1s_ease-out_1] text-[14rem] leading-none font-semibold drop-shadow-lg">
            {count > 0 ? count : ''}
          </span>
          <span className="absolute text-[14rem] leading-none font-semibold drop-shadow-lg">{count > 0 ? count : ''}</span>
          <p className="absolute bottom-24 text-4xl font-medium drop-shadow">{t('camera.countdown')}</p>
        </div>
      )}

      {phase === 'capturing' && <div className="absolute inset-0 bg-white" />}

      {phase === 'ready' && (
        <div className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-5 bg-gradient-to-t from-black/70 to-transparent px-8 pt-24 pb-[max(2.5rem,env(safe-area-inset-bottom))]">
          <p className="text-2xl drop-shadow">{t('camera.guide')}</p>
          <button
            type="button"
            onClick={begin}
            disabled={!hasFrame}
            className="min-h-24 min-w-72 rounded-full bg-white px-12 text-3xl font-semibold text-black transition-transform active:scale-[0.97] disabled:opacity-40"
          >
            {t('camera.take')}
          </button>
        </div>
      )}

      {phase === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-10 px-10 text-center">
          <p className="max-w-xl text-3xl leading-snug">{t('error.camera')}</p>
          <button
            type="button"
            onClick={() => void start()}
            className="min-h-[4.5rem] min-w-56 rounded-full bg-white px-10 text-2xl font-semibold text-black"
          >
            {t('camera.retry')}
          </button>
          <button type="button" onClick={() => send({ type: 'RESET' })} className="min-h-14 text-xl opacity-80">
            {t('action.startOver')}
          </button>
        </div>
      )}
    </section>
  );
}

const NO_SHOTS: Blob[] = [];

export function ReviewStage({ ctx, image, shots = NO_SHOTS }: { ctx: KioskContext; image: Blob | null; shots?: Blob[] }) {
  const { t, send, template, frame, session, assetUrl } = ctx;
  const [url, setUrl] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(ON_DEVICE);

  // Show the photo as it will look: cut out, on the chosen backdrop, in the frame.
  // Falls back to the raw photo if that cannot be made (e.g. nobody was found).
  useEffect(() => {
    if (!image) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    const show = (blob: Blob) => {
      if (cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
      setPreparing(false);
    };
    if (!ON_DEVICE) {
      show(image);
    } else {
      setPreparing(true);
      (async () => {
        const cuts = [];
        for (const shot of [...shots, image]) cuts.push(await cutout(shot));
        // Each kept shot on its own backdrop, this one on the backdrop just chosen;
        // windows for photos not taken yet show only the backdrop.
        const backdrops = [...session.shotBackgrounds, session.backgroundId].map((id) => resolveBackground(template, id));
        const result = await renderFinalImage(
          {
            template,
            background: backdrops[backdrops.length - 1]!,
            frame,
            foreground: cuts[0]!.foreground,
            subjectBox: cuts[0]!.subjectBox,
            shots: cuts.map((cut, i) => ({ ...cut, background: backdrops[i] })),
            emptyWindows: 'backdrop',
          },
          { assetUrl },
        );
        show(result.blob);
      })().catch(() => show(image));
    }
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [image, shots, template, frame, session.backgroundId, session.shotBackgrounds, assetUrl]);

  return (
    <Screen className="justify-between gap-6">
      <Title>{t('review.title')}</Title>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6">
        {preparing ? (
          <>
            <Spinner />
            <p className="text-2xl opacity-70">{t('review.preparing')}</p>
          </>
        ) : (
          url && <img src={url} alt="" className="h-full max-w-full rounded-2xl object-contain shadow-xl" />
        )}
      </div>
      <div className="flex flex-wrap justify-center gap-5">
        <KioskButton variant="secondary" onClick={() => send({ type: 'RETAKE' })}>
          {t('review.retake')}
        </KioskButton>
        <KioskButton onClick={() => send({ type: 'CONFIRM_PHOTO' })}>{t('review.confirm')}</KioskButton>
      </div>
    </Screen>
  );
}

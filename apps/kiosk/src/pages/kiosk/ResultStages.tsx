import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveBackground, selectableBackgrounds } from '../../features/backgrounds/BackgroundLibrary';
import { renderFinalImage } from '../../features/compositing/Compositor';
import { deliveryLink, deliveryQrSvg } from '../../features/delivery/qr';
import {
  RESULT_DRAIN_INTERVAL_MS,
  RESULT_FAST_DRAIN_MS,
  deliveryCardState,
} from '../../features/delivery/deliveryState';
import { deliveryQueue } from '../../features/delivery/uploadQueue';
import { useDeliveryStatus } from '../../features/delivery/useUploadQueue';
import { PipelineError, runPipeline, type PipelineStep } from '../../features/processing/pipeline';
import type { SessionError } from '../../features/session/sessionMachine';
import { ON_DEVICE, cutout } from '../../features/segmentation/onDevice';
import { ApiError, api } from '../../services/api';
import { playSuccess } from '../../features/sound/sfx';
import { PrintControl } from './PrintControl';
import { ShareButton } from './ShareButton';
import { KioskButton, Screen, Spinner, Title, type KioskContext } from './ui';

export function BackgroundStage({ ctx }: { ctx: KioskContext }) {
  const { template, t, session, send, assetUrl } = ctx;
  const backgrounds = useMemo(() => selectableBackgrounds(template), [template]);

  // Nothing chosen yet (or the choice was disabled since): start on the first one.
  useEffect(() => {
    if (!backgrounds.some((b) => b.id === session.backgroundId) && backgrounds[0]) {
      send({ type: 'SELECT_BACKGROUND', backgroundId: backgrounds[0].id });
    }
  }, [backgrounds, session.backgroundId, send]);

  return (
    <Screen className="justify-between gap-6">
      <Title>
        {session.shotCount > 1 ? t('background.shotTitle', { n: session.shots.length + 1 }) : t('background.title')}
      </Title>
      <div className="grid min-h-0 w-full max-w-4xl flex-1 grid-cols-3 content-center gap-4 overflow-y-auto p-1">
        {backgrounds.map((background) => {
          const selected = background.id === session.backgroundId;
          const label = t(`background.name.${background.id}`) || background.name;
          return (
            <button
              key={background.id}
              type="button"
              aria-pressed={selected}
              onClick={() => send({ type: 'SELECT_BACKGROUND', backgroundId: background.id })}
              className={`relative overflow-hidden rounded-2xl transition-transform active:scale-[0.98] ${
                selected ? 'ring-[6px] ring-[var(--k-primary)]' : 'opacity-80'
              }`}
            >
              <img
                src={assetUrl(background.thumbnail)}
                alt={label}
                className="aspect-[3/4] w-full object-cover"
                loading="lazy"
              />
              <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-3 pt-8 pb-3 text-lg font-medium text-white">
                {label}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap justify-center gap-5">
        {session.shots.length === 0 && (
          <KioskButton variant="secondary" onClick={() => send({ type: 'BACK' })}>
            {t('background.back')}
          </KioskButton>
        )}
        <KioskButton onClick={() => send({ type: 'CONFIRM_BACKGROUND' })} disabled={!session.backgroundId}>
          {t('background.confirm')}
        </KioskButton>
      </div>
    </Screen>
  );
}

interface ProcessingProps {
  ctx: KioskContext;
  capture: Blob | null;
  /** Every confirmed shot, in window order. */
  captures?: Blob[];
  onFinal: (image: Blob) => void;
}

/**
 * A compose that runs longer than this is treated as failed: the pipeline
 * is aborted and the visitor gets the error screen (Try again / Start
 * over) instead of an endless spinner.
 */
export const COMPOSE_WATCHDOG_MS = 45_000;

export function ProcessingStage({ ctx, capture, captures, onFinal }: ProcessingProps) {
  const { template, frame, t, session, send, assetUrl } = ctx;
  const [step, setStep] = useState<PipelineStep>('session');
  const failed = session.error !== null;
  // Read once per run: ids arriving mid-run must not restart the pipeline.
  const sessionIdRef = useRef(session.sessionId);
  sessionIdRef.current = session.sessionId;

  useEffect(() => {
    if (failed) return;
    if (!capture) {
      send({ type: 'FAILED', error: { code: 'processing', retryable: false, retake: true, ref: 'NO_CAPTURE' } });
      return;
    }
    const controller = new AbortController();
    // Watchdog: never spin forever. On expiry the run is aborted (its late
    // result is ignored via the aborted checks below) and the error state
    // takes over. Cleared when the run settles or the screen unmounts —
    // including when the visitor leaves via the persistent nav.
    const watchdog = setTimeout(() => {
      controller.abort();
      send({
        type: 'FAILED',
        error: { code: 'processing', retryable: true, retake: false, ref: 'COMPOSE_TIMEOUT' },
      });
    }, COMPOSE_WATCHDOG_MS);
    runPipeline(
      {
        template,
        background: resolveBackground(template, session.backgroundId),
        frame,
        capture,
        captures,
        backgrounds: session.shotBackgrounds.map((id) => resolveBackground(template, id)),
        sessionId: sessionIdRef.current,
        signal: controller.signal,
        onProgress: setStep,
        onSession: (sessionId) => send({ type: 'SESSION_CREATED', sessionId }),
        onJob: (jobId) => send({ type: 'JOB_STARTED', jobId }),
      },
      {
        api,
        decodeForeground: async (image) => {
          const bitmap = await createImageBitmap(image);
          return { source: bitmap, width: bitmap.width, height: bitmap.height };
        },
        render: (request) => renderFinalImage(request, { assetUrl }),
        segmentLocally: ON_DEVICE ? cutout : undefined,
        // Delivery is queued, never a gate: the photo is persisted here and
        // the result screen (with Print) opens as soon as it is composed.
        enqueueDelivery: async (input) => {
          const record = await deliveryQueue.enqueue(input);
          return { id: record.id };
        },
      },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        // A fallback photo (background removal failed) is a normal result;
        // the ref is for support logs, not the guest.
        if (result.fallbackRef) console.info(`photobooth fallback compose: ${result.fallbackRef}`);
        onFinal(result.final.blob);
        if (result.delivery) {
          send({ type: 'DELIVERED', token: result.delivery.token, expiresAt: result.delivery.expiresAt });
        } else if (result.localDeliveryId) {
          send({ type: 'COMPOSED', localDeliveryId: result.localDeliveryId, sessionId: result.sessionId });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || (error instanceof ApiError && error.code === 'aborted')) return;
        // Duck-typed as well as instanceof: a PipelineError from a second
        // module instance must still surface its ref, not UNEXPECTED.
        const shaped = error as { sessionError?: SessionError } | null;
        const sessionError =
          error instanceof PipelineError
            ? error.sessionError
            : shaped?.sessionError
              ? shaped.sessionError
              : ({ code: 'processing', retryable: true, retake: false, ref: 'UNEXPECTED' } as const);
        if (sessionError.ref === 'UNEXPECTED') console.error('photobooth pipeline failed unexpectedly', error);
        send({ type: 'FAILED', error: sessionError });
      });
    return () => {
      clearTimeout(watchdog);
      controller.abort();
    };
    // The pipeline restarts only when a failure is cleared (RETRY) or its inputs change.
  }, [failed, capture, captures, template, frame, session.backgroundId, session.shotBackgrounds, send, assetUrl, onFinal]);

  if (session.error) {
    const { code, retryable, retake, ref } = session.error;
    return (
      <Screen className="justify-center gap-12">
        <p role="alert" className="max-w-2xl text-3xl leading-snug">
          {t(`error.${code}`) || t('error.generic')}
        </p>
        {ref && <p className="text-base opacity-50">ref: {ref}</p>}
        <div className="flex flex-col items-center gap-4">
          {retryable && <KioskButton onClick={() => send({ type: 'RETRY' })}>{t('action.retry')}</KioskButton>}
          {retake && <KioskButton onClick={() => send({ type: 'RETAKE' })}>{t('action.retake')}</KioskButton>}
          <KioskButton variant={retryable || retake ? 'quiet' : 'primary'} onClick={() => send({ type: 'RESET' })}>
            {t('action.startOver')}
          </KioskButton>
        </div>
      </Screen>
    );
  }

  return (
    <Screen className="justify-center gap-12">
      <Spinner />
      <div className="flex flex-col gap-4">
        <Title>{t('processing.title')}</Title>
        <p className="text-2xl opacity-70" aria-live="polite">
          {t(`processing.${step}`)}
        </p>
      </div>
    </Screen>
  );
}

export function ResultStage({ ctx, finalImage }: { ctx: KioskContext; finalImage: Blob | null }) {
  const { template, t, session, send } = ctx;
  const token = session.delivery?.token ?? '';
  const [autoSaved, setAutoSaved] = useState(false);
  // Offline-aware result: in SELPHY Direct mode the tablet has no internet,
  // so the QR cannot arrive until the booth reconnects. Lead with Print and
  // Share then, and say so plainly instead of implying the link is moments away.
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  // How long this screen has waited for the token. The card stays neutral
  // ("Preparing your download link…") for the first minute of retries; only
  // sustained failure (or the browser going offline) earns the
  // no-connection card. See delivery/deliveryState.
  const [pendingMs, setPendingMs] = useState(0);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  useEffect(() => {
    if (token) return;
    const startedAt = Date.now();
    const tick = setInterval(() => setPendingMs(Date.now() - startedAt), 1000);
    return () => clearInterval(tick);
  }, [token]);
  const savedForRef = useRef<string | null>(null);
  const [qr, setQr] = useState('');
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  // The queued upload behind this result, while its token is still on its way.
  const queued = useDeliveryStatus(session.localDeliveryId);

  useEffect(() => playSuccess(), []);

  // Deliver now, and keep retrying on a fast cadence while this screen is
  // open: the guest is standing here, so this photo's upload ignores the
  // queue's backoff for the first minute. After that the queue's own
  // timer/backoff takes over and Recent photos carries the link.
  useEffect(() => {
    if (token) return;
    const drain = () =>
      void deliveryQueue.drain(api, { ignoreBackoffFor: session.localDeliveryId }).catch(() => undefined);
    drain();
    const interval = setInterval(drain, RESULT_DRAIN_INTERVAL_MS);
    const stop = setTimeout(() => clearInterval(interval), RESULT_FAST_DRAIN_MS);
    return () => {
      clearInterval(interval);
      clearTimeout(stop);
    };
  }, [token, session.localDeliveryId]);

  // The token landed: swap the placeholder for the real QR code.
  useEffect(() => {
    if (!queued?.delivery || session.delivery) return;
    if (queued.serverSessionId && queued.serverSessionId !== session.sessionId) {
      send({ type: 'SESSION_CREATED', sessionId: queued.serverSessionId });
    }
    send({ type: 'DELIVERED', token: queued.delivery.token, expiresAt: queued.delivery.expiresAt });
  }, [queued, session.delivery, session.sessionId, send]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    const { text, surface } = template.branding.colors;
    void deliveryQrSvg(deliveryLink(token), { dark: text, light: surface }).then((svg) => !cancelled && setQr(svg));
    return () => {
      cancelled = true;
    };
  }, [token, template]);

  useEffect(() => {
    if (!finalImage) return;
    const objectUrl = URL.createObjectURL(finalImage);
    setLocalUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [finalImage]);

  // Keep a copy on the tablet: iOS web cannot write silently to Photos, so
  // the composed JPEG downloads once to Files/Downloads as soon as it is
  // ready, and Share → Save Image (one tap, below) covers Photos. Guarded
  // per delivery so reloads and re-renders never download twice.
  useEffect(() => {
    if (!finalImage) return;
    const key = session.localDeliveryId ?? (token || null);
    if (!key || savedForRef.current === key) return;
    savedForRef.current = key;
    try {
      if (sessionStorage.getItem(`pb-autosave:${key}`)) return;
      sessionStorage.setItem(`pb-autosave:${key}`, '1');
    } catch {
      // Storage unavailable: the ref guard still prevents repeats this mount.
    }
    const url = URL.createObjectURL(finalImage);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'photobooth-photo.jpg';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setAutoSaved(true);
  }, [finalImage, session.localDeliveryId, token]);

  // Stable identity so PrintControl's prepare-ahead effect does not refire.
  const remotePhoto = useCallback(async () => (await fetch(api.downloadUrl(token))).blob(), [token]);

  // After a reload the rendered image is restored from IndexedDB; the
  // delivered copy is only a fallback for sessions composed before that.
  const imageUrl = localUrl ?? (token ? api.downloadUrl(token) : null);
  const uploadFailed = !token && queued?.status === 'failed';
  const cardState = deliveryCardState({ uploadFailed, online, pendingMs });
  const offlineMode = !token && cardState === 'offline';

  return (
    // Scrollable as a backstop: on short portrait viewports the photo row
    // shrinks first, and Print + Done stay reachable instead of clipping.
    <Screen className="justify-between gap-4 overflow-y-auto">
      <Title>{token ? t('result.title') : t('result.readyTitle')}</Title>
      <div className="flex min-h-0 w-full flex-1 items-center justify-center gap-6 sm:gap-10">
        {imageUrl && (
          <img src={imageUrl} alt="" className="max-h-full min-h-0 max-w-[55%] rounded-xl object-contain shadow-2xl" />
        )}
        <div className="flex max-w-[38%] min-h-0 flex-col items-center gap-4">
          {token ? (
            <>
              {/* Generated locally by the QR library from the delivery link: trusted markup. */}
              <div
                className="w-full max-w-72 overflow-hidden rounded-2xl bg-[var(--k-surface)] p-3 shadow-lg [&>svg]:h-auto [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: qr }}
              />
              <p className="text-xl leading-snug opacity-75">{t('result.expiry')}</p>
            </>
          ) : (
            <div className="flex w-full max-w-72 flex-col items-center gap-4 rounded-2xl bg-[var(--k-surface)] p-6 text-center shadow-lg">
              {!uploadFailed && !offlineMode && <Spinner />}
              <p className="text-xl leading-snug opacity-85" aria-live="polite">
                {uploadFailed ? t('result.uploadFailed') : offlineMode ? t('result.offlineNote') : t('result.uploadQueued')}
              </p>
            </div>
          )}
        </div>
      </div>
      {/* Print controls sit directly under the photo/QR row, Done last, so
          staff print first and finish second. Renders in both the COMPOSED
          (upload queued) and DELIVERED (QR shown) states. */}
      <div className="flex shrink-0 flex-col items-center gap-4">
        {(finalImage || token) && (
          <PrintControl
            template={template}
            frameId={session.frameId ?? template.defaultFrameId}
            t={t}
            photo={finalImage ?? remotePhoto}
          />
        )}
        <ShareButton blob={finalImage} t={t} />
        {autoSaved && <p className="max-w-xl text-base leading-snug opacity-75">{t('result.savedNote')}</p>}
        <KioskButton onClick={() => send({ type: 'DONE' })}>{t('result.done')}</KioskButton>
      </div>
    </Screen>
  );
}

export function CompleteStage({ ctx, resetAfterMs = 7000 }: { ctx: KioskContext; resetAfterMs?: number }) {
  const { t, session, send } = ctx;

  useEffect(() => {
    // Best effort: the download link works whether or not this call succeeds.
    if (session.sessionId) void api.completeSession(session.sessionId).catch(() => undefined);
    const timer = setTimeout(() => send({ type: 'RESET' }), resetAfterMs);
    return () => clearTimeout(timer);
  }, [session.sessionId, send, resetAfterMs]);

  return (
    <Screen className="justify-center gap-8">
      <Title>{t('complete.title')}</Title>
      <p className="max-w-xl text-2xl leading-snug opacity-75">{t('complete.note')}</p>
      <KioskButton variant="secondary" onClick={() => send({ type: 'RESET' })}>
        {t('action.startOver')}
      </KioskButton>
    </Screen>
  );
}

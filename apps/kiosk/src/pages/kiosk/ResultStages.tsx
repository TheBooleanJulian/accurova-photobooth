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
import { connectivity, mayReachServer, useConnectivity } from '../../features/kiosk/connectivity';
import { fallbackSessionError, runPipeline, type PipelineStep } from '../../features/processing/pipeline';
import { serverSessionId } from '../../features/session/localSession';
import type { SessionError } from '../../features/session/sessionMachine';
import { ON_DEVICE, cutout } from '../../features/segmentation/onDevice';
import { downloadSoftCopy, photoStore, softCopyStem, triggerDownload } from '../../features/storage/photoStore';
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
        // Fully offline: skip every server call and run under a local
        // session id; the queue delivers when the network returns.
        online: mayReachServer(connectivity()),
        // Delivery is queued, never a gate: the photo is persisted here and
        // the result screen (with Print) opens as soon as it is composed.
        // The soft-copy vault write rides along: photo + thumbnail land in
        // IndexedDB under the same id, so the soft copy survives even if
        // the upload never does. Either store succeeding is enough to
        // proceed; both failing surfaces as STORAGE_FAILED downstream.
        enqueueDelivery: async (input) => {
          const id =
            typeof crypto !== 'undefined' && 'randomUUID' in crypto
              ? crypto.randomUUID()
              : `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
          let vaulted = false;
          try {
            await photoStore.savePhoto({
              id,
              templateId: input.templateId,
              frameId: input.frameId,
              photo: input.blob,
            });
            vaulted = true;
          } catch {
            // The queue write below may still land; the result screen warns.
          }
          try {
            const record = await deliveryQueue.enqueue({ ...input, id });
            return { id: record.id };
          } catch (error) {
            if (vaulted) return { id };
            throw error;
          }
        },
      },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        // A fallback photo (background removal failed) is a normal result;
        // the ref is for support logs, not the guest.
        if (result.fallbackRef) console.info(`photobooth fallback compose: ${result.fallbackRef}`);
        if (result.storageRef) console.warn(`photobooth storage warning: ${result.storageRef}`);
        onFinal(result.final.blob);
        // The photo is composed and persisted by now; a hiccup handing the
        // result to the session machine must not turn success into an error.
        try {
          if (result.delivery) {
            send({ type: 'DELIVERED', token: result.delivery.token, expiresAt: result.delivery.expiresAt });
          } else if (result.localDeliveryId) {
            send({ type: 'COMPOSED', localDeliveryId: result.localDeliveryId, sessionId: result.sessionId });
          }
        } catch (error) {
          console.error('photobooth result handoff failed', error);
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || (error instanceof ApiError && error.code === 'aborted')) return;
        // Distinct refs per cause (NETWORK, TIMEOUT, DECODE_FAILED,
        // STORAGE_FAILED…) instead of collapsing everything to UNEXPECTED.
        const sessionError: SessionError = fallbackSessionError(error);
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
  /** The prepared print sheet, vaulted for the soft-copy save. */
  const [sheetBlob, setSheetBlob] = useState<Blob | null>(null);
  /** The vault could not store this photo: warn loudly, save from memory. */
  const [vaultMissing, setVaultMissing] = useState(false);
  const [savedSoftCopy, setSavedSoftCopy] = useState(false);
  // Offline-aware result: with no connection (SELPHY Direct, dead hotspot)
  // the QR cannot arrive until the booth reconnects. Offline is a normal
  // booth state, not a failure: the card stays calm ("your link will be
  // ready shortly") and leads with Print/Save. The no-connection card is
  // only for online-but-failing delivery. See delivery/deliveryState.
  const connection = useConnectivity();
  const online = connection === 'online';
  // How long this screen has waited for the token.
  const [pendingMs, setPendingMs] = useState(0);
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
    const drain = () => {
      // Fully offline: uploads cannot leave the tablet; the global
      // queue drain fires on reconnect instead of burning attempts here.
      if (connectivity() === 'offline') return;
      void deliveryQueue.drain(api, { ignoreBackoffFor: session.localDeliveryId }).catch(() => undefined);
    };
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

  // Keep a soft copy on the tablet, offline-first: the composed photo (and
  // the print sheet once prepared) download to Files/Downloads. The vault
  // records what was saved, so reloads never download twice; when the
  // vault itself failed, the download happens from memory and the warning
  // below stays visible. Share → Save Image (one tap) covers Photos.
  const saveSoftCopy = useCallback(async () => {
    const id = session.localDeliveryId;
    if (id) {
      const stored = await photoStore.getPhoto(id).catch(() => null);
      if (stored) {
        const result = await downloadSoftCopy(photoStore, id);
        if (result.photo) {
          setAutoSaved(true);
          setSavedSoftCopy(true);
          return;
        }
      }
    }
    // Vault miss (or delivered inline): save from what this screen holds.
    if (!finalImage) return;
    const stem = softCopyStem(Date.now());
    triggerDownload(finalImage, `${stem}-photo.jpg`);
    if (sheetBlob) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      triggerDownload(sheetBlob, `${stem}-sheet.jpg`);
    }
    setAutoSaved(true);
    setSavedSoftCopy(true);
  }, [session.localDeliveryId, finalImage, sheetBlob]);

  useEffect(() => {
    if (!finalImage) return;
    const id = session.localDeliveryId;
    // Composed but neither delivered nor queued: persistence failed and
    // this screen holds the only copy. Warn, and save from memory.
    if (!id && !token) setVaultMissing(true);
    const key = id ?? (token || null);
    if (!key || savedForRef.current === key) return;
    savedForRef.current = key;
    void (async () => {
      if (id) {
        const stored = await photoStore.getPhoto(id).catch(() => null);
        if (!stored) {
          setVaultMissing(true);
        } else if (stored.meta.savedPhotoAt) {
          setAutoSaved(true);
          setSavedSoftCopy(true);
          return;
        }
      }
      await saveSoftCopy();
    })();
  }, [finalImage, session.localDeliveryId, token, saveSoftCopy]);

  // The sheet joins the vault (and the downloads) as soon as it is prepared.
  const onSheetReady = useCallback(
    (sheet: Blob) => {
      setSheetBlob(sheet);
      const id = session.localDeliveryId;
      if (!id) return;
      void (async () => {
        try {
          await photoStore.attachSheet(id, sheet);
          const stored = await photoStore.getPhoto(id).catch(() => null);
          if (stored && stored.meta.savedPhotoAt && !stored.meta.savedSheetAt) {
            triggerDownload(sheet, `${softCopyStem(stored.meta.createdAt)}-sheet.jpg`);
            await photoStore.markSaved(id, 'sheet');
          }
        } catch {
          setVaultMissing(true);
        }
      })();
    },
    [session.localDeliveryId],
  );

  // Stable identity so PrintControl's prepare-ahead effect does not refire.
  const remotePhoto = useCallback(async () => (await fetch(api.downloadUrl(token))).blob(), [token]);

  // After a reload the rendered image is restored from IndexedDB; the
  // delivered copy is only a fallback for sessions composed before that.
  const imageUrl = localUrl ?? (token ? api.downloadUrl(token) : null);
  const uploadFailed = !token && queued?.status === 'failed';
  const cardState = deliveryCardState({ uploadFailed, online, pendingMs });
  const offlineMode = !token && cardState === 'offline';

  return (
    // iPad mini portrait (M3): the photo/QR row takes the flexible middle
    // and shrinks first; the action stack below is shrink-0, so Print,
    // Save soft copy and Done are always on screen without scrolling.
    // Done sits alone on the bottom row, centred clear of the fixed
    // Start-over nav at bottom-left.
    <Screen className="justify-between gap-4">
      <Title className="text-3xl sm:text-4xl">{token ? t('result.title') : t('result.readyTitle')}</Title>
      <div className="flex min-h-0 w-full flex-1 items-stretch justify-center gap-6">
        <div className="flex min-w-0 flex-1 items-center justify-center">
          {imageUrl && <img src={imageUrl} alt="" className="max-h-full max-w-full rounded-xl object-contain shadow-2xl" />}
        </div>
        <div className="flex w-[248px] shrink-0 flex-col items-center justify-center gap-3">
          {token ? (
            <>
              {/* Generated locally by the QR library from the delivery link: trusted markup. */}
              <div
                className="w-full overflow-hidden rounded-2xl bg-[var(--k-surface)] p-3 shadow-lg [&>svg]:h-auto [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: qr }}
              />
              <p className="text-lg leading-snug opacity-75">{t('result.expiry')}</p>
            </>
          ) : (
            <div className="flex w-full flex-col items-center gap-4 rounded-2xl bg-[var(--k-surface)] p-6 text-center shadow-lg">
              {!uploadFailed && !offlineMode && <Spinner />}
              <p className="text-lg leading-snug opacity-85" aria-live="polite">
                {uploadFailed
                  ? t('result.uploadFailed')
                  : offlineMode
                    ? t('result.offlineNote')
                    : !online
                      ? t('result.offlineQueued')
                      : t('result.uploadQueued')}
              </p>
            </div>
          )}
        </div>
      </div>
      {/* Print first, finish last. Renders in both the COMPOSED (upload
          queued) and DELIVERED (QR shown) states. */}
      <div className="flex w-full max-w-[560px] shrink-0 flex-col items-center gap-3">
        {(finalImage || token) && (
          <PrintControl
            template={template}
            frameId={session.frameId ?? template.defaultFrameId}
            t={t}
            photo={finalImage ?? remotePhoto}
            onSheetReady={onSheetReady}
          />
        )}
        <div className="flex w-full items-stretch justify-center gap-3">
          {finalImage && (
            <KioskButton variant="secondary" onClick={() => void saveSoftCopy()} className="min-h-14 min-w-0 flex-1 px-6 text-xl">
              {savedSoftCopy ? t('result.savedSoftCopy') : t('result.saveSoftCopy')}
            </KioskButton>
          )}
          <ShareButton blob={finalImage} t={t} />
        </div>
        {vaultMissing && (
          <p role="alert" className="max-w-xl text-center text-lg leading-snug font-semibold text-[var(--k-primary)]">
            {t('result.storageWarning')}
          </p>
        )}
        {autoSaved && <p className="max-w-xl text-base leading-snug opacity-75">{t('result.savedNote')}</p>}
        <KioskButton onClick={() => send({ type: 'DONE' })} className="min-w-72">
          {t('result.done')}
        </KioskButton>
      </div>
    </Screen>
  );
}

export function CompleteStage({ ctx, resetAfterMs = 7000 }: { ctx: KioskContext; resetAfterMs?: number }) {
  const { t, session, send } = ctx;

  useEffect(() => {
    // Best effort: the download link works whether or not this call succeeds.
    // A local (offline) session id is never sent to the API.
    const serverId = serverSessionId(session.sessionId);
    if (serverId) void api.completeSession(serverId).catch(() => undefined);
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

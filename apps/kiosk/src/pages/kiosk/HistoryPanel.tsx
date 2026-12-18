import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { frameOutputSize } from '../../features/compositing/Compositor';
import { deliveryLink, deliveryQrSvg } from '../../features/delivery/qr';
import { deliveryQueue } from '../../features/delivery/uploadQueue';
import { buildCalibrationSheet } from '../../features/print/calibrationSheet';
import { buildSheetPdf } from '../../features/print/pdfSheet';
import { preparePrint, type PreparedPrint } from '../../features/print/printSheet';
import { printCopiesForFrame, printSettings } from '../../features/print/usePrint';
import { loadHistory, removeHistory } from '../../features/history/history';
import { mergeRecentEntries, thumbnailSource, type RecentEntry } from '../../features/history/recentEntries';
import { resolveRecentPhoto } from '../../features/history/recentPhoto';
import {
  downloadSoftCopy,
  photoStore,
  softCopyStem,
  triggerDownload,
  type PhotoMeta,
} from '../../features/storage/photoStore';
import { PrintControl } from './PrintControl';
import { ShareButton } from './ShareButton';
import { api } from '../../services/api';
import { KioskButton, OfflineChip, Title, type KioskContext } from './ui';

/** Closes itself after this long without a tap, so the kiosk never stays on someone's photo. */
const IDLE_CLOSE_MS = 60_000;
/** While open, drain uploads aggressively and refresh so QRs land in view. */
const REFRESH_MS = 5_000;

function PlaceholderArt() {
  return (
    <svg viewBox="0 0 24 24" className="size-14 opacity-40" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <circle cx="12" cy="13.5" r="3.5" />
      <path d="M8 7l1.5-2.5h5L16 7" />
    </svg>
  );
}

/**
 * Every photo this kiosk composed, newest first — including ones whose
 * download link is still uploading. Thumbnails come from the locally held
 * blob first (no network needed), then the server copy, then a clean
 * placeholder. Tap one for its QR, a reprint, or to share it; staff can
 * remove entries that can no longer be resolved.
 */
export function HistoryPanel({
  ctx,
  onClose,
  autoCalibrate = false,
}: {
  ctx: KioskContext;
  onClose: () => void;
  /** Staff deep link (?calibrate=1): open straight onto the calibration sheet. */
  autoCalibrate?: boolean;
}) {
  const { template, t, frames } = ctx;
  const [entries, setEntries] = useState<RecentEntry[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [qr, setQr] = useState('');
  const [touched, setTouched] = useState(0);
  /** Object URLs for photos held locally, by queue id and by token. */
  const [localUrls, setLocalUrls] = useState<Record<string, string>>({});
  const [selectedBlob, setSelectedBlob] = useState<Blob | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  /** Soft-copy vault metadata by photo id (saved flags, sheet presence). */
  const [metas, setMetas] = useState<Record<string, PhotoMeta>>({});
  const [saving, setSaving] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  const thumbAttempts = useRef<Record<string, number>>({});
  const thumbUrlIds = useRef<Set<string>>(new Set());

  // Staff calibration (M4): build the ruler sheet once, print it through
  // the same one-tap path as real sheets, measure, retune PRINT_SCALE.
  const [calibration, setCalibration] = useState<{
    prepared: PreparedPrint;
    pdfUrl: string;
  } | null>(null);
  const [calibrationState, setCalibrationState] = useState<'idle' | 'preparing' | 'failed'>('idle');
  const calibrationAvailable = printSettings(template, template.defaultFrameId) !== null;
  const openCalibration = useCallback(async () => {
    const settings = printSettings(template, template.defaultFrameId);
    if (!settings) return;
    setCalibrationState('preparing');
    try {
      const frame = frames.find((f) => f.config.id === template.defaultFrameId) ?? frames[0]!;
      const built = await buildCalibrationSheet(
        {
          widthMm: settings.paper.widthMm,
          heightMm: settings.paper.heightMm,
          dpi: settings.dpi,
          copies: printCopiesForFrame(template, frame.config.id),
          safeMarginMm: settings.safeMarginMm,
        },
        frameOutputSize(template, frame.config),
      );
      const prepared = await preparePrint(built.blob, settings.paper, 1);
      const pdf = await buildSheetPdf(built.blob, settings.paper, 1, { width: built.width, height: built.height });
      setCalibration({ prepared, pdfUrl: URL.createObjectURL(pdf) });
      setCalibrationState('idle');
    } catch {
      setCalibrationState('failed');
    }
  }, [template, frames]);
  const closeCalibration = useCallback(() => {
    setCalibration((current) => {
      current?.prepared.dispose();
      if (current) URL.revokeObjectURL(current.pdfUrl);
      return null;
    });
    setCalibrationState('idle');
  }, []);
  useEffect(() => {
    if (autoCalibrate) void openCalibration();
    // Once, on mount: the deep link asks for the sheet, not a subscription.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => closeCalibration(), [closeCalibration]);

  useEffect(() => {
    const timer = setTimeout(onClose, IDLE_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [touched, onClose]);

  const reload = useCallback(async () => {
    const [records, vaultMetas] = await Promise.all([
      deliveryQueue.list().catch(() => []),
      photoStore.listMeta(template.id).catch(() => []),
    ]);
    const metaById: Record<string, PhotoMeta> = {};
    for (const meta of vaultMetas) metaById[meta.id] = meta;
    setMetas(metaById);
    const merged = mergeRecentEntries(loadHistory(template.id), records, template.id);
    // Vault-only photos (queue record pruned or never queued) still belong
    // here: the soft copy is on the booth even without a download link.
    const seen = new Set(merged.map((e) => e.key));
    for (const meta of vaultMetas) {
      if (seen.has(meta.id)) continue;
      merged.push({
        key: meta.id,
        token: null,
        localId: meta.id,
        at: meta.createdAt,
        frameId: meta.frameId,
        status: 'failed',
        hasLocal: true,
        expiresAt: null,
      });
    }
    merged.sort((a, b) => b.at - a.at);
    setEntries(merged);
    setLocalUrls((previous) => {
      const map: Record<string, string> = {};
      // Vault thumbnails survive reload cycles: rebuilding the map from
      // queue records alone would drop them (thumbUrlIds then blocks the
      // re-add), leaving vault-only entries with placeholder thumbnails.
      for (const meta of vaultMetas) {
        if (previous[meta.id]) map[meta.id] = previous[meta.id]!;
      }
      for (const record of records) {
        if (record.templateId !== template.id) continue;
        const url = previous[record.id] ?? URL.createObjectURL(record.blob);
        map[record.id] = url;
        if (record.delivery) map[record.delivery.token] = url;
      }
      return map;
    });
    // Thumbnails from the vault's small stored copies: cheap to decode and
    // rebuilt from bytes on every open, so they survive reloads/restarts.
    const freshThumbs = vaultMetas.filter((meta) => !thumbUrlIds.current.has(meta.id));
    if (freshThumbs.length > 0) {
      const thumbUrls: Record<string, string> = {};
      await Promise.all(
        freshThumbs.map(async (meta) => {
          const thumb = await photoStore.getThumb(meta.id).catch(() => null);
          if (thumb) {
            thumbUrls[meta.id] = URL.createObjectURL(thumb);
            thumbUrlIds.current.add(meta.id);
          }
        }),
      );
      if (Object.keys(thumbUrls).length > 0) {
        setLocalUrls((previous) => ({ ...previous, ...thumbUrls }));
      }
    }
  }, [template.id]);

  useEffect(() => {
    void reload();
    // Staff are watching links land: drain without backoff while open.
    const timer = setInterval(() => {
      void deliveryQueue
        .drain(api, { ignoreBackoff: true })
        .catch(() => undefined)
        .then(() => reload());
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  useEffect(
    () => () => {
      Object.values(localUrls).forEach((url) => URL.revokeObjectURL(url));
    },
    // Revoke only on unmount; reload reuses URLs by id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const selected = entries.find((e) => e.key === selectedKey) ?? null;

  useEffect(() => {
    if (!selected) {
      setSelectedBlob(null);
      setQr('');
      return;
    }
    let cancelled = false;
    if (selected.token) {
      const { text, surface } = template.branding.colors;
      void deliveryQrSvg(deliveryLink(selected.token), { dark: text, light: surface }).then((svg) => !cancelled && setQr(svg));
    } else {
      setQr('');
    }
    void (async () => {
      // Vault first: its bytes are rebuilt fresh and survive restarts.
      if (selected.localId) {
        const stored = await photoStore.getPhoto(selected.localId).catch(() => null);
        if (cancelled) return;
        if (stored) return setSelectedBlob(stored.photo);
      }
      const local = selected.localId
        ? await deliveryQueue.get(selected.localId).catch(() => null)
        : selected.token
          ? await deliveryQueue.getByToken(selected.token).catch(() => null)
          : null;
      if (cancelled) return;
      if (local) return setSelectedBlob(local.blob);
      if (selected.token) {
        const remote = await fetch(api.downloadUrl(selected.token)).then((r) => r.blob()).catch(() => null);
        if (!cancelled) setSelectedBlob(remote);
      } else {
        setSelectedBlob(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected, template]);

  /** A thumbnail that failed to decode gets one rebuild from stored bytes. */
  const markBroken = (entry: RecentEntry) => {
    const attempts = (thumbAttempts.current[entry.key] ?? 0) + 1;
    thumbAttempts.current[entry.key] = attempts;
    if (attempts === 1 && entry.localId) {
      const id = entry.localId;
      void (async () => {
        const stored = await photoStore.getPhoto(id).catch(() => null);
        if (stored) {
          thumbUrlIds.current.add(id);
          setLocalUrls((previous) => ({ ...previous, [id]: URL.createObjectURL(stored.photo) }));
          return;
        }
        setBroken((set) => new Set(set).add(entry.key));
      })();
      return;
    }
    setBroken((set) => new Set(set).add(entry.key));
  };

  const removeEntry = async (entry: RecentEntry) => {
    if (entry.token) removeHistory(template.id, entry.token);
    if (entry.localId) {
      await deliveryQueue.remove(entry.localId).catch(() => undefined);
      await photoStore.remove(entry.localId).catch(() => undefined);
      thumbUrlIds.current.delete(entry.localId);
    }
    if (selectedKey === entry.key) setSelectedKey(null);
    await reload();
  };

  /** Downloads the soft copy (photo + print sheet) for one entry. */
  const saveEntry = async (entry: RecentEntry) => {
    if (!entry.localId) return;
    setSaving(true);
    try {
      const result = await downloadSoftCopy(photoStore, entry.localId);
      if (!result.photo) {
        // Vault miss: the queue's blob still saves.
        const record = await deliveryQueue.get(entry.localId).catch(() => null);
        if (record) triggerDownload(record.blob, `${softCopyStem(entry.at)}-photo.jpg`);
      }
    } finally {
      setSaving(false);
      await reload();
    }
  };

  const saveAll = async () => {
    setSaving(true);
    try {
      for (const entry of entries) {
        if (!entry.localId) continue;
        const meta = metas[entry.localId];
        if (meta?.savedPhotoAt && (!meta.hasSheet || meta.savedSheetAt)) continue;
        await downloadSoftCopy(photoStore, entry.localId);
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    } finally {
      setSaving(false);
      await reload();
    }
  };

  /** Immediate re-upload attempt for one photo, from vault bytes if needed. */
  const retryUpload = async (entry: RecentEntry) => {
    if (!entry.localId) return;
    setRetrying(entry.key);
    try {
      const stored = await photoStore.getPhoto(entry.localId).catch(() => null);
      const existing = await deliveryQueue.get(entry.localId).catch(() => null);
      if (!existing && stored) {
        await deliveryQueue.enqueue({
          id: entry.localId,
          templateId: template.id,
          serverSessionId: null,
          blob: stored.photo,
          frameId: entry.frameId,
        });
      }
      await deliveryQueue.retryNow(entry.localId, api, stored?.photo);
    } catch {
      // The record stays queued; the 5s drain here tries again.
    } finally {
      setRetrying(null);
      await reload();
    }
  };

  const photoFor = useCallback(
    (entry: RecentEntry) => async () => {
      if (entry.localId) {
        const stored = await photoStore.getPhoto(entry.localId).catch(() => null);
        if (stored) return stored.photo;
      }
      if (entry.token) {
        return resolveRecentPhoto(entry.token, {
          queue: deliveryQueue,
          fetchRemote: async (token) => (await fetch(api.downloadUrl(token))).blob(),
        });
      }
      const record = await deliveryQueue.get(entry.localId ?? '');
      if (!record) throw new Error('This photo is no longer on the booth');
      return record.blob;
    },
    [],
  );
  // Stable identity so PrintControl's prepare-ahead effect does not refire.
  const selectedPhoto = useMemo(
    () => (selected ? (selectedBlob ?? photoFor(selected)) : null),
    [selected, selectedBlob, photoFor],
  );

  const timeLabel = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const badge = (entry: RecentEntry) =>
    entry.status === 'queued' || entry.status === 'uploading'
      ? t('history.queued')
      : entry.status === 'failed'
        ? t('history.failed')
        : null;

  const savedLabel = (entry: RecentEntry) => {
    if (!entry.localId) return null;
    const meta = metas[entry.localId];
    if (!meta) return null;
    return meta.savedPhotoAt ? t('history.saved') : t('history.notSaved');
  };

  const selectedThumb = selected ? thumbnailSource(selected, localUrls, (token) => api.downloadUrl(token), broken) : null;
  // The selected view shows the full photo once loaded, not the 400px thumb.
  const selectedUrl = useMemo(() => (selectedBlob ? URL.createObjectURL(selectedBlob) : null), [selectedBlob]);
  useEffect(
    () => () => {
      if (selectedUrl) URL.revokeObjectURL(selectedUrl);
    },
    [selectedUrl],
  );
  const selectedImageUrl = selectedUrl ?? (selectedThumb && selectedThumb.kind !== 'placeholder' ? selectedThumb.url : null);

  return (
    // iPad mini portrait (M3): header and bottom bar are shrink-0, the
    // middle (grid or selected photo) flexes and scrolls only as a
    // backstop, so Close and the primary actions never leave the screen.
    <div
      className="fixed inset-0 z-50 flex flex-col gap-4 bg-[var(--k-bg)] px-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]"
      onPointerDown={() => setTouched((n) => n + 1)}
    >
      <OfflineChip t={t} />
      <Title className="text-3xl sm:text-4xl">{t('history.title')}</Title>

      {selected ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4">
          <div className="flex min-h-0 flex-1 items-stretch justify-center gap-6">
            <div className="flex min-w-0 flex-1 items-center justify-center">
              {selectedImageUrl ? (
                <img
                  src={selectedImageUrl}
                  alt=""
                  className="max-h-full max-w-full rounded-xl object-contain shadow-2xl"
                  onError={() => markBroken(selected)}
                />
              ) : (
                <div className="flex min-h-64 w-full max-w-[280px] flex-col items-center justify-center gap-3 rounded-xl bg-[var(--k-surface)] shadow-2xl">
                  <PlaceholderArt />
                  <span className="text-lg opacity-70">{timeLabel(selected.at)}</span>
                </div>
              )}
            </div>
            <div className="flex w-[248px] shrink-0 flex-col items-center justify-center gap-3">
              {selected.token ? (
                <>
                  {/* Generated locally by the QR library from the delivery link: trusted markup. */}
                  <div
                    className="w-full overflow-hidden rounded-2xl bg-[var(--k-surface)] p-3 shadow-lg [&>svg]:h-auto [&>svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: qr }}
                  />
                  <p className="text-lg">{t('history.scan')}</p>
                </>
              ) : (
                <p className="text-center text-lg leading-snug opacity-85">{t('history.noLink')}</p>
              )}
              {savedLabel(selected) && <p className="text-base opacity-75">{savedLabel(selected)}</p>}
            </div>
          </div>
          <div className="mx-auto flex w-full max-w-[560px] shrink-0 flex-col items-center gap-3">
            {selectedPhoto && (
              <PrintControl
                template={template}
                frameId={selected.frameId ?? template.defaultFrameId}
                t={t}
                photo={selectedPhoto}
                onSheetReady={(sheet) => {
                  if (selected.localId) {
                    void photoStore.attachSheet(selected.localId, sheet).then(() => reload());
                  }
                }}
              />
            )}
            <div className="flex w-full items-stretch justify-center gap-3">
              {selected.localId && (
                <KioskButton
                  variant="secondary"
                  disabled={saving}
                  onClick={() => void saveEntry(selected)}
                  className="min-h-14 min-w-0 flex-1 px-6 text-xl"
                >
                  {saving ? t('history.saving') : t('history.save')}
                </KioskButton>
              )}
              {selected.localId && !selected.token && (
                <KioskButton
                  variant="secondary"
                  disabled={retrying === selected.key}
                  onClick={() => void retryUpload(selected)}
                  className="min-h-14 min-w-0 flex-1 px-6 text-xl"
                >
                  {t('history.retryUpload')}
                </KioskButton>
              )}
              <ShareButton blob={selectedBlob} t={t} />
            </div>
            <button
              type="button"
              className="min-h-12 px-4 text-base text-[var(--k-primary)] underline underline-offset-4"
              onClick={() => void removeEntry(selected)}
            >
              {t('history.remove')}
            </button>
          </div>
        </div>
      ) : entries.length === 0 ? (
        <p className="flex flex-1 items-center justify-center text-2xl opacity-70">{t('history.empty')}</p>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-3 content-start gap-4 overflow-y-auto p-1">
          {entries.map((entry) => {
            const thumb = thumbnailSource(entry, localUrls, (token) => api.downloadUrl(token), broken);
            const status = badge(entry);
            return (
              <div key={entry.key} className="relative overflow-hidden rounded-xl bg-[var(--k-surface)] shadow-md">
                <button
                  type="button"
                  onClick={() => setSelectedKey(entry.key)}
                  className="block w-full active:scale-[0.98]"
                >
                  {thumb.kind === 'placeholder' ? (
                    <span className="flex aspect-[1/2] w-full flex-col items-center justify-center gap-2">
                      <PlaceholderArt />
                    </span>
                  ) : (
                    <img
                      src={thumb.url}
                      alt=""
                      loading="lazy"
                      className="aspect-[1/2] w-full object-cover object-top"
                      onError={() => markBroken(entry)}
                    />
                  )}
                  <span className="block py-2 text-base opacity-75">
                    {timeLabel(entry.at)}
                    {status && <span className="block text-sm text-[var(--k-primary)]">{status}</span>}
                    {savedLabel(entry) && <span className="block text-sm">{savedLabel(entry)}</span>}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t('history.remove')}
                  className="absolute top-2 right-2 grid size-11 place-items-center rounded-full bg-black/55 text-xl text-white"
                  onClick={() => void removeEntry(entry)}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex shrink-0 flex-wrap justify-center gap-4">
        {!selected && entries.some((e) => e.localId) && (
          <KioskButton variant="secondary" disabled={saving} onClick={() => void saveAll()}>
            {saving ? t('history.saving') : t('history.saveAll')}
          </KioskButton>
        )}
        {!selected && calibrationAvailable && (
          <KioskButton variant="secondary" disabled={calibrationState === 'preparing'} onClick={() => void openCalibration()}>
            {calibrationState === 'preparing' ? t('calibration.preparing') : t('history.calibration')}
          </KioskButton>
        )}
        {selected && (
          <KioskButton variant="secondary" onClick={() => setSelectedKey(null)}>
            {t('history.back')}
          </KioskButton>
        )}
        <KioskButton onClick={onClose}>{t('history.close')}</KioskButton>
      </div>
      {calibrationState === 'failed' && (
        <p role="alert" className="shrink-0 text-center text-lg text-[var(--k-primary)]">
          {t('calibration.failed')}
        </p>
      )}

      {calibration && (
        <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-5 bg-black/92 px-8 py-8 text-center text-white">
          <p className="text-3xl font-semibold">{t('calibration.title')}</p>
          <img src={calibration.prepared.url} alt="" className="max-h-[52vh] rounded-lg bg-white object-contain shadow-2xl" />
          <p className="max-w-xl text-lg leading-snug opacity-90">{t('calibration.hint')}</p>
          <div className="flex flex-wrap items-center justify-center gap-4">
            <KioskButton onClick={() => calibration.prepared.print()}>{t('calibration.print')}</KioskButton>
            <a
              href={calibration.pdfUrl}
              download="accurova-photobooth-calibration.pdf"
              className="grid min-h-[4.5rem] min-w-56 place-items-center rounded-full bg-white px-10 text-2xl font-semibold text-black"
            >
              {t('calibration.savePdf')}
            </a>
            <KioskButton variant="secondary" onClick={closeCalibration}>
              {t('print.close')}
            </KioskButton>
          </div>
        </div>
      )}
    </div>
  );
}

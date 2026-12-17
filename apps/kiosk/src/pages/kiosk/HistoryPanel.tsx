import { useCallback, useEffect, useMemo, useState } from 'react';
import { deliveryLink, deliveryQrSvg } from '../../features/delivery/qr';
import { deliveryQueue } from '../../features/delivery/uploadQueue';
import { loadHistory, removeHistory } from '../../features/history/history';
import { mergeRecentEntries, thumbnailSource, type RecentEntry } from '../../features/history/recentEntries';
import { resolveRecentPhoto } from '../../features/history/recentPhoto';
import { PrintControl } from './PrintControl';
import { ShareButton } from './ShareButton';
import { api } from '../../services/api';
import { KioskButton, Title, type KioskContext } from './ui';

/** Closes itself after this long without a tap, so the kiosk never stays on someone's photo. */
const IDLE_CLOSE_MS = 60_000;
/** While open, refresh so a photo whose upload just landed gains its QR. */
const REFRESH_MS = 4_000;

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
export function HistoryPanel({ ctx, onClose }: { ctx: KioskContext; onClose: () => void }) {
  const { template, t } = ctx;
  const [entries, setEntries] = useState<RecentEntry[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [qr, setQr] = useState('');
  const [touched, setTouched] = useState(0);
  /** Object URLs for photos held locally, by queue id and by token. */
  const [localUrls, setLocalUrls] = useState<Record<string, string>>({});
  const [selectedBlob, setSelectedBlob] = useState<Blob | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const timer = setTimeout(onClose, IDLE_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [touched, onClose]);

  const reload = useCallback(async () => {
    const records = await deliveryQueue.list().catch(() => []);
    setEntries(mergeRecentEntries(loadHistory(template.id), records, template.id));
    setLocalUrls((previous) => {
      const map: Record<string, string> = {};
      for (const record of records) {
        if (record.templateId !== template.id) continue;
        const url = previous[record.id] ?? URL.createObjectURL(record.blob);
        map[record.id] = url;
        if (record.delivery) map[record.delivery.token] = url;
      }
      return map;
    });
  }, [template.id]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), REFRESH_MS);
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

  const markBroken = (key: string) => setBroken((set) => new Set(set).add(key));

  const removeEntry = async (entry: RecentEntry) => {
    if (entry.token) removeHistory(template.id, entry.token);
    if (entry.localId) await deliveryQueue.remove(entry.localId).catch(() => undefined);
    if (selectedKey === entry.key) setSelectedKey(null);
    await reload();
  };

  const photoFor = useCallback(
    (entry: RecentEntry) => () =>
      entry.token
        ? resolveRecentPhoto(entry.token, {
            queue: deliveryQueue,
            fetchRemote: async (token) => (await fetch(api.downloadUrl(token))).blob(),
          })
        : deliveryQueue.get(entry.localId ?? '').then((record) => {
            if (!record) throw new Error('This photo is no longer on the booth');
            return record.blob;
          }),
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

  const selectedThumb = selected ? thumbnailSource(selected, localUrls, (token) => api.downloadUrl(token), broken) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col gap-6 overflow-y-auto bg-[var(--k-bg)] px-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]"
      onPointerDown={() => setTouched((n) => n + 1)}
    >
      <Title>{t('history.title')}</Title>

      {selected ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-10">
          {selectedThumb?.kind === 'placeholder' ? (
            <div className="flex max-h-full min-h-64 w-[40%] flex-col items-center justify-center gap-3 rounded-xl bg-[var(--k-surface)] shadow-2xl">
              <PlaceholderArt />
              <span className="text-lg opacity-70">{timeLabel(selected.at)}</span>
            </div>
          ) : (
            <img
              src={selectedThumb?.url}
              alt=""
              className="max-h-full min-h-0 max-w-[55%] rounded-xl object-contain shadow-2xl"
              onError={() => markBroken(selected.key)}
            />
          )}
          <div className="flex max-w-[38%] min-h-0 flex-col items-center gap-4">
            {selected.token ? (
              <>
                {/* Generated locally by the QR library from the delivery link: trusted markup. */}
                <div
                  className="w-full max-w-72 overflow-hidden rounded-2xl bg-[var(--k-surface)] p-3 shadow-lg [&>svg]:h-auto [&>svg]:w-full"
                  dangerouslySetInnerHTML={{ __html: qr }}
                />
                <p className="text-xl">{t('history.scan')}</p>
              </>
            ) : (
              <p className="max-w-72 text-center text-xl leading-snug opacity-85">{t('history.noLink')}</p>
            )}
            {selectedPhoto && (
              <PrintControl
                template={template}
                frameId={selected.frameId ?? template.defaultFrameId}
                t={t}
                photo={selectedPhoto}
              />
            )}
            <ShareButton blob={selectedBlob} t={t} />
            <button
              type="button"
              className="min-h-11 text-base text-[var(--k-primary)] underline underline-offset-4"
              onClick={() => void removeEntry(selected)}
            >
              {t('history.remove')}
            </button>
          </div>
        </div>
      ) : entries.length === 0 ? (
        <p className="flex flex-1 items-center justify-center text-2xl opacity-70">{t('history.empty')}</p>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-4 content-start gap-4 overflow-y-auto p-1">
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
                      onError={() => markBroken(entry.key)}
                    />
                  )}
                  <span className="block py-2 text-base opacity-75">
                    {timeLabel(entry.at)}
                    {status && <span className="block text-sm text-[var(--k-primary)]">{status}</span>}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t('history.remove')}
                  className="absolute top-2 right-2 grid size-10 place-items-center rounded-full bg-black/55 text-xl text-white"
                  onClick={() => void removeEntry(entry)}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex shrink-0 justify-center gap-5">
        {selected && (
          <KioskButton variant="secondary" onClick={() => setSelectedKey(null)}>
            {t('history.back')}
          </KioskButton>
        )}
        <KioskButton onClick={onClose}>{t('history.close')}</KioskButton>
      </div>
    </div>
  );
}

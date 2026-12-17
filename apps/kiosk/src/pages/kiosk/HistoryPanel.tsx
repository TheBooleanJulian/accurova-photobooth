import { useEffect, useState } from 'react';
import { deliveryLink, deliveryQrSvg } from '../../features/delivery/qr';
import { deliveryQueue } from '../../features/delivery/uploadQueue';
import { loadHistory, removeHistory, type HistoryEntry } from '../../features/history/history';
import { resolveRecentPhoto } from '../../features/history/recentPhoto';
import { PrintControl } from './PrintControl';
import { api } from '../../services/api';
import { KioskButton, Title, type KioskContext } from './ui';

/** Closes itself after this long without a tap, so the kiosk never stays on someone's photo. */
const IDLE_CLOSE_MS = 60_000;

/**
 * Recent photos taken at this kiosk whose links are still valid; tap one to
 * show its QR code again or reprint it. Photos this kiosk still holds in
 * IndexedDB display and print with no network at all.
 */
export function HistoryPanel({ ctx, onClose }: { ctx: KioskContext; onClose: () => void }) {
  const { template, t } = ctx;
  const [entries, setEntries] = useState<HistoryEntry[]>(() => loadHistory(template.id));
  const [selected, setSelected] = useState<HistoryEntry | null>(null);
  const [qr, setQr] = useState('');
  const [touched, setTouched] = useState(0);
  /** Object URLs for photos held locally, by download token. */
  const [localUrls, setLocalUrls] = useState<Record<string, string>>({});
  const [selectedBlob, setSelectedBlob] = useState<Blob | null>(null);

  useEffect(() => {
    const timer = setTimeout(onClose, IDLE_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [touched, onClose]);

  // Local copies first: thumbnails and the big view work offline.
  useEffect(() => {
    let cancelled = false;
    const urls: string[] = [];
    void (async () => {
      const records = await deliveryQueue.list().catch(() => []);
      if (cancelled) return;
      const map: Record<string, string> = {};
      for (const record of records) {
        if (!record.delivery) continue;
        const url = URL.createObjectURL(record.blob);
        urls.push(url);
        map[record.delivery.token] = url;
      }
      setLocalUrls(map);
    })();
    return () => {
      cancelled = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  useEffect(() => {
    if (!selected) {
      setSelectedBlob(null);
      return;
    }
    let cancelled = false;
    const { text, surface } = template.branding.colors;
    void deliveryQrSvg(deliveryLink(selected.token), { dark: text, light: surface }).then((svg) => !cancelled && setQr(svg));
    void deliveryQueue
      .getByToken(selected.token)
      .then((record) => !cancelled && setSelectedBlob(record?.blob ?? null))
      .catch(() => !cancelled && setSelectedBlob(null));
    return () => {
      cancelled = true;
    };
  }, [selected, template]);

  // The server deletes photos after their link expires (or sooner); drop those
  // that are gone — but never on a mere offline image error.
  const forget = (token: string) => {
    removeHistory(template.id, token);
    setEntries((list) => list.filter((e) => e.token !== token));
  };
  const imageGone = (token: string) => {
    if (!localUrls[token] && navigator.onLine) forget(token);
  };

  const photoFor = (entry: HistoryEntry) => () =>
    resolveRecentPhoto(entry.token, {
      queue: deliveryQueue,
      fetchRemote: async (token) => (await fetch(api.downloadUrl(token))).blob(),
    });

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col gap-6 overflow-y-auto bg-[var(--k-bg)] px-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]"
      onPointerDown={() => setTouched((n) => n + 1)}
    >
      <Title>{t('history.title')}</Title>

      {selected ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-10">
          <img
            src={localUrls[selected.token] ?? api.downloadUrl(selected.token)}
            alt=""
            className="max-h-full min-h-0 max-w-[55%] rounded-xl object-contain shadow-2xl"
            onError={() => {
              imageGone(selected.token);
              if (navigator.onLine && !localUrls[selected.token]) setSelected(null);
            }}
          />
          <div className="flex max-w-[38%] min-h-0 flex-col items-center gap-4">
            {/* Generated locally by the QR library from the delivery link: trusted markup. */}
            <div
              className="w-full max-w-72 overflow-hidden rounded-2xl bg-[var(--k-surface)] p-3 shadow-lg [&>svg]:h-auto [&>svg]:w-full"
              dangerouslySetInnerHTML={{ __html: qr }}
            />
            <p className="text-xl">{t('history.scan')}</p>
            <PrintControl
              template={template}
              frameId={selected.frameId ?? template.defaultFrameId}
              t={t}
              photo={selectedBlob ?? photoFor(selected)}
            />
          </div>
        </div>
      ) : entries.length === 0 ? (
        <p className="flex flex-1 items-center justify-center text-2xl opacity-70">{t('history.empty')}</p>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-4 content-start gap-4 overflow-y-auto p-1">
          {entries.map((entry) => (
            <button
              key={entry.token}
              type="button"
              onClick={() => {
                setQr('');
                setSelected(entry);
              }}
              className="overflow-hidden rounded-xl bg-[var(--k-surface)] shadow-md active:scale-[0.98]"
            >
              <img
                src={localUrls[entry.token] ?? api.downloadUrl(entry.token)}
                alt=""
                loading="lazy"
                className="aspect-[1/2] w-full object-cover object-top"
                onError={() => imageGone(entry.token)}
              />
              <span className="block py-2 text-base opacity-75">
                {new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="flex shrink-0 justify-center gap-5">
        {selected && (
          <KioskButton variant="secondary" onClick={() => setSelected(null)}>
            {t('history.back')}
          </KioskButton>
        )}
        <KioskButton onClick={onClose}>{t('history.close')}</KioskButton>
      </div>
    </div>
  );
}

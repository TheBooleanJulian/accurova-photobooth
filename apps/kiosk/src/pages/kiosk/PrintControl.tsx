import type { TemplateConfig } from '@accurova/template-engine';
import { useEffect, useState } from 'react';
import type { Translate } from '../../features/i18n/strings';
import { printCopiesForFrame, sheetsLabelKey, usePrint } from '../../features/print/usePrint';
import { ShareButton } from './ShareButton';
import { KioskButton } from './ui';

const MAX_SHEETS = 10;

/**
 * Staff print control: how many sheets, then Print. The sheet (JPEG + an
 * exact 100 × 148 mm PDF) is built as soon as the photo is known, so the
 * Print tap opens the PDF synchronously; Share → Print from the PDF prints
 * at true size with no browser header/footer. "Show print sheet" is the
 * always-available fallback: the sheet full-screen with the PDF link, a
 * Share path for the JPEG, and browser print as a last resort.
 * Renders nothing when this frame cannot be printed.
 */
export function PrintControl({
  template,
  frameId,
  t,
  photo,
}: {
  template: TemplateConfig;
  frameId: string | null | undefined;
  t: Translate;
  photo: Blob | (() => Promise<Blob>);
}) {
  const printer = usePrint(template, frameId);
  const [sheets, setSheets] = useState(1);
  const [showSheet, setShowSheet] = useState(false);
  const { prepare } = printer;

  // Build + decode the sheet ahead of the tap (and again when the count changes).
  useEffect(() => {
    void prepare(photo, sheets);
  }, [prepare, photo, sheets]);

  if (!printer.available) return null;
  const perSheet = printCopiesForFrame(template, frameId);
  const step = (delta: number) => setSheets((n) => Math.min(MAX_SHEETS, Math.max(1, n + delta)));
  const stepper = 'grid size-12 place-items-center rounded-full border-2 border-[var(--k-primary)] text-2xl text-[var(--k-primary)] disabled:opacity-30';
  const print = () => {
    // Synchronous first: opening the PDF inside the tap is what iPadOS honours.
    if (printer.printNow()) return;
    // Nothing prepared yet (or the tab was blocked): show the sheet with
    // its PDF link and Share path instead of failing silently.
    void prepare(photo, sheets).then(() => setShowSheet(true));
  };
  // Stacked (stepper row, then Print) so the control fits the narrow
  // Recent-photos column as well as the full-width result screen.
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex items-center gap-3">
        <button type="button" className={stepper} onClick={() => step(-1)} disabled={sheets <= 1} aria-label="−">
          −
        </button>
        <span className="min-w-28 text-center text-lg" aria-live="polite">
          {t(sheetsLabelKey(perSheet), { n: sheets, strips: sheets * perSheet })}
        </span>
        <button type="button" className={stepper} onClick={() => step(1)} disabled={sheets >= MAX_SHEETS} aria-label="+">
          +
        </button>
      </div>
      <KioskButton variant="secondary" disabled={printer.preparing} onClick={print}>
        {printer.preparing ? t('print.preparing') : t('print.button')}
      </KioskButton>
      <p className="max-w-md text-center text-sm leading-snug opacity-70">{t('print.pdfHint')}</p>
      <button
        type="button"
        className="min-h-11 text-base text-[var(--k-primary)] underline underline-offset-4"
        onClick={() => setShowSheet(true)}
      >
        {t('print.openSheet')}
      </button>
      {printer.failed && <p className="text-lg opacity-80">{t('print.failed')}</p>}
      {showSheet && (
        <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-5 bg-black/92 px-8 py-8 text-center text-white">
          {printer.sheetUrl ? (
            <img src={printer.sheetUrl} alt="" className="max-h-[62vh] rounded-lg bg-white object-contain shadow-2xl" />
          ) : (
            <p className="text-xl">{t('print.preparing')}</p>
          )}
          <p className="max-w-xl text-lg leading-snug opacity-90">{t('print.pdfHint')}</p>
          <div className="flex flex-wrap items-start justify-center gap-4">
            {printer.pdfUrl && (
              <a
                href={printer.pdfUrl}
                target="_blank"
                rel="noreferrer"
                className="grid min-h-[4.5rem] min-w-56 place-items-center rounded-full bg-white px-10 text-2xl font-semibold text-black"
              >
                {t('print.openPdf')}
              </a>
            )}
            <ShareButton blob={printer.sheet} t={t} filename="photobooth-print-sheet.jpg" />
            <KioskButton variant="secondary" onClick={() => printer.htmlPrintNow()}>
              {t('print.browserPrint')}
            </KioskButton>
            <KioskButton onClick={() => setShowSheet(false)}>{t('print.close')}</KioskButton>
          </div>
        </div>
      )}
    </div>
  );
}

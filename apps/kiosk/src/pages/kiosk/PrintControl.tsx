import type { TemplateConfig } from '@accurova/template-engine';
import { useEffect, useRef, useState } from 'react';
import type { Translate } from '../../features/i18n/strings';
import { printCopiesForFrame, sheetsLabelKey, usePrint } from '../../features/print/usePrint';
import { ShareButton } from './ShareButton';
import { KioskButton } from './ui';

const MAX_SHEETS = 10;

/**
 * Staff print control: how many sheets, then Print. The sheet (JPEG + an
 * exact 100 × 148 mm PDF) is built as soon as the photo is known. Print is
 * one tap: it calls window.print() synchronously inside the tap, and the
 * print stylesheet renders only the prepared sheet at exact paper size, so
 * the iOS AirPrint sheet opens directly — the guest picks the SELPHY once
 * and taps Print. The exact-size PDF (Share → Print) and Share/AirDrop
 * remain as fallbacks under "Show print sheet".
 * Renders nothing when this frame cannot be printed.
 */
export function PrintControl({
  template,
  frameId,
  t,
  photo,
  onSheetReady,
}: {
  template: TemplateConfig;
  frameId: string | null | undefined;
  t: Translate;
  photo: Blob | (() => Promise<Blob>);
  /** Fires with each freshly prepared sheet JPEG (the soft-copy vault stores it). */
  onSheetReady?: (sheet: Blob) => void;
}) {
  const printer = usePrint(template, frameId);
  const [sheets, setSheets] = useState(1);
  const [showSheet, setShowSheet] = useState(false);
  const { prepare } = printer;

  // Build + decode the sheet ahead of the tap (and again when the count changes).
  useEffect(() => {
    void prepare(photo, sheets);
  }, [prepare, photo, sheets]);

  const reportedSheet = useRef<Blob | null>(null);
  useEffect(() => {
    if (printer.sheet && printer.sheet !== reportedSheet.current) {
      reportedSheet.current = printer.sheet;
      onSheetReady?.(printer.sheet);
    }
  }, [printer.sheet, onSheetReady]);

  if (!printer.available) return null;
  const perSheet = printCopiesForFrame(template, frameId);
  const step = (delta: number) => setSheets((n) => Math.min(MAX_SHEETS, Math.max(1, n + delta)));
  const stepper = 'grid size-12 place-items-center rounded-full border-2 border-[var(--k-primary)] text-2xl text-[var(--k-primary)] disabled:opacity-30';
  const print = () => {
    // One tap, straight to the AirPrint sheet: window.print() inside the
    // tap's own task is what iPadOS honours, and the print stylesheet
    // renders only the prepared sheet at exact paper size.
    if (printer.htmlPrintNow()) return;
    // Nothing prepared yet: prepare again — a tap after a failed
    // preparation is a fresh attempt, not a dead end — then show the sheet
    // overlay, whose Print button fires inside its own tap. If preparation
    // fails again, the failure message below is the honest state.
    void prepare(photo, sheets).then((ok) => {
      if (ok) setShowSheet(true);
    });
  };
  const openSheet = () => {
    if (printer.sheetUrl && !printer.failed) {
      setShowSheet(true);
      return;
    }
    void prepare(photo, sheets).then((ok) => {
      if (ok) setShowSheet(true);
    });
  };
  // iPad mini portrait layout (M3): one primary zone (sheet count + the
  // big Print button) and one clearly separated secondary zone (full-size
  // PDF, print sheet view). Every target is ≥48px; nothing here needs a
  // scroll to reach.
  const secondary =
    'grid min-h-12 place-items-center rounded-full border-2 border-[var(--k-primary)] px-6 text-base font-semibold text-[var(--k-primary)] transition-transform active:scale-[0.97]';
  return (
    <div className="flex w-full flex-col items-center gap-3">
      <div className="flex items-center gap-4">
        <button type="button" className={stepper} onClick={() => step(-1)} disabled={sheets <= 1} aria-label="−">
          −
        </button>
        <span className="min-w-32 text-center text-lg font-medium" aria-live="polite">
          {t(sheetsLabelKey(perSheet), { n: sheets, strips: sheets * perSheet })}
        </span>
        <button type="button" className={stepper} onClick={() => step(1)} disabled={sheets >= MAX_SHEETS} aria-label="+">
          +
        </button>
      </div>
      <KioskButton disabled={printer.preparing} onClick={print} className="w-full max-w-[420px]">
        {printer.preparing ? t('print.preparing') : t('print.button')}
      </KioskButton>
      <p className="max-w-md text-center text-sm leading-snug opacity-70">{t('print.hint')}</p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        {printer.pdfUrl && (
          /* Full-size, header-free route: the exact 100×148mm PDF saved to
             Files, printed via Share → Print. The one-tap AirPrint above
             stays the guest path; Safari's print adds header/footer bands
             and a scale calibration this route avoids entirely. */
          <a href={printer.pdfUrl} download="accurova-photobooth-print.pdf" className={secondary}>
            {t('print.fullSizePdf')}
          </a>
        )}
        <button type="button" className={secondary} onClick={openSheet}>
          {t('print.openSheet')}
        </button>
      </div>
      {printer.pdfUrl && <p className="max-w-md text-center text-sm leading-snug opacity-70">{t('print.fullSizeHint')}</p>}
      {printer.failed && <p className="text-lg opacity-80">{t('print.failed')}</p>}
      {showSheet && (
        <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-5 bg-black/92 px-8 py-8 text-center text-white">
          {printer.sheetUrl ? (
            <img src={printer.sheetUrl} alt="" className="max-h-[62vh] rounded-lg bg-white object-contain shadow-2xl" />
          ) : (
            <p className="text-xl">{t('print.preparing')}</p>
          )}
          <p className="max-w-xl text-lg leading-snug opacity-90">{t('print.hint')}</p>
          <div className="flex flex-wrap items-start justify-center gap-4">
            <KioskButton onClick={() => printer.htmlPrintNow()}>{t('print.button')}</KioskButton>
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
            <KioskButton variant="secondary" onClick={() => setShowSheet(false)}>
              {t('print.close')}
            </KioskButton>
          </div>
          <p className="max-w-xl text-base leading-snug opacity-75">{t('print.pdfHint')}</p>
        </div>
      )}
    </div>
  );
}

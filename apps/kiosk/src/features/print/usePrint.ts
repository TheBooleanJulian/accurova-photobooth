import type { TemplateConfig } from '@accurova/template-engine';
import { useCallback, useEffect, useRef, useState } from 'react';
import { buildSheetPdf } from './pdfSheet';
import { buildPrintSheet, preparePrint, type PreparedPrint } from './printSheet';

/** Print settings for a frame, or null when that frame is not printable. */
export function printSettings(template: TemplateConfig, frameId: string | null | undefined) {
  const print = template.print;
  if (!print?.enabled) return null;
  if (print.frames && !(frameId && print.frames.includes(frameId))) return null;
  return print;
}

/** Copies of this frame on one sheet: the frame's own count, else the template's. */
export function printCopiesForFrame(template: TemplateConfig, frameId: string | null | undefined): number {
  const frame = template.frames?.find((f) => f.id === frameId);
  return frame?.printCopies ?? template.print?.copies ?? 1;
}

/** Stepper label key: the "(2 strips)" suffix only makes sense for multi-copy frames. */
export function sheetsLabelKey(perSheet: number): 'print.sheets' | 'print.sheetsPlain' {
  return perSheet > 1 ? 'print.sheets' : 'print.sheetsPlain';
}

/**
 * Prepares the print sheet ahead of the tap, then opens it synchronously.
 *
 * Two iPadOS Safari traps shaped this: window.print() only fires inside the
 * tap's own task (an await in between loses the gesture), and its HTML print
 * view ignores @page size, scales the sheet, stamps browser header/footer
 * text onto the paper and can add a blank page. So `prepare` runs when the
 * photo (or sheet count) changes — building the sheet JPEG and an exact-size
 * PDF of it — and the tap synchronously opens the PDF, where Share → Print
 * prints it at true 100 × 148 mm with no browser chrome. The HTML print
 * path remains as a last resort (`htmlPrintNow`).
 */
export function usePrint(template: TemplateConfig, frameId: string | null | undefined) {
  const settings = printSettings(template, frameId);
  const copies = printCopiesForFrame(template, frameId);
  const [preparing, setPreparing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sheet, setSheet] = useState<Blob | null>(null);
  const [sheetUrl, setSheetUrl] = useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const pdfUrlRef = useRef<string | null>(null);
  const preparedRef = useRef<PreparedPrint | null>(null);
  const preparedForRef = useRef<{ photo: Blob | (() => Promise<Blob>); sheets: number } | null>(null);

  const prepare = useCallback(
    async (photo: Blob | (() => Promise<Blob>), sheets = 1) => {
      if (!settings) return;
      if (preparedForRef.current?.photo === photo && preparedForRef.current.sheets === sheets && preparedRef.current) return;
      preparedForRef.current = { photo, sheets };
      setPreparing(true);
      setFailed(false);
      try {
        const image = typeof photo === 'function' ? await photo() : photo;
        const built = await buildPrintSheet(image, {
          widthMm: settings.paper.widthMm,
          heightMm: settings.paper.heightMm,
          dpi: settings.dpi,
          copies,
          safeMarginMm: settings.safeMarginMm,
        });
        const prepared = await preparePrint(built, settings.paper, sheets);
        const pdf = await buildSheetPdf(built, settings.paper, sheets);
        preparedRef.current?.dispose();
        preparedRef.current = prepared;
        if (pdfUrlRef.current) {
          const stale = pdfUrlRef.current;
          setTimeout(() => URL.revokeObjectURL(stale), 60_000);
        }
        pdfUrlRef.current = URL.createObjectURL(pdf);
        setSheet(built);
        setSheetUrl(prepared.url);
        setPdfUrl(pdfUrlRef.current);
      } catch {
        preparedForRef.current = null;
        setFailed(true);
      } finally {
        setPreparing(false);
      }
    },
    [settings, copies],
  );

  /**
   * Synchronous by design: call straight from the tap handler. Opens the
   * exact-size PDF in a new tab (Share → Print from there). False when
   * nothing is prepared yet or the browser blocked the tab.
   */
  const printNow = useCallback((): boolean => {
    const url = pdfUrlRef.current;
    if (!url) return false;
    return window.open(url, '_blank') !== null;
  }, []);

  /** Last resort: the HTML print view (iOS may scale it and add browser text). */
  const htmlPrintNow = useCallback((): boolean => {
    const prepared = preparedRef.current;
    if (!prepared) return false;
    prepared.print();
    return true;
  }, []);

  useEffect(
    () => () => {
      preparedRef.current?.dispose();
      preparedRef.current = null;
      if (pdfUrlRef.current) {
        const url = pdfUrlRef.current;
        // An opened PDF tab may still be loading; give it a minute.
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        pdfUrlRef.current = null;
      }
    },
    [],
  );

  return { available: settings !== null, preparing, failed, prepare, printNow, htmlPrintNow, sheet, sheetUrl, pdfUrl };
}

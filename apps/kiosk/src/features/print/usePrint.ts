import type { TemplateConfig } from '@accurova/template-engine';
import { useCallback, useEffect, useRef, useState } from 'react';
import { buildSheetPdf } from './pdfSheet';
import { buildPrintSheetWithSize, preparePrint, type PreparedPrint } from './printSheet';

/** Attempts to build the print sheet before giving up (field fix, v0.1.15). */
export const PRINT_PREPARE_ATTEMPTS = 3;

/** Delay before prepare attempt `attempt` (2-based): 300 ms, then 900 ms. */
export const prepareBackoffMs = (attempt: number): number => 300 * 3 ** Math.max(0, attempt - 2);

/**
 * Runs `attempt` until it succeeds or the attempts run out. Sheet building
 * fails transiently on a memory-tight tablet (a decode or encode that
 * throws under pressure often succeeds a moment later), so one failure must
 * never be the end of printing. `isCurrent` lets a superseded run (photo or
 * sheet count changed) stop retrying. Returns true when an attempt landed.
 */
export async function runPrepareAttempts(
  attempt: (attemptNumber: number) => Promise<void>,
  options: {
    attempts?: number;
    sleep?: (ms: number) => Promise<void>;
    isCurrent?: () => boolean;
  } = {},
): Promise<boolean> {
  const attempts = options.attempts ?? PRINT_PREPARE_ATTEMPTS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const isCurrent = options.isCurrent ?? (() => true);
  for (let n = 1; n <= attempts; n++) {
    if (!isCurrent()) return false;
    try {
      await attempt(n);
      return true;
    } catch {
      if (n >= attempts || !isCurrent()) return false;
      await sleep(prepareBackoffMs(n + 1));
    }
  }
  return false;
}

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
 * Prepares the print sheet ahead of the tap, then prints in one tap.
 *
 * Two iPadOS Safari traps shaped this: window.print() only fires inside the
 * tap's own task (an await in between loses the gesture), so `prepare`
 * runs when the photo (or sheet count) changes — building the sheet JPEG
 * and an exact-size PDF of it — and the tap calls window.print()
 * synchronously. The print stylesheet (see printSheet) renders only the
 * sheet, full-bleed at exact paper size with all kiosk chrome hidden, so
 * the AirPrint sheet opens directly: pick the SELPHY, tap Print. The
 * exact-size PDF remains as a fallback (`printNow`) for cases where the
 * HTML print path misbehaves on a given iOS version.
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
  // Bumped on every prepare call so a superseded run stops retrying and
  // never overwrites the state of the run that replaced it.
  const runRef = useRef(0);

  /**
   * Builds the sheet + PDF, retrying transient failures. Resolves true when
   * a sheet is ready to print; the failed state (and its message) is set
   * only after every attempt has failed.
   */
  const prepare = useCallback(
    async (photo: Blob | (() => Promise<Blob>), sheets = 1): Promise<boolean> => {
      if (!settings) return false;
      if (preparedForRef.current?.photo === photo && preparedForRef.current.sheets === sheets && preparedRef.current) return true;
      const run = ++runRef.current;
      const isCurrent = () => runRef.current === run;
      setPreparing(true);
      setFailed(false);
      const ok = await runPrepareAttempts(
        async () => {
          const image = typeof photo === 'function' ? await photo() : photo;
          const built = await buildPrintSheetWithSize(image, {
            widthMm: settings.paper.widthMm,
            heightMm: settings.paper.heightMm,
            dpi: settings.dpi,
            copies,
            safeMarginMm: settings.safeMarginMm,
          });
          const prepared = await preparePrint(built.blob, settings.paper, sheets);
          // Dimensions come from the layout: no second decode of the sheet.
          const pdf = await buildSheetPdf(built.blob, settings.paper, sheets, {
            width: built.width,
            height: built.height,
          });
          if (!isCurrent()) {
            prepared.dispose();
            return;
          }
          preparedRef.current?.dispose();
          preparedRef.current = prepared;
          preparedForRef.current = { photo, sheets };
          if (pdfUrlRef.current) {
            const stale = pdfUrlRef.current;
            setTimeout(() => URL.revokeObjectURL(stale), 60_000);
          }
          pdfUrlRef.current = URL.createObjectURL(pdf);
          setSheet(built.blob);
          setSheetUrl(prepared.url);
          setPdfUrl(pdfUrlRef.current);
        },
        { isCurrent },
      );
      if (isCurrent()) {
        if (!ok) {
          preparedForRef.current = null;
          setFailed(true);
        }
        setPreparing(false);
      }
      return ok && isCurrent();
    },
    [settings, copies],
  );

  /**
   * Fallback route: opens the exact-size PDF in a new tab (Share → Print
   * from there). Synchronous by design. False when nothing is prepared yet
   * or the browser blocked the tab.
   */
  const printNow = useCallback((): boolean => {
    const url = pdfUrlRef.current;
    if (!url) return false;
    return window.open(url, '_blank') !== null;
  }, []);

  /**
   * Primary route: one tap straight to the AirPrint sheet. Synchronous —
   * call straight from the tap handler; the print stylesheet renders only
   * the prepared sheet at exact paper size.
   */
  const htmlPrintNow = useCallback((): boolean => {
    const prepared = preparedRef.current;
    if (!prepared) return false;
    prepared.print();
    return true;
  }, []);

  useEffect(
    () => () => {
      runRef.current += 1; // stop any in-flight prepare retries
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

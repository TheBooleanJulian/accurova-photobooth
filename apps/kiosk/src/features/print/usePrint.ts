import type { TemplateConfig } from '@accurova/template-engine';
import { useCallback, useState } from 'react';
import { buildPrintSheet, printImage } from './printSheet';

/** Print settings for a frame, or null when that frame is not printable. */
export function printSettings(template: TemplateConfig, frameId: string | null | undefined) {
  const print = template.print;
  if (!print?.enabled) return null;
  if (print.frames && !(frameId && print.frames.includes(frameId))) return null;
  return print;
}

/** Lays out and prints a photo; `busy` while the sheet is being prepared. */
export function usePrint(template: TemplateConfig, frameId: string | null | undefined) {
  const settings = printSettings(template, frameId);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const print = useCallback(
    async (photo: Blob | (() => Promise<Blob>), sheets = 1) => {
      if (!settings) return;
      setBusy(true);
      setFailed(false);
      try {
        const image = typeof photo === 'function' ? await photo() : photo;
        const sheet = await buildPrintSheet(image, {
          widthMm: settings.paper.widthMm,
          heightMm: settings.paper.heightMm,
          dpi: settings.dpi,
          copies: settings.copies,
          safeMarginMm: settings.safeMarginMm,
        });
        setBusy(false);
        await printImage(sheet, settings.paper, sheets);
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    },
    [settings],
  );
  return { available: settings !== null, busy, failed, print };
}

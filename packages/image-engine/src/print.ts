import { fitContain, type Rect, type Size } from './layout';

/**
 * Print sheet layout: several copies of the final image side by side on one
 * sheet, to be cut apart by hand. For the SELPHY postcard (100 × 148 mm) and a
 * 1:3 photo strip that is two strips per sheet, cut along the centre line.
 */
export interface PrintSheetSpec {
  widthMm: number;
  heightMm: number;
  dpi: number;
  /** Copies side by side across the sheet. */
  copies: number;
  /**
   * Kept clear on every side of each copy. Borderless photo printers trim a
   * few millimetres off the paper edges; this keeps the artwork inside.
   */
  safeMarginMm: number;
}

export interface PrintSheetLayout {
  sheet: Size;
  /** Where each copy is drawn, in sheet pixels. */
  slots: Rect[];
  /** x positions (sheet pixels) of the cut lines between copies. */
  cutLines: number[];
}

const mmToPx = (mm: number, dpi: number) => Math.round((mm / 25.4) * dpi);

export function printSheetLayout(image: Size, spec: PrintSheetSpec): PrintSheetLayout {
  if (!(spec.copies >= 1)) throw new Error('A print sheet needs at least one copy');
  const sheet = { width: mmToPx(spec.widthMm, spec.dpi), height: mmToPx(spec.heightMm, spec.dpi) };
  const margin = mmToPx(spec.safeMarginMm, spec.dpi);
  const column = sheet.width / spec.copies;
  const slots: Rect[] = [];
  const cutLines: number[] = [];
  for (let i = 0; i < spec.copies; i++) {
    const box = {
      x: i * column + margin,
      y: margin,
      width: column - margin * 2,
      height: sheet.height - margin * 2,
    };
    slots.push(fitContain(image, box));
    if (i > 0) cutLines.push(Math.round(i * column));
  }
  return { sheet, slots, cutLines };
}

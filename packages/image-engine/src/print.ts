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
   * Kept clear around the block of copies on every side. Borderless photo
   * printers trim a few millimetres off the paper edges; this keeps the
   * artwork inside. Copies sit edge to edge with no spacer between them.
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
  // The copies tile as one block with no spacer between them, so a single
  // straight cut along the shared edge separates them. The safe margin
  // applies around the block only: top and bottom keep at least
  // safeMarginMm of clear paper (more when the block is width-limited).
  const usable = {
    x: margin,
    y: margin,
    width: sheet.width - margin * 2,
    height: sheet.height - margin * 2,
  };
  const block = fitContain({ width: image.width * spec.copies, height: image.height }, usable);
  const slotWidth = block.width / spec.copies;
  const slots: Rect[] = [];
  const cutLines: number[] = [];
  for (let i = 0; i < spec.copies; i++) {
    const x = Math.round(block.x + i * slotWidth);
    const width = Math.round(block.x + (i + 1) * slotWidth) - x;
    slots.push({ x, y: block.y, width, height: block.height });
    if (i > 0) cutLines.push(x);
  }
  return { sheet, slots, cutLines };
}

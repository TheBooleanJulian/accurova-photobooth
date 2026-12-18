import { printSheetLayout, type PrintSheetSpec } from '@accurova/image-engine';

/**
 * Printing on the Canon SELPHY (AirPrint over Wi-Fi). A web page cannot print
 * silently: window.print() opens the iOS print sheet, where someone picks the
 * printer once and taps Print. The page we hand it is a single image already
 * laid out at the paper's exact size, so nothing is scaled or cropped twice.
 */

/** Renders `copies` of the photo side by side at the paper size, with thin cut guides. */
export async function buildPrintSheet(photo: Blob, spec: PrintSheetSpec): Promise<Blob> {
  return (await buildPrintSheetWithSize(photo, spec)).blob;
}

/**
 * As buildPrintSheet, but also returns the sheet's pixel size from the
 * layout, so callers (the PDF builder) never need to decode the sheet a
 * second time just to learn its dimensions — on a memory-tight tablet that
 * extra decode is one of the things that makes preparation fail.
 */
export async function buildPrintSheetWithSize(
  photo: Blob,
  spec: PrintSheetSpec,
): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(photo);
  const layout = printSheetLayout({ width: bitmap.width, height: bitmap.height }, spec);
  const canvas = document.createElement('canvas');
  canvas.width = layout.sheet.width;
  canvas.height = layout.sheet.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  for (const slot of layout.slots) ctx.drawImage(bitmap, slot.x, slot.y, slot.width, slot.height);
  bitmap.close();

  // Cut guides: short ticks at the top and bottom edges only, reaching the
  // strips' edge so the cut line is unambiguous, without inking the strips.
  ctx.strokeStyle = '#9a9a9a';
  ctx.lineWidth = Math.max(1, Math.round(spec.dpi / 150));
  const tick = layout.slots[0]?.y ?? Math.round((spec.safeMarginMm / 25.4) * spec.dpi);
  for (const x of layout.cutLines) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, tick);
    ctx.moveTo(x, canvas.height - tick);
    ctx.lineTo(x, canvas.height);
    ctx.stroke();
  }

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The print sheet could not be encoded'))), 'image/jpeg', 0.95),
  );
  canvas.width = 0;
  canvas.height = 0;
  return { blob, width: layout.sheet.width, height: layout.sheet.height };
}

const STYLE_ID = 'photobooth-print-style';
const ROOT_ID = 'photobooth-print-root';
export const PRINT_PAGE_CLASS = 'photobooth-print-page';

/**
 * The print stylesheet (v3, width-driven). Field history on real iOS:
 * v1 sized content at ~148mm fixed height — iOS lays out against the
 * printer's printable area (smaller than the full Postcard), so the
 * sponsor row spilled to page 2. v2 used a 100vh wrapper — vh units in
 * iOS Safari print layout resolve against the screen viewport, not the
 * print page box, so the wrapper fragmented into 3 pages (top sliver,
 * body, blank). v3 removes every viewport unit and fixed height: the
 * sheet image's intrinsic aspect is exactly the paper's 100:148, so
 * sizing it by width alone (height: auto) makes its height
 * printableWidth × 1.48, which fits the printable height for any uniform
 * margin (margins raise the printable aspect above 1.48). A 0.5% width
 * guard absorbs sub-pixel rounding and slightly asymmetric margins; the
 * sheet's built-in 4mm safe margins absorb the shrink and strip
 * centre-cut adjacency is scale-invariant. The print root is absolutely
 * positioned at the page origin so no app-root height can add pages, and
 * every other body child is display:none. v4 keeps the width-driven,
 * fragmentation-safe shape and adds the Safari/CP1500 scale calibration
 * below: the width percentage grows past 100% of the printable width
 * (centred with a negative margin), still with no viewport units and no
 * fixed heights anywhere.
 */
/**
 * Safari/CP1500 Postcard print calibration (field-measured 18 Dec 2026).
 * iOS Safari maps CSS width:100% to the printer printable width, not the
 * 100mm paper, and reserves ~8mm header / footer bands (URL, date,
 * "Page 1 of 1") that CSS cannot suppress. The v3 99.5% width therefore
 * printed the sheet well under paper size — strips ~38mm instead of the
 * intended 46mm, implying a printable width of ~84mm (8mm side margins).
 *
 * The calibration scales the sheet up to fill the clear zone between the
 * bands: target height = printable height (148 − 8 − 8 = 132mm) less the
 * 0.5% rounding guard, width following the sheet's 100:148 aspect
 * (≈88.7mm), centred horizontally (negative left margin) and vertically
 * (padding-top) in the clear zone. Side overflow beyond the printable
 * width is ~2.4mm per side — inside the sheet's 4mm safe margins — so
 * even if iOS hard-clips web content at the printable rect (Blink does;
 * iOS behaviour varies), only white safe margin is lost and strip content
 * is never cropped. Headers/footers land on those same waste bands that
 * are cut away; strip centre-cut adjacency is scale-invariant.
 *
 * Retune: print one sheet, measure the printed sheet width; adjust
 * sideMarginMm/headerBandMm until the width is ≈88–89mm with the sponsor
 * row unclipped. True 100×148mm with no headers needs the PDF route
 * (Files → Share → Print), offered beside the Print button.
 */
export const PRINT_CALIBRATION = { sideMarginMm: 8, headerBandMm: 8, footerBandMm: 8 } as const;
/** Nominal scale over the v3 99.5% width for CP1500 Postcard via Safari. */
export const PRINT_SCALE = 1.06;

export interface PrintCalibration {
  widthPct: number;
  marginLeftPct: number;
  paddingTopPct: number;
  scale: number;
  sheetWidthMm: number;
  sheetHeightMm: number;
}

/**
 * Calibrated print geometry for a paper size, or null when the paper is
 * not the CP1500 Postcard the calibration was measured on (other papers
 * keep the plain 99.5% width-driven sizing).
 */
export function printCalibration(paper: { widthMm: number; heightMm: number }): PrintCalibration | null {
  if (paper.widthMm !== 100 || paper.heightMm !== 148) return null;
  const printableW = paper.widthMm - 2 * PRINT_CALIBRATION.sideMarginMm;
  const printableH = paper.heightMm - PRINT_CALIBRATION.headerBandMm - PRINT_CALIBRATION.footerBandMm;
  const sheetHeightMm = printableH * 0.995;
  const sheetWidthMm = sheetHeightMm * (paper.widthMm / paper.heightMm);
  const widthPct = (sheetWidthMm / printableW) * 100;
  return {
    widthPct,
    marginLeftPct: (100 - widthPct) / 2,
    paddingTopPct: (((printableH - sheetHeightMm) / 2) / printableW) * 100,
    scale: widthPct / 99.5,
    sheetWidthMm,
    sheetHeightMm,
  };
}

const pct = (n: number) => `${Math.round(n * 100) / 100}%`;

export function buildPrintStyleText(paper: { widthMm: number; heightMm: number }): string {
  const calibration = printCalibration(paper);
  const imgRule = calibration
    ? `width: ${pct(calibration.widthPct)}; height: auto; margin: 0 0 0 ${pct(calibration.marginLeftPct)};`
    : 'width: 99.5%; height: auto; margin: 0 auto;';
  const pagePadding = calibration ? ` padding-top: ${pct(calibration.paddingTopPct)};` : '';
  return `
    #${ROOT_ID} { display: none; }
    @media print {
      @page { size: ${paper.widthMm}mm ${paper.heightMm}mm; margin: 0; }
      html, body { margin: 0 !important; padding: 0 !important; height: auto !important; background: #fff !important; }
      body > *:not(#${ROOT_ID}) { display: none !important; }
      #${ROOT_ID} { display: block !important; position: absolute; top: 0; left: 0; width: 100%; margin: 0; padding: 0; font-size: 0; line-height: 0; }
      #${ROOT_ID} .${PRINT_PAGE_CLASS} { margin: 0; padding: 0;${pagePadding} break-inside: avoid; page-break-inside: avoid; }
      #${ROOT_ID} .${PRINT_PAGE_CLASS}:not(:last-child) { break-after: page; page-break-after: always; }
      #${ROOT_ID} img { display: block; ${imgRule} padding: 0; border: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }`;
}

function ensurePrintStyle(paper: { widthMm: number; heightMm: number }): void {
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = buildPrintStyleText(paper);
}

/** A print sheet mounted and decoded, ready to print from inside a tap handler. */
export interface PreparedPrint {
  /** Object URL of the sheet image (for the on-screen fallback view). */
  url: string;
  /** Synchronous: opens the system print dialog. Must be called from a tap. */
  print(): void;
  dispose(): void;
}

/**
 * Mounts `sheets` copies of `sheet` as the print document and waits for them
 * to decode. Do this BEFORE the tap: iPadOS Safari drops window.print()
 * calls that arrive after an await, outside the tap's gesture context.
 */
export async function preparePrint(
  sheet: Blob,
  paper: { widthMm: number; heightMm: number },
  sheets = 1,
): Promise<PreparedPrint> {
  ensurePrintStyle(paper);
  document.getElementById(ROOT_ID)?.remove();
  const root = document.createElement('div');
  root.id = ROOT_ID;
  const url = URL.createObjectURL(sheet);
  const pages = Array.from({ length: Math.max(1, Math.min(20, Math.round(sheets))) }, () => {
    const page = document.createElement('div');
    page.className = PRINT_PAGE_CLASS;
    const img = document.createElement('img');
    img.src = url;
    page.appendChild(img);
    root.appendChild(page);
    return img;
  });
  document.body.appendChild(root);
  await Promise.all(pages.map((img) => img.decode().catch(() => undefined)));
  let disposed = false;
  return {
    url,
    print() {
      if (!disposed) window.print();
    },
    dispose() {
      disposed = true;
      root.remove();
      URL.revokeObjectURL(url);
    },
  };
}

/** Opens the system print dialog with `sheets` copies of `sheet`, one per page of the given paper size. */
export async function printImage(sheet: Blob, paper: { widthMm: number; heightMm: number }, sheets = 1): Promise<void> {
  const prepared = await preparePrint(sheet, paper, sheets);
  prepared.print();
  // Safari's print() returns once the sheet is dismissed; keep the image a moment longer to be safe.
  setTimeout(() => prepared.dispose(), 60_000);
}

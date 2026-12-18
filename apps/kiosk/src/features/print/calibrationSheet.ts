import { printSheetLayout, type PrintSheetSpec, type Rect, type Size } from '@accurova/image-engine';

/**
 * Staff print-calibration sheet (M4, v0.1.19).
 *
 * One-tap AirPrint sizing on CP1500 + Postcard + Safari is calibrated by
 * assumption (PRINT_CALIBRATION in printSheet.ts: 8mm side margins, 8mm
 * header/footer bands). This sheet turns the assumption into a
 * measurement: it prints through the identical one-tap path (same
 * preparePrint + print stylesheet), carrying a 10mm grid, 100mm/148mm
 * rulers, the 4mm safe-zone frame, the strip slot outlines at their
 * intended 46mm width, and the centre cut line. Measuring the printed
 * ruler and one strip marker gives the true scale; the retune procedure
 * is documented with PRINT_CALIBRATION.
 *
 * Expected at the current calibration (PRINT_SCALE = 1.06, sheet target
 * 88.7 × 131.3mm): grid squares print at ≈8.87mm, the 100mm ruler at
 * ≈88.7mm, strip markers at ≈40.8mm (true 46mm needs the PDF route —
 * one-tap height is capped by Safari's header/footer bands).
 */

export interface CalibrationLayout {
  /** Sheet size in pixels at the spec DPI. */
  sheet: Size;
  /** Grid line positions (sheet pixels), every 10mm from the top-left corner. */
  gridX: number[];
  gridY: number[];
  /** Safe-zone frame: the sheet inset by safeMarginMm on every side. */
  safeZone: Rect;
  /** Strip slot outlines (same geometry as a real print sheet). */
  slots: Rect[];
  /** Centre cut lines between slots (sheet pixels). */
  cutLines: number[];
  /** Intended strip width in mm at true size (slot width / dpi). */
  stripWidthMm: number;
  mmToPx: (mm: number) => number;
}

export function calibrationLayout(spec: PrintSheetSpec, image: Size): CalibrationLayout {
  const mmToPx = (mm: number) => Math.round((mm / 25.4) * spec.dpi);
  const layout = printSheetLayout(image, spec);
  const gridX: number[] = [];
  for (let mm = 0; mm <= spec.widthMm; mm += 10) gridX.push(mmToPx(mm));
  const gridY: number[] = [];
  for (let mm = 0; mm <= spec.heightMm; mm += 10) gridY.push(mmToPx(mm));
  const margin = mmToPx(spec.safeMarginMm);
  const slot = layout.slots[0]!;
  return {
    sheet: layout.sheet,
    gridX,
    gridY,
    safeZone: {
      x: margin,
      y: margin,
      width: layout.sheet.width - margin * 2,
      height: layout.sheet.height - margin * 2,
    },
    slots: layout.slots,
    cutLines: layout.cutLines,
    stripWidthMm: (slot.width / spec.dpi) * 25.4,
    mmToPx,
  };
}

/**
 * Renders the calibration sheet as a JPEG at the paper's exact pixel size,
 * ready for preparePrint (the same one-tap path real sheets take).
 * `image` is the frame's output size, so slot outlines match real strips.
 */
export async function buildCalibrationSheet(spec: PrintSheetSpec, image: Size): Promise<{ blob: Blob; width: number; height: number }> {
  const layout = calibrationLayout(spec, image);
  const { sheet, mmToPx } = layout;
  const canvas = document.createElement('canvas');
  canvas.width = sheet.width;
  canvas.height = sheet.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, sheet.width, sheet.height);

  // 10mm grid; every 50mm line darker.
  layout.gridX.forEach((x, i) => {
    ctx.strokeStyle = i % 5 === 0 ? '#8a8a8a' : '#d9d9d9';
    ctx.lineWidth = i % 5 === 0 ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, sheet.height);
    ctx.stroke();
  });
  layout.gridY.forEach((y, i) => {
    ctx.strokeStyle = i % 5 === 0 ? '#8a8a8a' : '#d9d9d9';
    ctx.lineWidth = i % 5 === 0 ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(sheet.width, y);
    ctx.stroke();
  });

  // Rulers: 100mm across the top, 148mm down the left, ticks every 10mm.
  ctx.strokeStyle = '#111111';
  ctx.fillStyle = '#111111';
  ctx.lineWidth = 3;
  const rulerY = mmToPx(6);
  ctx.beginPath();
  ctx.moveTo(0, rulerY);
  ctx.lineTo(mmToPx(spec.widthMm), rulerY);
  ctx.stroke();
  layout.gridX.forEach((x, i) => {
    ctx.beginPath();
    ctx.moveTo(x, rulerY);
    ctx.lineTo(x, rulerY + mmToPx(i % 5 === 0 ? 3 : 1.5));
    ctx.stroke();
  });
  const rulerX = mmToPx(6);
  ctx.beginPath();
  ctx.moveTo(rulerX, 0);
  ctx.lineTo(rulerX, mmToPx(spec.heightMm));
  ctx.stroke();
  layout.gridY.forEach((y, i) => {
    ctx.beginPath();
    ctx.moveTo(rulerX, y);
    ctx.lineTo(rulerX + mmToPx(i % 5 === 0 ? 3 : 1.5), y);
    ctx.stroke();
  });

  ctx.font = `600 ${mmToPx(4)}px sans-serif`;
  ctx.fillText(`${spec.widthMm}mm →`, mmToPx(2), mmToPx(13));
  ctx.fillText(`↓ ${spec.heightMm}mm`, mmToPx(9), mmToPx(19));

  // Safe-zone frame (label at the bottom, clear of the rulers and slots).
  ctx.strokeStyle = '#c0392b';
  ctx.lineWidth = 3;
  ctx.setLineDash([mmToPx(2), mmToPx(1.5)]);
  ctx.strokeRect(layout.safeZone.x, layout.safeZone.y, layout.safeZone.width, layout.safeZone.height);
  ctx.setLineDash([]);
  ctx.fillStyle = '#c0392b';
  ctx.font = `600 ${mmToPx(3.5)}px sans-serif`;
  const safeLabel = `safe zone ${spec.safeMarginMm}mm`;
  ctx.fillText(
    safeLabel,
    layout.safeZone.x + layout.safeZone.width - ctx.measureText(safeLabel).width - mmToPx(2),
    layout.safeZone.y + layout.safeZone.height - mmToPx(2),
  );

  // Strip slot outlines + width markers (labels below the ruler zone).
  ctx.strokeStyle = '#1a5fb4';
  ctx.lineWidth = 4;
  for (const slot of layout.slots) {
    ctx.strokeRect(slot.x, slot.y, slot.width, slot.height);
  }
  ctx.fillStyle = '#1a5fb4';
  ctx.font = `700 ${mmToPx(5)}px sans-serif`;
  layout.slots.forEach((slot, i) => {
    const label = `strip ${i + 1}: ${layout.stripWidthMm.toFixed(1)}mm`;
    ctx.fillText(label, slot.x + mmToPx(2), slot.y + mmToPx(26));
    // Width dimension line under the slot.
    const y = slot.y + slot.height + mmToPx(3);
    ctx.beginPath();
    ctx.moveTo(slot.x, y);
    ctx.lineTo(slot.x + slot.width, y);
    ctx.stroke();
  });

  // Centre cut line, full height.
  ctx.strokeStyle = '#111111';
  ctx.lineWidth = 3;
  ctx.setLineDash([mmToPx(3), mmToPx(2)]);
  for (const x of layout.cutLines) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, sheet.height);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  ctx.fillStyle = '#111111';
  ctx.font = `700 ${mmToPx(6)}px sans-serif`;
  ctx.fillText('CALIBRATION', mmToPx(10), sheet.height - mmToPx(19));
  ctx.font = `400 ${mmToPx(3.5)}px sans-serif`;
  ctx.fillText('Measure the top ruler and one strip width.', mmToPx(10), sheet.height - mmToPx(13.5));
  ctx.fillText('Grid squares are 10mm at true size.', mmToPx(10), sheet.height - mmToPx(9));

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The calibration sheet could not be encoded'))), 'image/jpeg', 0.95),
  );
  canvas.width = 0;
  canvas.height = 0;
  return { blob, width: sheet.width, height: sheet.height };
}

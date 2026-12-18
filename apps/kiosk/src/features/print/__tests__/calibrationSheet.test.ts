import { printSheetLayout } from '@accurova/image-engine';
import { describe, expect, it } from 'vitest';
import { calibrationLayout } from '../calibrationSheet';
import { PRINT_CALIBRATION, PRINT_SCALE, printCalibration } from '../printSheet';

// CP1500 Postcard at the template's print settings; strip card 724×2172.
const spec = { widthMm: 100, heightMm: 148, dpi: 300, copies: 2, safeMarginMm: 4 };
const stripImage = { width: 724, height: 2172 };

describe('calibrationLayout', () => {
  it('lays a 10mm grid across the whole sheet at the spec DPI', () => {
    const layout = calibrationLayout(spec, stripImage);
    expect(layout.sheet).toEqual({ width: 1181, height: 1748 });
    expect(layout.gridX).toHaveLength(11); // 0..100mm
    expect(layout.gridY).toHaveLength(15); // 0..140mm
    expect(layout.gridX[1]! - layout.gridX[0]!).toBe(Math.round((10 / 25.4) * 300));
    expect(layout.gridX.at(-1)).toBe(Math.round((100 / 25.4) * 300));
    expect(layout.gridY[1]! - layout.gridY[0]!).toBe(Math.round((10 / 25.4) * 300));
  });

  it('insets the safe-zone frame by the spec safe margin', () => {
    const layout = calibrationLayout(spec, stripImage);
    const margin = Math.round((4 / 25.4) * 300);
    expect(layout.safeZone).toEqual({
      x: margin,
      y: margin,
      width: layout.sheet.width - margin * 2,
      height: layout.sheet.height - margin * 2,
    });
  });

  it('marks the exact strip slots a real sheet would use', () => {
    const layout = calibrationLayout(spec, stripImage);
    const real = printSheetLayout(stripImage, spec);
    expect(layout.slots).toEqual(real.slots);
    expect(layout.cutLines).toEqual(real.cutLines);
    // Two strips edge to edge, cut on the shared edge.
    expect(layout.slots[0]!.x + layout.slots[0]!.width).toBe(layout.slots[1]!.x);
    expect(layout.cutLines).toEqual([layout.slots[1]!.x]);
  });

  it('reports the intended strip width at true size', () => {
    const layout = calibrationLayout(spec, stripImage);
    // 46mm by design: (100 − 2×4) / 2.
    expect(layout.stripWidthMm).toBeCloseTo(46, 0);
  });
});

describe('print calibration expectations (retune reference)', () => {
  it('keeps PRINT_SCALE at the field value until measured', () => {
    expect(PRINT_SCALE).toBe(1.06);
    expect(PRINT_CALIBRATION).toEqual({ sideMarginMm: 8, headerBandMm: 8, footerBandMm: 8 });
  });

  it('predicts the one-tap strip width the calibration print should confirm', () => {
    const calibration = printCalibration({ widthMm: 100, heightMm: 148 })!;
    const layout = calibrationLayout(spec, stripImage);
    const printedStripMm = layout.stripWidthMm * (calibration.sheetWidthMm / 100);
    // Sheet target 88.7mm wide → strips ≈40.8mm; grid squares ≈8.87mm.
    expect(calibration.sheetWidthMm).toBeCloseTo(88.7, 0);
    expect(printedStripMm).toBeCloseTo(40.8, 0);
    expect(10 * (calibration.sheetWidthMm / 100)).toBeCloseTo(8.87, 1);
  });
});

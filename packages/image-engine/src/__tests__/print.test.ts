import { describe, expect, it } from 'vitest';
import { printSheetLayout } from '../print';

const selphy = { widthMm: 100, heightMm: 148, dpi: 300, copies: 2, safeMarginMm: 2 };

describe('printSheetLayout', () => {
  it('puts two 1:3 strips side by side on a SELPHY postcard with a centre cut line', () => {
    const { sheet, slots, cutLines } = printSheetLayout({ width: 724, height: 2172 }, selphy);
    expect(sheet).toEqual({ width: 1181, height: 1748 });
    expect(cutLines).toEqual([591]);
    expect(slots).toHaveLength(2);
    for (const slot of slots) {
      // Aspect ratio kept (within a pixel of rounding), inside the 2 mm (24 px) safe margin.
      expect(slot.width / slot.height).toBeCloseTo(1 / 3, 3);
      expect(slot.y).toBeGreaterThanOrEqual(24);
      expect(slot.y + slot.height).toBeLessThanOrEqual(sheet.height - 24 + 0.001);
    }
    // The strips share the cut line exactly: no spacer between them.
    expect(slots[0]!.x + slots[0]!.width).toBe(cutLines[0]!);
    expect(slots[1]!.x).toBe(cutLines[0]!);
  });

  it('centres a single copy and needs at least one', () => {
    const { slots, cutLines } = printSheetLayout({ width: 1000, height: 1000 }, { ...selphy, copies: 1 });
    expect(cutLines).toEqual([]);
    expect(slots[0]!.x + slots[0]!.width / 2).toBeCloseTo(1181 / 2, 0);
    expect(() => printSheetLayout({ width: 1, height: 1 }, { ...selphy, copies: 0 })).toThrow();
  });
});

describe('printSheetLayout 4mm safe zone (SELPHY overscan)', () => {
  const selphy4 = { ...selphy, safeMarginMm: 4 };
  const marginPx = Math.round((4 / 25.4) * 300); // 47px at 300dpi

  it('keeps a full-sheet standard card at least 4mm inside every sheet edge', () => {
    const { sheet, slots } = printSheetLayout({ width: 1467, height: 2172 }, { ...selphy4, copies: 1 });
    expect(sheet).toEqual({ width: 1181, height: 1748 });
    const slot = slots[0]!;
    expect(slot.x).toBeGreaterThanOrEqual(marginPx);
    expect(slot.y).toBeGreaterThanOrEqual(marginPx);
    expect(slot.x + slot.width).toBeLessThanOrEqual(sheet.width - marginPx + 0.001);
    expect(slot.y + slot.height).toBeLessThanOrEqual(sheet.height - marginPx + 0.001);
    // Fit-contain, never fill-crop: the card aspect survives.
    expect(slot.width / slot.height).toBeCloseTo(1467 / 2172, 5);
  });

  it('keeps both strips inside the safe zone, edge to edge with top/bottom bleed', () => {
    const { sheet, slots, cutLines } = printSheetLayout({ width: 724, height: 2172 }, selphy4);
    for (const slot of slots) {
      expect(slot.x).toBeGreaterThanOrEqual(marginPx);
      expect(slot.y).toBeGreaterThanOrEqual(marginPx);
      expect(slot.x + slot.width).toBeLessThanOrEqual(sheet.width - marginPx + 0.001);
      expect(slot.y + slot.height).toBeLessThanOrEqual(sheet.height - marginPx + 0.001);
    }
    // No spacer: the strips meet at the cut line, and the pair is centred
    // so top and bottom safe bleed are equal.
    expect(slots[0]!.x + slots[0]!.width).toBe(cutLines[0]!);
    expect(slots[1]!.x).toBe(cutLines[0]!);
    const topBleed = slots[0]!.y;
    const bottomBleed = sheet.height - (slots[0]!.y + slots[0]!.height);
    expect(Math.abs(topBleed - bottomBleed)).toBeLessThanOrEqual(1);
    expect(topBleed).toBeGreaterThanOrEqual(marginPx);
    // The pair fills the usable width: each strip prints 46mm wide.
    const stripMm = (slots[0]!.width / sheet.width) * 100;
    expect(stripMm).toBeCloseTo(46, 0);
  });
});

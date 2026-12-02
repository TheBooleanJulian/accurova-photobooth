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
      // Aspect ratio kept, inside the 2 mm (24 px) safe margin.
      expect(slot.width / slot.height).toBeCloseTo(1 / 3, 5);
      expect(slot.y).toBeGreaterThanOrEqual(24);
      expect(slot.y + slot.height).toBeLessThanOrEqual(sheet.height - 24 + 0.001);
    }
    // Each strip stays on its own half.
    expect(slots[0]!.x + slots[0]!.width).toBeLessThanOrEqual(cutLines[0]!);
    expect(slots[1]!.x).toBeGreaterThanOrEqual(cutLines[0]!);
  });

  it('centres a single copy and needs at least one', () => {
    const { slots, cutLines } = printSheetLayout({ width: 1000, height: 1000 }, { ...selphy, copies: 1 });
    expect(cutLines).toEqual([]);
    expect(slots[0]!.x + slots[0]!.width / 2).toBeCloseTo(1181 / 2, 0);
    expect(() => printSheetLayout({ width: 1, height: 1 }, { ...selphy, copies: 0 })).toThrow();
  });
});

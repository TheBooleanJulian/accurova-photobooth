import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { printSheetLayout } from '@accurova/image-engine';

/**
 * The 4mm print safe zone, checked against the real template: nothing a
 * guest cares about (logos, text, sponsor marks) may sit where borderless
 * overscan or a fill-crop print could eat it. Distances are computed the
 * way the print actually lands: the composed card, padded to its cell,
 * placed fit-contain inside the sheet's safe margin.
 */

function repoFile(relative: string): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, relative);
    if (existsSync(candidate)) return candidate;
    dir = dirname(dir);
  }
  throw new Error(`Cannot find ${relative} above ${process.cwd()}`);
}

const template = JSON.parse(readFileSync(repoFile('templates/little-red-dot-tours/template.json'), 'utf8')) as {
  print: { paper: { widthMm: number; heightMm: number }; dpi: number; copies: number; safeMarginMm: number };
  sponsors: Array<{ id: string; asset: string }>;
  frames: Array<{
    id: string;
    printCopies?: number;
    sponsorSlots: Array<{ id: string; asset: string; box: { x: number; y: number; width: number; height: number } }>;
  }>;
};

const standardSvg = readFileSync(repoFile('templates/little-red-dot-tours/frames/lrdt-standard-frame.svg'), 'utf8');

const SAFE_MM = 4;

describe('template print safe zone', () => {
  it('keeps at least 4mm of sheet margin', () => {
    expect(template.print.safeMarginMm).toBeGreaterThanOrEqual(SAFE_MM);
  });

  it('lists all four sponsors for the welcome row and both frames', () => {
    expect(template.sponsors.map((s) => s.id)).toEqual(['accurova', 'royal-wings-travel', 'soflle', '8hours-sg']);
    for (const frame of template.frames) {
      const assets = frame.sponsorSlots.map((s) => s.asset);
      for (const sponsor of template.sponsors) expect(assets).toContain(sponsor.asset);
    }
  });

  it('places standard-frame sponsors inside the safe zone of the padded 4R card', () => {
    const frame = template.frames.find((f) => f.id === 'lrdt-standard-frame')!;
    // The 9:16 card is padded to 100:148; side padding is part of the inset.
    const innerAspect = 9 / 16;
    const cellAspect = 100 / 148;
    const padFraction = (1 - innerAspect / cellAspect) / 2;
    for (const slot of frame.sponsorSlots) {
      const { x, y, width, height } = slot.box;
      expect(y * 148).toBeGreaterThanOrEqual(SAFE_MM);
      expect((1 - (y + height)) * 148).toBeGreaterThanOrEqual(SAFE_MM);
      expect((padFraction + x * (innerAspect / cellAspect)) * 100).toBeGreaterThanOrEqual(SAFE_MM);
      expect((1 - (padFraction + (x + width) * (innerAspect / cellAspect))) * 100).toBeGreaterThanOrEqual(SAFE_MM);
    }
  });

  it('places strip sponsors inside the safe zone once the strip lands on the sheet', () => {
    const frame = template.frames.find((f) => f.id === 'lrdt-strip-frame')!;
    const { sheet, slots } = printSheetLayout(
      { width: 724, height: 2172 },
      { ...template.print, widthMm: template.print.paper.widthMm, heightMm: template.print.paper.heightMm, copies: 2 },
    );
    const slot = slots[0]!;
    const mmPerPxX = template.print.paper.widthMm / sheet.width;
    const mmPerPxY = template.print.paper.heightMm / sheet.height;
    for (const sponsor of frame.sponsorSlots) {
      const { x, y, width, height } = sponsor.box;
      expect((slot.x + x * slot.width) * mmPerPxX).toBeGreaterThanOrEqual(SAFE_MM);
      expect((slot.y + y * slot.height) * mmPerPxY).toBeGreaterThanOrEqual(SAFE_MM);
      expect((sheet.width - (slot.x + (x + width) * slot.width)) * mmPerPxX).toBeGreaterThanOrEqual(SAFE_MM);
      expect((sheet.height - (slot.y + (y + height) * slot.height)) * mmPerPxY).toBeGreaterThanOrEqual(SAFE_MM);
    }
  });

  it('keeps the standard frame artwork itself inside the safe zone', () => {
    // 52px of 1920 = 4.0mm of 148mm: tile bands and credit text sit inside it.
    expect(standardSvg).toContain('y="52"');
    expect(standardSvg).toContain('y="1844"');
    expect(standardSvg).toContain('y="1834"');
    expect(standardSvg).toContain('M44 228H1036V1650');
    expect(standardSvg).toContain('translate(384.52 80)');
  });

  it('prints the standard card once per sheet and strips twice', () => {
    expect(template.frames.find((f) => f.id === 'lrdt-standard-frame')!.printCopies).toBe(1);
    expect(template.frames.find((f) => f.id === 'lrdt-strip-frame')!.printCopies).toBe(2);
  });
});

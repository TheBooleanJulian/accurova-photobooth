import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { printSheetLayout, SPONSOR_CHIP_PAD } from '@accurova/image-engine';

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

  it('lists all five sponsors for the welcome row and both frames', () => {
    expect(template.sponsors.map((s) => s.id)).toEqual(['accurova', 'royal-wings-travel', 'soflle', '8hours-sg', 'im18-trading']);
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
    // Frame 1.5.0 carries the strip's Peranakan top/bottom graphics as
    // embedded bands; the photo window hole and its border sit at x44
    // (3.4mm in canvas terms, inside the safe zone once the 9:16 card is
    // padded to 100:148), and the window stays clear of the bands.
    expect(standardSvg).toContain('viewBox="0 0 1080 1920"');
    expect(standardSvg).toContain('<rect x="76" y="435" width="927" height="927"');
    expect(standardSvg).toContain('data:image/jpeg;base64,');
    const frame = template.frames.find((f) => f.id === 'lrdt-standard-frame')!;
    expect((frame as { photoWindow?: unknown }).photoWindow).toEqual({ x: 0.0708, y: 0.2266, width: 0.8583, height: 0.4828 });
  });

  // Sponsor legibility: Julian's 18 Dec direction is a single 1x5 row of
  // smaller logos so the frame artwork stays visible; that supersedes the
  // earlier 6mm house rule. Floors below keep marks recognisable at 4R.
  // Logo aspects are the shipped assets' pixels.
  const LOGO_ASPECTS: Record<string, number> = {
    'sponsor-accurova': 1061 / 261,
    'sponsor-royal-wings-travel': 640 / 247,
    'sponsor-soflle': 400 / 400,
    'sponsor-8hours-sg': 640 / 253,
    'sponsor-im18-trading': 480 / 310,
  };
  const MIN_LOGO_MM = { standard: 5, strip: 2.6 };

  /** Printed logo height in mm: slot interior (padded only for chipped slots), contain-fitted, through the sheet layout. */
  function printedLogoMm(
    box: { x: number; y: number; width: number; height: number },
    canvas: { width: number; height: number },
    card: { width: number; height: number },
    copies: number,
    aspect: number,
    chip = true,
  ): number {
    const { sheet, slots } = printSheetLayout(card, {
      ...template.print,
      widthMm: template.print.paper.widthMm,
      heightMm: template.print.paper.heightMm,
      copies,
    });
    const slot = slots[0]!;
    const pad = chip ? SPONSOR_CHIP_PAD : { x: 0, y: 0 };
    const innerW = box.width * (1 - pad.x * 2) * canvas.width;
    const innerH = box.height * (1 - pad.y * 2) * canvas.height;
    const logoCanvasPx = Math.min(innerH, innerW / aspect);
    const logoCardPx = logoCanvasPx * (card.height / canvas.height);
    const logoSheetPx = logoCardPx * (slot.height / card.height);
    return logoSheetPx * (template.print.paper.heightMm / sheet.height);
  }

  it('prints every standard-frame sponsor logo at least 5mm tall', () => {
    const frame = template.frames.find((f) => f.id === 'lrdt-standard-frame')!;
    for (const slot of frame.sponsorSlots.filter((s) => s.id.startsWith('sponsor-'))) {
      const mm = printedLogoMm(slot.box, { width: 1080, height: 1920 }, { width: 1467, height: 2172 }, 1, LOGO_ASPECTS[slot.id]!, (slot as { chip?: boolean }).chip ?? true);
      expect(mm, `${slot.id} prints ${mm.toFixed(1)}mm tall`).toBeGreaterThanOrEqual(MIN_LOGO_MM.standard);
    }
  });

  it('prints every strip sponsor logo at least 2.6mm tall', () => {
    const frame = template.frames.find((f) => f.id === 'lrdt-strip-frame')!;
    for (const slot of frame.sponsorSlots.filter((s) => s.id.startsWith('sponsor-'))) {
      const mm = printedLogoMm(slot.box, { width: 724, height: 2172 }, { width: 724, height: 2172 }, 2, LOGO_ASPECTS[slot.id]!, (slot as { chip?: boolean }).chip ?? true);
      expect(mm, `${slot.id} prints ${mm.toFixed(1)}mm tall`).toBeGreaterThanOrEqual(MIN_LOGO_MM.strip);
    }
  });

  it('lays standard sponsors out in one 1x5 row in the frame blank area, no block', () => {
    const frame = template.frames.find((f) => f.id === 'lrdt-standard-frame')!;
    // One row (92% wide) inside the standard frame's bottom cartouche (the
    // strip graphics copied over in frame 1.5.0); slots opt out of the
    // sponsor block so no panel covers frame graphics.
    const box = { x: 0.04, y: 0.9089, width: 0.9201, height: 0.0417 };
    const sponsors = frame.sponsorSlots.filter((s) => s.id.startsWith('sponsor-'));
    expect(sponsors).toHaveLength(5);
    for (const slot of sponsors) {
      expect(slot.box.x).toBeGreaterThanOrEqual(box.x - 0.001);
      expect(slot.box.y).toBeGreaterThanOrEqual(box.y - 0.001);
      expect(slot.box.x + slot.box.width).toBeLessThanOrEqual(box.x + box.width + 0.001);
      expect(slot.box.y + slot.box.height).toBeLessThanOrEqual(box.y + box.height + 0.001);
    }
    // The one block is drawn by the compositor as the union of the chipped
    // slots; the slots must tile that union exactly (no frame art between).
    const union = {
      x: Math.min(...sponsors.map((s) => s.box.x)),
      y: Math.min(...sponsors.map((s) => s.box.y)),
      right: Math.max(...sponsors.map((s) => s.box.x + s.box.width)),
      bottom: Math.max(...sponsors.map((s) => s.box.y + s.box.height)),
    };
    expect(union.x).toBeCloseTo(box.x, 3);
    expect(union.y).toBeCloseTo(box.y, 3);
    expect(union.right).toBeCloseTo(box.x + box.width, 3);
    expect(union.bottom).toBeCloseTo(box.y + box.height, 3);
    // One row of five, left to right, one shared row height.
    expect(new Set(sponsors.map((s) => s.box.y)).size).toBe(1);
    expect(new Set(sponsors.map((s) => s.box.height)).size).toBe(1);
    const ordered = [...sponsors].sort((a, b) => a.box.x - b.box.x).map((s) => s.id);
    expect(ordered).toEqual([
      'sponsor-accurova',
      'sponsor-royal-wings-travel',
      'sponsor-soflle',
      'sponsor-8hours-sg',
      'sponsor-im18-trading',
    ]);
  });

  it('lays strip sponsors out in the 1x5 row inside the blank cartouche, no block', () => {
    const frame = template.frames.find((f) => f.id === 'lrdt-strip-frame')!;
    const sponsors = frame.sponsorSlots.filter((s) => s.id.startsWith('sponsor-'));
    expect(sponsors).toHaveLength(5);
    expect(new Set(sponsors.map((s) => s.box.y)).size).toBe(1);
    expect(new Set(sponsors.map((s) => s.box.height)).size).toBe(1);
    // The row sits inside the strip's blank bottom cartouche, clear of the
    // Peranakan graphics above it, and opts out of the sponsor block.
    for (const slot of sponsors) {
      expect(slot.box.x).toBeGreaterThanOrEqual(0.04 - 0.001);
      expect(slot.box.x + slot.box.width).toBeLessThanOrEqual(0.961 + 0.001);
      expect(slot.box.y).toBeGreaterThanOrEqual(0.944 - 0.001);
      expect(slot.box.y + slot.box.height).toBeLessThanOrEqual(0.984 + 0.001);
    }
  });

  it('names the Peranakan Heritage Tour on the strip frame inside the safe zone', () => {
    const frame = template.frames.find((f) => f.id === 'lrdt-strip-frame')!;
    const subtitle = frame.sponsorSlots.find((s) => s.id === 'tour-subtitle')!;
    expect(subtitle.asset).toBe('branding/peranakan-tour-subtitle.svg');
    // Subtitle sits beneath the header logo and clears the hibiscus graphic
    // baked into the strip frame (petals span y292-373 of 2172 = 0.1344+).
    const logo = frame.sponsorSlots.find((s) => s.id === 'lrdt-logo')!;
    expect(subtitle.box.y).toBeGreaterThanOrEqual(logo.box.y + logo.box.height);
    expect(subtitle.box.y + subtitle.box.height).toBeLessThanOrEqual(0.1344);
    // Printed cap height stays legible: slot height through the sheet layout.
    const { sheet, slots } = printSheetLayout(
      { width: 724, height: 2172 },
      { ...template.print, widthMm: template.print.paper.widthMm, heightMm: template.print.paper.heightMm, copies: 2 },
    );
    const slotMm = subtitle.box.height * slots[0]!.height * (template.print.paper.heightMm / sheet.height);
    expect(slotMm).toBeGreaterThanOrEqual(3);
  });

  it('prints the standard card once per sheet and strips twice', () => {
    expect(template.frames.find((f) => f.id === 'lrdt-standard-frame')!.printCopies).toBe(1);
    expect(template.frames.find((f) => f.id === 'lrdt-strip-frame')!.printCopies).toBe(2);
  });
});

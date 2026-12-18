import { describe, expect, it } from 'vitest';
import { buildPrintStyleText, PRINT_CALIBRATION, PRINT_PAGE_CLASS, PRINT_SCALE, printCalibration } from '../printSheet';

const PAPER = { widthMm: 100, heightMm: 148 };

describe('buildPrintStyleText (v4, width-driven + Safari/CP1500 calibration)', () => {
  const css = buildPrintStyleText(PAPER);

  it('uses no viewport units anywhere in print CSS', () => {
    // v2's 100vh wrapper fragmented into 3 pages on real iOS: vh units in
    // iOS Safari print layout resolve against the screen viewport, not the
    // print page box (field report 18 Dec 2026: sliver / body / blank).
    expect(css).not.toMatch(/\d(vh|vw|dvh|dvw|svh|svw|lvh|lvw)\b/);
  });

  it('sizes the sheet image by calibrated width only, height auto', () => {
    // Field-measured 18 Dec 2026: iOS maps width:100% to the ~84mm CP1500
    // printable width, so v3's 99.5% printed well under paper size. The
    // calibration widens the image past 100% of the printable width so
    // its height fills the 132mm clear zone between Safari's header and
    // footer bands; height stays auto (aspect 100:148) and the 0.5% guard
    // absorbs rounding.
    const calibration = printCalibration(PAPER)!;
    expect(calibration.scale).toBeCloseTo(PRINT_SCALE, 1);
    expect(calibration.sheetHeightMm).toBeCloseTo(131.34, 1);
    expect(calibration.sheetWidthMm).toBeCloseTo(88.74, 1);
    expect(css).toMatch(/img \{[^}]*display: block; width: 105\.65%; height: auto; margin: 0 0 0 -2\.82%;/);
    expect(css).not.toMatch(/img \{[^}]*object-fit/);
    expect(css).not.toMatch(/img \{[^}]*\d+mm/);
  });

  it('centres the calibrated sheet in the clear zone without overflowing it', () => {
    const calibration = printCalibration(PAPER)!;
    // Horizontal: negative left margin exactly centres the >100% width.
    expect(calibration.marginLeftPct).toBeCloseTo((100 - calibration.widthPct) / 2, 6);
    // Vertical: padding-top centres; padding + image height stays inside
    // the printable height (percentages resolve against printable width).
    const printableW = PAPER.widthMm - 2 * PRINT_CALIBRATION.sideMarginMm;
    const printableH = PAPER.heightMm - PRINT_CALIBRATION.headerBandMm - PRINT_CALIBRATION.footerBandMm;
    const imgHeightPct = calibration.widthPct * (PAPER.heightMm / PAPER.widthMm);
    const printableHPct = (printableH / printableW) * 100;
    expect(calibration.paddingTopPct + imgHeightPct).toBeLessThanOrEqual(printableHPct);
    expect(calibration.paddingTopPct).toBeGreaterThan(0);
    expect(css).toMatch(new RegExp(`\\.${PRINT_PAGE_CLASS} \\{[^}]*padding-top: 0\\.39%;`));
    // The sheet never reaches the paper edge: margin band minus overflow.
    const overflowMm = (-calibration.marginLeftPct / 100) * printableW;
    expect(overflowMm).toBeLessThan(PRINT_CALIBRATION.sideMarginMm);
    // Clip-safety: side overflow (in sheet-design mm) stays inside the
    // sheet's 4mm safe margins, so even a hard clip at the printable
    // rect cannot crop strip content.
    const overflowDesignMm = overflowMm * (PAPER.widthMm / calibration.sheetWidthMm);
    expect(overflowDesignMm).toBeLessThan(4);
  });

  it('leaves non-Postcard papers on the plain 99.5% sizing', () => {
    const other = buildPrintStyleText({ widthMm: 102, heightMm: 152 });
    expect(printCalibration({ widthMm: 102, heightMm: 152 })).toBeNull();
    expect(other).toMatch(/img \{[^}]*width: 99\.5%; height: auto; margin: 0 auto;/);
    expect(other).not.toContain('padding-top');
  });

  it('gives the page wrapper no height of its own', () => {
    expect(css).not.toMatch(new RegExp(`\\.${PRINT_PAGE_CLASS} \\{[^}]*height:`));
    expect(css).toContain('break-inside: avoid');
    expect(css).toContain('page-break-inside: avoid');
  });

  it('breaks after each sheet except the last — never after the final sheet', () => {
    expect(css).toMatch(new RegExp(`\\.${PRINT_PAGE_CLASS}:not\\(:last-child\\) \\{ break-after: page;`));
    expect(css).not.toMatch(new RegExp(`\\.${PRINT_PAGE_CLASS} \\{[^}]*break-after`));
  });

  it('removes all app DOM from print flow and resets root heights', () => {
    expect(css).toContain('body > *:not(#photobooth-print-root) { display: none !important; }');
    // index.css sets html, body, #root { height: 100% } for the screen
    // layout; print must not inherit a fixed root height.
    expect(css).toMatch(/html, body \{[^}]*height: auto !important;/);
    expect(css).toMatch(/#photobooth-print-root \{[^}]*position: absolute; top: 0; left: 0; width: 100%;/);
  });

  it('keeps zero page margins, exact colour, and no stray inline height', () => {
    expect(css).toContain('@page { size: 100mm 148mm; margin: 0; }');
    expect(css).toContain('-webkit-print-color-adjust: exact');
    expect(css).toContain('print-color-adjust: exact');
    expect(css).toMatch(/#photobooth-print-root \{[^}]*font-size: 0; line-height: 0;/);
  });
});

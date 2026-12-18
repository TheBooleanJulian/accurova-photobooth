import { describe, expect, it } from 'vitest';
import { buildPrintStyleText, PRINT_PAGE_CLASS } from '../printSheet';

const PAPER = { widthMm: 100, heightMm: 148 };

describe('buildPrintStyleText (v3, width-driven)', () => {
  const css = buildPrintStyleText(PAPER);

  it('uses no viewport units anywhere in print CSS', () => {
    // v2's 100vh wrapper fragmented into 3 pages on real iOS: vh units in
    // iOS Safari print layout resolve against the screen viewport, not the
    // print page box (field report 18 Dec 2026: sliver / body / blank).
    expect(css).not.toMatch(/\d(vh|vw|dvh|dvw|svh|svw|lvh|lvw)\b/);
  });

  it('sizes the sheet image by width only, height auto', () => {
    // The sheet's intrinsic aspect is exactly the paper's 100:148, so a
    // width-driven image is printableWidth × 1.48 tall and fits the
    // printable height; the 0.5% guard absorbs rounding/asymmetric margins.
    expect(css).toMatch(/img \{[^}]*display: block; width: 99\.5%; height: auto;/);
    expect(css).not.toMatch(/img \{[^}]*object-fit/);
    expect(css).not.toMatch(/img \{[^}]*\d+mm/);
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

import { describe, expect, it } from 'vitest';
import { buildPrintStyleText, PRINT_PAGE_CLASS } from '../printSheet';

const PAPER = { widthMm: 100, heightMm: 148 };

describe('buildPrintStyleText', () => {
  const css = buildPrintStyleText(PAPER);

  it('sizes the page wrapper to the print page box, never fixed millimetres', () => {
    // iOS AirPrint lays out against the printer's printable area, which is
    // smaller than the full 148mm Postcard: a body or image sized at (or
    // near) 148mm spills its bottom edge onto a second page (field report
    // 18 Dec 2026: "Page 1 of 2" with the sponsor row on page 2).
    expect(css).toContain(`.${PRINT_PAGE_CLASS} { height: 100vh;`);
    expect(css).not.toMatch(/html, body \{[^}]*height:/);
    expect(css).not.toMatch(/img \{[^}]*\d+mm/);
  });

  it('constrains the sheet image to the page box with object-fit contain', () => {
    expect(css).toMatch(/img \{[^}]*width: 100%; height: 100%; object-fit: contain;/);
  });

  it('makes pagination spill impossible: hidden overflow, no internal breaks', () => {
    expect(css).toContain('overflow: hidden');
    expect(css).toContain('break-inside: avoid');
    expect(css).toContain('page-break-inside: avoid');
  });

  it('breaks after each page wrapper except the last', () => {
    expect(css).toContain('break-after: page');
    expect(css).toMatch(new RegExp(`\\.${PRINT_PAGE_CLASS}:last-child \\{ break-after: auto;`));
  });

  it('keeps zero page margins and hides all non-print chrome', () => {
    expect(css).toContain('@page { size: 100mm 148mm; margin: 0; }');
    expect(css).toContain('body > *:not(#photobooth-print-root) { display: none !important; }');
  });
});

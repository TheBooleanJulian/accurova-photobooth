import { describe, expect, it, vi } from 'vitest';
import { buildPdfFromJpeg, buildSheetPdf, mmToPoints } from '../pdfSheet';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const POSTCARD = { widthMm: 100, heightMm: 148 };

function asText(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => String.fromCharCode(b)).join('');
}

describe('buildPdfFromJpeg (exact-size print PDF)', () => {
  it('converts the SELPHY postcard to points', () => {
    expect(mmToPoints(100)).toBe(283.46);
    expect(mmToPoints(148)).toBe(419.53);
  });

  it('builds a one-page PDF at exactly 100 × 148 mm containing the sheet image', () => {
    const pdf = buildPdfFromJpeg(JPEG, { width: 1181, height: 1748 }, POSTCARD);
    const text = asText(pdf);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('/Count 1');
    expect(text).toContain('/MediaBox [0 0 283.46 419.53]');
    expect(text).toContain('/Subtype /Image');
    expect(text).toContain('/Width 1181');
    expect(text).toContain('/Height 1748');
    expect(text).toContain('/Filter /DCTDecode');
    expect(text).toContain(`/Length ${JPEG.length}`);
    // The JPEG passes through untouched.
    const at = text.indexOf('stream\n') + 'stream\n'.length;
    expect(pdf.slice(at, at + JPEG.length)).toEqual(JPEG);
    // The page draws the image full-bleed.
    expect(text).toContain('q 283.46 0 0 419.53 0 0 cm /Im0 Do Q');
  });

  it('repeats the sheet once per printed sheet, every page exact-size', () => {
    const text = asText(buildPdfFromJpeg(JPEG, { width: 1181, height: 1748 }, POSTCARD, 3));
    expect(text).toContain('/Count 3');
    expect(text.match(/\/MediaBox \[0 0 283\.46 419\.53\]/g)).toHaveLength(3);
    expect(text.match(/\/Type \/Page[^s]/g)).toHaveLength(3);
  });

  it('writes a cross-reference table that startxref actually points at', () => {
    const text = asText(buildPdfFromJpeg(JPEG, { width: 1181, height: 1748 }, POSTCARD));
    const startxref = Number(/startxref\n(\d+)/.exec(text)?.[1]);
    expect(text.slice(startxref, startxref + 4)).toBe('xref');
    // Every object offset lands on its "N 0 obj" header.
    for (const match of text.matchAll(/^(\d+) 0 obj$/gm)) {
      const id = Number(match[1]);
      const offsetLine = text.slice(startxref).split('\n')[2 + id]!;
      expect(Number(offsetLine.slice(0, 10))).toBe(match.index);
    }
  });
});

describe('buildSheetPdf', () => {
  it('uses caller-provided dimensions without decoding the sheet again', async () => {
    const decode = vi.fn(async () => {
      throw new Error('must not decode');
    });
    vi.stubGlobal('createImageBitmap', decode);
    try {
      // jsdom's Blob has no arrayBuffer(); buildSheetPdf only needs that one method.
      const sheet = { arrayBuffer: async () => JPEG.buffer } as unknown as Blob;
      const pdf = await buildSheetPdf(sheet, POSTCARD, 1, { width: 1181, height: 1748 });
      expect(decode).not.toHaveBeenCalled();
      expect(pdf.type).toBe('application/pdf');
      const bytes = await new Promise<Uint8Array>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(pdf);
      });
      const text = asText(bytes);
      expect(text).toContain('/Width 1181');
      expect(text).toContain('/Height 1748');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * A print-ready PDF of the sheet at the paper's exact size.
 *
 * iOS Safari's HTML print path ignores @page size, scales the page, adds
 * its own header/footer text and can emit a blank second page. A PDF with
 * an exact 100 × 148 mm MediaBox prints as-is through Share → Print: one
 * page per sheet, no browser chrome. Built by hand around the sheet JPEG
 * (DCTDecode passthrough) so there is no PDF library to ship.
 */

export interface PaperMm {
  widthMm: number;
  heightMm: number;
}

/** Millimetres to PDF points (1 pt = 1/72 inch), two decimals. */
export function mmToPoints(mm: number): number {
  return Math.round((mm / 25.4) * 72 * 100) / 100;
}

/**
 * Builds a PDF whose pages are exactly `paper` sized, each showing the JPEG
 * full-bleed. `pages` repeats the same sheet (one page per printed sheet).
 */
export function buildPdfFromJpeg(
  jpeg: Uint8Array,
  image: { width: number; height: number },
  paper: PaperMm,
  pages = 1,
): Uint8Array {
  const pageCount = Math.max(1, Math.min(20, Math.round(pages)));
  const w = mmToPoints(paper.widthMm);
  const h = mmToPoints(paper.heightMm);
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (data: Uint8Array | string) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const beginObject = (id: number) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
  };

  push('%PDF-1.4\n');
  // Object plan: 1 catalog, 2 pages, 3 image, then page/content pairs.
  const pageIds = Array.from({ length: pageCount }, (_, i) => 4 + i * 2);
  beginObject(1);
  push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  beginObject(2);
  push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`);
  beginObject(3);
  push(
    `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
  );
  push(jpeg);
  push('\nendstream\nendobj\n');
  for (const pageId of pageIds) {
    const contentId = pageId + 1;
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    beginObject(pageId);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ` +
        `/Resources << /XObject << /Im0 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    beginObject(contentId);
    push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
  }

  const objectCount = 3 + pageCount * 2;
  const xrefAt = length;
  let xref = `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= objectCount; id++) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  push(xref);
  push(`trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/**
 * Wraps a sheet JPEG blob in an exact-size PDF blob, one page per sheet.
 * Pass `size` when the caller already knows the sheet's pixel dimensions
 * (the print-sheet builder does): decoding the sheet again just to measure
 * it costs memory the result screen may not have.
 */
export async function buildSheetPdf(
  sheet: Blob,
  paper: PaperMm,
  pages = 1,
  size?: { width: number; height: number },
): Promise<Blob> {
  let imageSize = size;
  if (!imageSize) {
    const bitmap = await createImageBitmap(sheet);
    imageSize = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
  }
  const jpeg = new Uint8Array(await sheet.arrayBuffer());
  return new Blob([buildPdfFromJpeg(jpeg, imageSize, paper, pages) as BlobPart], { type: 'application/pdf' });
}

import { printSheetLayout, type PrintSheetSpec } from '@accurova/image-engine';

/**
 * Printing on the Canon SELPHY (AirPrint over Wi-Fi). A web page cannot print
 * silently: window.print() opens the iOS print sheet, where someone picks the
 * printer once and taps Print. The page we hand it is a single image already
 * laid out at the paper's exact size, so nothing is scaled or cropped twice.
 */

/** Renders `copies` of the photo side by side at the paper size, with thin cut guides. */
export async function buildPrintSheet(photo: Blob, spec: PrintSheetSpec): Promise<Blob> {
  const bitmap = await createImageBitmap(photo);
  const layout = printSheetLayout({ width: bitmap.width, height: bitmap.height }, spec);
  const canvas = document.createElement('canvas');
  canvas.width = layout.sheet.width;
  canvas.height = layout.sheet.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  for (const slot of layout.slots) ctx.drawImage(bitmap, slot.x, slot.y, slot.width, slot.height);
  bitmap.close();

  // Cut guides: short ticks at the top and bottom edges only, so a slightly
  // off-centre cut never leaves a visible line on the strip itself.
  ctx.strokeStyle = '#9a9a9a';
  ctx.lineWidth = Math.max(1, Math.round(spec.dpi / 150));
  const tick = Math.round((spec.safeMarginMm / 25.4) * spec.dpi);
  for (const x of layout.cutLines) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, tick);
    ctx.moveTo(x, canvas.height - tick);
    ctx.lineTo(x, canvas.height);
    ctx.stroke();
  }

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The print sheet could not be encoded'))), 'image/jpeg', 0.95),
  );
  canvas.width = 0;
  canvas.height = 0;
  return blob;
}

const STYLE_ID = 'photobooth-print-style';
const ROOT_ID = 'photobooth-print-root';

/** Opens the system print dialog with `sheets` copies of `sheet`, one per page of the given paper size. */
export async function printImage(sheet: Blob, paper: { widthMm: number; heightMm: number }, sheets = 1): Promise<void> {
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = `
    #${ROOT_ID} { display: none; }
    @media print {
      @page { size: ${paper.widthMm}mm ${paper.heightMm}mm; margin: 0; }
      html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
      body > *:not(#${ROOT_ID}) { display: none !important; }
      #${ROOT_ID} { display: block !important; }
      #${ROOT_ID} img { display: block; width: ${paper.widthMm}mm; height: ${paper.heightMm}mm; object-fit: contain; break-after: page; page-break-after: always; }
      #${ROOT_ID} img:last-child { break-after: auto; page-break-after: auto; }
    }`;

  document.getElementById(ROOT_ID)?.remove();
  const root = document.createElement('div');
  root.id = ROOT_ID;
  const url = URL.createObjectURL(sheet);
  const pages = Array.from({ length: Math.max(1, Math.min(20, Math.round(sheets))) }, () => {
    const img = document.createElement('img');
    img.src = url;
    root.appendChild(img);
    return img;
  });
  document.body.appendChild(root);
  try {
    await Promise.all(pages.map((img) => img.decode()));
    window.print();
  } finally {
    // Safari's print() returns once the sheet is dismissed; keep the image a moment longer to be safe.
    setTimeout(() => {
      root.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
  }
}

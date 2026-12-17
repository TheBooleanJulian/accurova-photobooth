/**
 * Sharing the finished photo through the system share sheet (Web Share API
 * with files): on iPadOS that offers AirDrop, Save Image (to Photos) and
 * Messages. Guarded with canShare so unsupported browsers simply never see
 * the button.
 */

export type ShareOutcome = 'shared' | 'cancelled' | 'unsupported' | 'failed';

type ShareNavigator = Pick<Navigator, 'share' | 'canShare'>;

function photoFile(blob: Blob, filename: string): File {
  return new File([blob], filename, { type: blob.type || 'image/jpeg' });
}

/** Can this browser share a JPEG file through the system share sheet? */
export function shareFilesSupported(nav: ShareNavigator = navigator): boolean {
  try {
    if (typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return false;
    return nav.canShare({ files: [photoFile(new Blob(['x'], { type: 'image/jpeg' }), 'photo.jpg')] });
  } catch {
    return false;
  }
}

/** Opens the share sheet for `blob`. Never throws; the outcome says what happened. */
export async function sharePhoto(
  blob: Blob,
  filename = 'photobooth-photo.jpg',
  nav: ShareNavigator = navigator,
): Promise<ShareOutcome> {
  const file = photoFile(blob, filename);
  if (typeof nav.share !== 'function') return 'unsupported';
  if (typeof nav.canShare === 'function' && !nav.canShare({ files: [file] })) return 'unsupported';
  try {
    await nav.share({ files: [file] });
    return 'shared';
  } catch (error) {
    return error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'failed';
  }
}

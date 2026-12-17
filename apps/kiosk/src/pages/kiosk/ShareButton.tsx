import { useMemo, useState } from 'react';
import type { Translate } from '../../features/i18n/strings';
import { shareFilesSupported, sharePhoto } from '../../features/share/sharePhoto';
import { KioskButton } from './ui';

/**
 * Share / AirDrop for a finished photo. Renders nothing where the browser
 * cannot share files, and nothing until the photo blob is in hand (the
 * share sheet must open inside the tap, with the file ready).
 */
export function ShareButton({
  blob,
  t,
  filename = 'photobooth-photo.jpg',
}: {
  blob: Blob | null;
  t: Translate;
  filename?: string;
}) {
  const supported = useMemo(() => typeof navigator !== 'undefined' && shareFilesSupported(), []);
  const [failed, setFailed] = useState(false);
  if (!supported || !blob) return null;
  return (
    <div className="flex flex-col items-center gap-2">
      <KioskButton
        variant="secondary"
        onClick={() => {
          setFailed(false);
          void sharePhoto(blob, filename).then((outcome) => setFailed(outcome === 'failed' || outcome === 'unsupported'));
        }}
      >
        {t('share.button')}
      </KioskButton>
      {failed && <p className="text-base opacity-80">{t('share.failed')}</p>}
    </div>
  );
}

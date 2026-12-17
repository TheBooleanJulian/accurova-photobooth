import type { TemplateConfig } from '@accurova/template-engine';
import { useState } from 'react';
import type { Translate } from '../../features/i18n/strings';
import { usePrint } from '../../features/print/usePrint';
import { KioskButton } from './ui';

const MAX_SHEETS = 10;

/**
 * Staff print control: how many sheets (default 1 = two strips), then Print.
 * Renders nothing when this frame cannot be printed.
 */
export function PrintControl({
  template,
  frameId,
  t,
  photo,
}: {
  template: TemplateConfig;
  frameId: string | null | undefined;
  t: Translate;
  photo: Blob | (() => Promise<Blob>);
}) {
  const printer = usePrint(template, frameId);
  const [sheets, setSheets] = useState(1);
  if (!printer.available) return null;
  const perSheet = template.print?.copies ?? 2;
  const step = (delta: number) => setSheets((n) => Math.min(MAX_SHEETS, Math.max(1, n + delta)));
  const stepper = 'grid size-12 place-items-center rounded-full border-2 border-[var(--k-primary)] text-2xl text-[var(--k-primary)] disabled:opacity-30';
  // Stacked (stepper row, then Print) so the control fits the narrow
  // Recent-photos column as well as the full-width result screen.
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex items-center gap-3">
        <button type="button" className={stepper} onClick={() => step(-1)} disabled={sheets <= 1} aria-label="−">
          −
        </button>
        <span className="min-w-28 text-center text-lg" aria-live="polite">
          {t('print.sheets', { n: sheets, strips: sheets * perSheet })}
        </span>
        <button type="button" className={stepper} onClick={() => step(1)} disabled={sheets >= MAX_SHEETS} aria-label="+">
          +
        </button>
      </div>
      <KioskButton variant="secondary" disabled={printer.busy} onClick={() => void printer.print(photo, sheets)}>
        {printer.busy ? t('print.preparing') : t('print.button')}
      </KioskButton>
      {printer.failed && <p className="text-lg opacity-80">{t('print.failed')}</p>}
    </div>
  );
}

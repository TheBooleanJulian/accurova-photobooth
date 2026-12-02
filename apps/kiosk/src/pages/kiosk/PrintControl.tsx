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
  const stepper = 'grid size-14 place-items-center rounded-full border-2 border-[var(--k-primary)] text-3xl text-[var(--k-primary)] disabled:opacity-30';
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-center gap-4">
        <button type="button" className={stepper} onClick={() => step(-1)} disabled={sheets <= 1} aria-label="−">
          −
        </button>
        <span className="min-w-40 text-center text-xl" aria-live="polite">
          {t('print.sheets', { n: sheets, strips: sheets * perSheet })}
        </span>
        <button type="button" className={stepper} onClick={() => step(1)} disabled={sheets >= MAX_SHEETS} aria-label="+">
          +
        </button>
        <KioskButton variant="secondary" disabled={printer.busy} onClick={() => void printer.print(photo, sheets)}>
          {printer.busy ? t('print.preparing') : t('print.button')}
        </KioskButton>
      </div>
      {printer.failed && <p className="text-lg opacity-80">{t('print.failed')}</p>}
    </div>
  );
}

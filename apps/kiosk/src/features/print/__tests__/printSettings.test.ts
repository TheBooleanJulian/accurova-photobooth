import { describe, expect, it } from 'vitest';
import type { TemplateConfig } from '@accurova/template-engine';
import { printSettings } from '../usePrint';

/** Minimal template carrying only the fields printSettings reads. */
function templateWith(print: TemplateConfig['print']): TemplateConfig {
  return { print } as TemplateConfig;
}

const basePrint = {
  enabled: true,
  paper: { widthMm: 100, heightMm: 148 },
  dpi: 300,
  copies: 2,
  safeMarginMm: 2,
};

describe('printSettings (which frames may print)', () => {
  it('allows the strip frame listed in print.frames', () => {
    const template = templateWith({ ...basePrint, frames: ['lrdt-strip-frame', 'lrdt-standard-frame'] });
    expect(printSettings(template, 'lrdt-strip-frame')).not.toBeNull();
  });

  it('allows the standard frame once it is listed (regression: result screen hid Print)', () => {
    const template = templateWith({ ...basePrint, frames: ['lrdt-strip-frame', 'lrdt-standard-frame'] });
    expect(printSettings(template, 'lrdt-standard-frame')).not.toBeNull();
  });

  it('refuses a frame missing from print.frames', () => {
    const template = templateWith({ ...basePrint, frames: ['lrdt-strip-frame'] });
    expect(printSettings(template, 'lrdt-standard-frame')).toBeNull();
  });

  it('refuses a null frameId when print.frames is set (callers fall back to the default frame)', () => {
    const template = templateWith({ ...basePrint, frames: ['lrdt-strip-frame'] });
    expect(printSettings(template, null)).toBeNull();
    expect(printSettings(template, undefined)).toBeNull();
  });

  it('allows any frame when print.frames is absent', () => {
    const template = templateWith({ ...basePrint });
    expect(printSettings(template, 'anything')).not.toBeNull();
    expect(printSettings(template, null)).not.toBeNull();
  });

  it('refuses everything when printing is disabled or unconfigured', () => {
    expect(printSettings(templateWith({ ...basePrint, enabled: false }), 'lrdt-strip-frame')).toBeNull();
    expect(printSettings(templateWith(undefined), 'lrdt-strip-frame')).toBeNull();
  });
});

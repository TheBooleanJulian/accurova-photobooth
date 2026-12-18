import type { TemplateConfig } from '@accurova/template-engine';
import { describe, expect, it, vi } from 'vitest';
import { createAssetCache, templateAssetPaths } from '../assetCache';

const template = {
  branding: { logo: 'branding/logo.svg' },
  sponsors: [{ asset: 'sponsors/a.svg' }, { asset: 'sponsors/b.png' }],
  backgrounds: [
    { image: 'backgrounds/one.jpg', thumbnail: 'backgrounds/one-thumb.jpg' },
    { image: 'backgrounds/two.jpg', thumbnail: 'backgrounds/two-thumb.jpg' },
  ],
  frames: [
    {
      asset: 'frames/standard.svg',
      sponsorSlots: [{ asset: 'sponsors/a.svg' }, { asset: 'branding/logo.svg' }],
    },
    { asset: 'frames/strip.svg', sponsorSlots: [] },
  ],
} as unknown as TemplateConfig;

describe('templateAssetPaths', () => {
  it('collects every referenced asset exactly once', () => {
    expect(templateAssetPaths(template).sort()).toEqual(
      [
        'backgrounds/one-thumb.jpg',
        'backgrounds/one.jpg',
        'backgrounds/two-thumb.jpg',
        'backgrounds/two.jpg',
        'branding/logo.svg',
        'frames/standard.svg',
        'frames/strip.svg',
        'sponsors/a.svg',
        'sponsors/b.png',
      ].sort(),
    );
  });
});

describe('createAssetCache', () => {
  it('resolves preloaded assets to blob URLs and leaves others untouched', async () => {
    const cache = createAssetCache({
      fetchBlob: vi.fn(async () => new Blob(['x'])),
      createObjectUrl: vi.fn((blob: Blob) => `blob:fake-${blob.size}`),
      revokeObjectUrl: vi.fn(),
    });
    await cache.preload(['/templates/t/backgrounds/one.jpg', '/templates/t/backgrounds/one.jpg']);
    expect(cache.resolve('/templates/t/backgrounds/one.jpg')).toBe('blob:fake-1');
    expect(cache.resolve('/templates/t/backgrounds/other.jpg')).toBe('/templates/t/backgrounds/other.jpg');
  });

  it('keeps the network URL when a preload fails, and never rejects', async () => {
    const cache = createAssetCache({
      fetchBlob: vi.fn(async () => {
        throw new Error('hotspot dropped');
      }),
      createObjectUrl: vi.fn(() => 'blob:never'),
      revokeObjectUrl: vi.fn(),
    });
    await expect(cache.preload(['/templates/t/frames/standard.svg'])).resolves.toBeUndefined();
    expect(cache.resolve('/templates/t/frames/standard.svg')).toBe('/templates/t/frames/standard.svg');
  });

  it('revokes blob URLs on clear', async () => {
    const revokeObjectUrl = vi.fn();
    const cache = createAssetCache({
      fetchBlob: vi.fn(async () => new Blob(['x'])),
      createObjectUrl: vi.fn(() => 'blob:fake'),
      revokeObjectUrl,
    });
    await cache.preload(['/a.jpg']);
    cache.clear();
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:fake');
    expect(cache.resolve('/a.jpg')).toBe('/a.jpg');
  });
});

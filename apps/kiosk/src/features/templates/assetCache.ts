import type { TemplateConfig } from '@accurova/template-engine';

/**
 * Template asset cache: every artwork file a booth needs, fetched once at
 * load and held as blob URLs for the rest of the session.
 *
 * Compose loads background artwork at render time; on a shaky venue hotspot
 * that fetch can fail mid-flow and take the photo down with it. Preloading
 * at booth start (while the connection demonstrably works — the template
 * itself just loaded) makes every later asset load a local blob read.
 * Assets that fail to preload keep their network URL, so a single missing
 * file degrades to the old behaviour instead of stopping the booth.
 */

/** Every asset path a template references: frames, slots, backgrounds, branding. */
export function templateAssetPaths(template: TemplateConfig): string[] {
  const paths = new Set<string>();
  paths.add(template.branding.logo);
  for (const sponsor of template.sponsors) paths.add(sponsor.asset);
  for (const background of template.backgrounds) {
    paths.add(background.image);
    paths.add(background.thumbnail);
  }
  for (const frame of template.frames) {
    paths.add(frame.asset);
    for (const slot of frame.sponsorSlots) paths.add(slot.asset);
  }
  return [...paths];
}

export interface AssetCacheDeps {
  fetchBlob?: (url: string) => Promise<Blob>;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
}

export interface AssetCache {
  /** Fetches each URL into a blob URL; failures keep the network URL. Never rejects. */
  preload(urls: string[]): Promise<void>;
  /** The blob URL for a preloaded asset, else the URL unchanged. */
  resolve(url: string): string;
  /** Releases every blob URL (booth teardown / template switch). */
  clear(): void;
}

export function createAssetCache(deps: AssetCacheDeps = {}): AssetCache {
  const fetchBlob =
    deps.fetchBlob ??
    (async (url: string) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url} responded ${response.status}`);
      return response.blob();
    });
  const createObjectUrl = deps.createObjectUrl ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeObjectUrl = deps.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));
  const cached = new Map<string, string>();

  return {
    async preload(urls) {
      await Promise.all(
        [...new Set(urls)].map(async (url) => {
          if (cached.has(url)) return;
          try {
            cached.set(url, createObjectUrl(await fetchBlob(url)));
          } catch {
            // Keep the network URL: the asset may still load when needed.
          }
        }),
      );
    },
    resolve(url) {
      return cached.get(url) ?? url;
    },
    clear() {
      for (const objectUrl of cached.values()) revokeObjectUrl(objectUrl);
      cached.clear();
    },
  };
}

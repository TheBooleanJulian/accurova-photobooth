/**
 * Build identity, injected by Vite `define` (see vite.config.ts): the kiosk
 * package version and the short commit the bundle was built from. Shown on
 * the welcome screen so support can identify the running build at a glance.
 */
declare const __APP_VERSION__: string;
declare const __BUILD_COMMIT__: string;

export const APP_VERSION = __APP_VERSION__;
export const BUILD_COMMIT = __BUILD_COMMIT__;
export const APP_VERSION_LABEL = `v${APP_VERSION} · ${BUILD_COMMIT}`;

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './app/App';
import { markUpdatePending } from './features/kiosk/swUpdate';
import './index.css';

// Service worker: precaches the app shell + templates so the booth boots
// and runs fully offline after one online load. Updates are deferred
// (see features/kiosk/swUpdate): a new build activates only at the
// welcome screen, never mid-guest. IndexedDB (vault/queue/session) is
// untouched by SW updates.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void import('virtual:pwa-register')
    .then(({ registerSW }) => {
      const updateSW = registerSW({
        immediate: true,
        onNeedRefresh() {
          markUpdatePending(() => void updateSW(true));
        },
      });
    })
    .catch(() => undefined);
}

// Ask the browser to keep our storage (vault, queue, caches) instead of
// evicting it under storage pressure. Best effort; the booth works either way.
if (navigator.storage?.persist) {
  void navigator.storage.persist().catch(() => undefined);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

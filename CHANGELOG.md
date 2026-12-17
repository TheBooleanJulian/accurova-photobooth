# Changelog

## Unreleased

### Added
- Offline printing: the result screen and Print button now appear as soon as
  the photograph is composed, with no network needed. The finished photo is
  persisted in IndexedDB and its delivery is queued (retry with backoff,
  drains on reconnect, on start, and on a timer); the QR code swaps in when
  the upload lands. SELPHY Direct mode and venue-WiFi outages no longer block
  printing.
- Recent photos reprint from the photo stored on the kiosk, so reprints work
  offline; the Print control now sits beside the QR code.
- The service worker precaches the app shell and all template assets and
  cache-firsts the MediaPipe WASM/model CDN files, so segmentation and the
  whole booth run offline after one online warm-up session.

### Changed
- I'm 18 Trading joins the sponsor lockup (official mark from 18trading.com
  with its name set beside it).
- The template now names the experience: "Peranakan Heritage Tour" appears
  under the Little Red Dot Tours branding on the welcome screen and on both
  print frames.
- Sponsor logos are now legible at print size: both frames carry cream-chip
  lockups (each logo prints at least 6mm tall on 4R), the
  standard frame's photo window is slightly shorter to fund the footer, the
  SOFLLE roundel is replaced by a horizontal wordmark, and the welcome
  screen shows the same chips at readable size.
- Delivery Worker keeps a publicity copy of every final photo under `publicity/`
  for Accurova and Little Red Dot Tours; the visitor's link still expires after
  24 hours. The booth notice and download page say so and give the removal
  contact. `scripts/publicity-key.mjs` finds a copy from a download link.

## 0.1.0 — 2026-11-11

### Added
- Monorepo foundation (M0): kiosk PWA, template engine, shared types, FastAPI skeleton.
- `little-red-dot-tours` starter template with placeholder artwork.
- Camera subsystem and `/admin/diagnostics` page (M1, pending hardware validation).
- 155 frontend unit tests (simulated cameras, transport and canvas) and 55 API tests, plus one end-to-end browser test.
- Cloudflare Workers deployment config, security headers, GitHub Actions CI, API Dockerfile.
- Delivery backend: sessions, final-image upload with JPEG validation, hashed expiring
  download tokens, retention cleanup, rate limiting, admin token; local and R2 storage adapters.
- Processing backend: capture upload, idempotent segmentation jobs (retry, stall timeout,
  EXIF rotation, subject bounds), provider interface with mock and HTTP adapters.
- Kiosk: typed API client and the visitor download page `/d/<token>`.
- Image engine (`packages/image-engine`): subject placement, compositing, single JPEG export.
- Frame engine: SVG/PNG adapters, safety and geometry validation, sponsor slots, last-good fallback.
- `/admin/compose` preview of the final image for every background and frame.
- Visitor kiosk at `/kiosk/<template>`: the complete flow from welcome to QR result and
  automatic reset, driven by the session machine and pipeline.
- Captures may be uploaded as JPEG or PNG (stills from ImageCapture); results stay JPEG.
- End-to-end browser test of the visitor flow (`tests/e2e/kiosk_flow.py`), run in CI.
- Supabase stores for sessions and jobs, so the API can run stateless (with R2).
- Kiosk session infrastructure: state machine, persistent store with resume rules, wake lock,
  idle timer, delivery QR, and the capture-to-delivery pipeline orchestrator.
- `docs/PRIVACY.md`.
- Diagnostics: one-tap full test of both cameras and a QR hand-off of the results to a phone
  (`/admin/report`), for tablets that are signed in to nothing.
- GitHub Actions workflow that builds, smoke-tests and publishes the API image to GHCR.
- `infra/`: Supabase schema, R2 lifecycle rule and setup notes; `docker-compose.yml`.
- Architecture, deployment, API reference, camera, template and testing docs; three ADRs; review of the master prompt.

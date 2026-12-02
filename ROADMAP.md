# Roadmap

Legend: ✅ done · 🟡 built, awaiting validation · ⬜ not started

## M0 — Foundation ✅
- ✅ Repository inspected (it was empty; nothing to preserve)
- ✅ npm-workspaces monorepo: `apps/kiosk`, `packages/*`, `services/api`, `templates/`
- ✅ Template schema + runtime registry (`packages/template-engine`)
- ✅ `little-red-dot-tours` template: config, EN + zh-CN locales, 6 placeholder
  backgrounds, placeholder frame, sponsor and logo placeholders
- ✅ FastAPI skeleton: health + read-only template endpoints
- ✅ Infra: Cloudflare Workers config (`wrangler.jsonc`), GitHub Actions CI, API Dockerfile, `docs/DEPLOYMENT.md`

## M1 — Camera proof of concept 🟡
- ✅ Camera subsystem: manager, ImageCapture / stream / native providers, simulated provider
- ✅ Runtime capability detection, provider selection with admin override
- ✅ Diagnostics page: stream probe, capture tests, original download, JSON report
- ✅ Verified in desktop Chrome with a fake camera device (not real hardware)
- ✅ **Validated on the booth iPad mini in Safari (2026-12-01)**: ImageCapture works; front
  camera 2052×2736 (acceptable, above the 2000 px minimum), rear 3024×4032 (preferred).
  The iPad Pro 10.5" (2017) was dropped as the booth device.
- ✅ Capture strategy: ImageCapture stills, falling back to a stream frame when the still is
  smaller than the stream (seen after the tab was hidden and shown) or not JPEG/PNG
- ⬜ Test the iPad mini's non-Ultra-Wide "Front Camera" (the full test now covers every listed camera); prefer it if it streams larger
- ⬜ Home Screen (installed) run on the iPad mini

### Answered: the open question
The front camera reaches the 2000 px minimum (2052×2736) but not the 3000 px
preferred size through Safari. The system camera reaches 3024×4032, but it needs a
person to take and confirm the photo, so it cannot run unattended.

## M2 — Capture workflow 🟡
- ✅ Session state machine, persistent session store (Zustand + IndexedDB), resume-after-reload rules
- ✅ Wake Lock controller, idle timer for abandoned sessions
- ✅ Screens: preview, positioning guide, countdown, capture, review/retake
- ⬜ Check the preview orientation and subject size on the real iPad

## M3 — Segmentation ⬜
- ✅ Built early (backend): capture upload, idempotent segmentation jobs with
  retry and stall timeout, provider interface with `mock` and generic `http` adapters
- ⬜ Real model behind the `http` contract (needs a GPU provider), mask edge refinement
- ⬜ Local MediaPipe preview checks in the kiosk
- ⬜ Choose GPU provider and API host (ADR needed)

## M4 — Background compositing 🟡
- ✅ Image engine: placement from composition metadata, cover crop, contact shadow, single JPEG export
- ✅ Background library (enabled, ordered, safe fallback) and `/admin/compose` preview tool
- ✅ Visitor background selection screen
- ⬜ Colour matching

## M5 — Frame engine 🟡
- ✅ SVG and PNG adapters, sponsor slots, frame baked into the exported JPEG
- ✅ Validation: unsafe SVG refused, PNG transparency, geometry, photo-window transparency
- ✅ Last-good fallback when a replacement frame fails
- 🟡 Client logo in (vector trace of their JPG, `branding/lrdt-logo.svg`, also in the frame header); border, pattern and tagline text still placeholder; swap in their original vector logo if they have one
- ⬜ Admin upload and activation UI (M7)

## M6 — Visitor application ⬜
Full kiosk flow, EN/中文, QR code + download page, auto reset.
- ✅ Built early: sessions, final-image upload, expiring download tokens,
  retention cleanup, rate limiting, local + R2 storage adapters, typed API
  client, visitor download page `/d/<token>` (EN/中文, save and share)
- ✅ API container published to GHCR by GitHub Actions
- ✅ Supabase adapter (stateless API option), processing pipeline orchestrator, delivery QR
- ✅ Visitor screens: welcome (EN/中文), instructions, camera, review, backdrop, processing,
  QR result, completion and auto-reset; wake lock and idle reset wired in
- ✅ End-to-end test of the whole visitor flow in CI (fake camera, mock segmenter)
- ⬜ Supabase and R2 verified against real services

## Printing 🟡 (needed for the actual event)
- ✅ Print sheet: the 1:3 strip twice, side by side, on one SELPHY postcard (100 × 148 mm,
  1181 × 1748 px at 300 dpi), 2 mm safe margin for the borderless trim, cut ticks on the
  centre line; cut by hand into two strips
- ✅ Print button on the result screen and in Recent photos (strip frame only; `print` in template.json)
- ✅ Printing goes through AirPrint: the iOS print sheet opens and someone taps Print
  (a web page cannot print silently; the SELPHY's USB-C is for computers, not iPads)
- ⬜ Test on the SELPHY: printer and iPad on the same 2.4 GHz Wi-Fi; check the trim and the cut position
- ⬜ Decide who taps Print (staff or visitor) and whether to limit prints per session

## M7 — Administration ⬜
Admin authentication, frame/background/sponsor management, lighting
calibration, health, kiosk reset.

## M8 — Deployment and validation ⬜
Hosting, retention jobs, PDPA review, physical reliability testing.

## Documentation still to write (with their milestones)
CAMERA_SETUP (M2), SEGMENTATION + IMAGE_PROCESSING (M3), BRAND_ASSET_GUIDE (M5),
DATABASE_SCHEMA (M6). DEPLOYMENT exists and grows with each milestone.

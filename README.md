<p align="center"><img src=".github/assets/hero.png" alt="Accurova Photobooth: Self-service AI photo-booth platform: camera capture, background compositing, branded frames and QR delivery, with per-client templates" width="100%"></p>

# Accurova Photobooth

A reusable, self-service AI photo-booth platform. The core handles camera
capture, segmentation, background compositing, branded frames and QR delivery;
**templates** define the client, backgrounds, frame, sponsors and copy.
Little Red Dot Tours is the first template, not the application's identity.

<!-- tbj:badges:start · managed by thebooleanjulian-brand — edits inside are overwritten -->
[![License](https://img.shields.io/badge/license-AGPLv3%20%2F%20Commercial-00E5FF)](LICENSE)
[![thebooleanjulian.dev](https://img.shields.io/badge/by-thebooleanjulian.dev-05060D)](https://thebooleanjulian.dev)
[![Accurova](https://img.shields.io/badge/part%20of-Accurova-00E5FF)](https://accurova.com)
<!-- tbj:badges:end -->

**Status: M0 (foundation) and M1 (camera proof of concept) are built, and M1 was
validated on the booth iPad mini (2026-12-01).** See [ROADMAP.md](ROADMAP.md).

## Screenshots

Shown with a demo template.

![Kiosk welcome screen with language choice and the Start button](docs/screenshots/welcome.png)

![Get ready screen showing visitors where to stand](docs/screenshots/get-ready.png)

## Quick start

```bash
npm install
npm run dev          # http://localhost:5173
npm test             # unit tests (simulated cameras)
npm run build        # type-check + production build to apps/kiosk/dist
```

| Route | What it is |
| --- | --- |
| `/` | Operator start page |
| `/admin/diagnostics` | Camera diagnostics (M1) |
| `/admin/report#…` | Diagnostics results opened on a phone from the QR code |
| `/admin/compose` | Preview of the final image: background, stand-in visitor, frame |
| `/d/<token>` | Visitor download page |
| `/kiosk/little-red-dot-tours` | The visitor kiosk (needs the API for processing) |

API (templates, sessions, delivery; the kiosk does not call it yet):

```bash
cd services/api
pip install -r requirements.txt
uvicorn app.main:app --reload
python -m pytest
```

## Testing the camera on a tablet

Browsers only expose cameras over HTTPS. Two ways:

1. **Deploy** to Cloudflare Workers. `wrangler.jsonc` is ready; see
   [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Then open `/admin/diagnostics` on the tablet.
2. **Same Wi-Fi:** `npm run dev:lan`, then open `https://<your-computer-ip>:5173/admin/diagnostics`
   and accept the self-signed certificate warning.

Then follow the protocol in [docs/CAMERA_COMPATIBILITY.md](docs/CAMERA_COMPATIBILITY.md)
and use **Download report** to save the results.

## Layout

```
apps/kiosk/              React + Vite PWA (visitor kiosk and admin tools)
  src/features/camera/   Device-agnostic camera subsystem
packages/template-engine Template schema (zod) and runtime registry
packages/image-engine    Placement maths and canvas compositor
packages/shared-types    Contracts shared by kiosk and API
services/api/            FastAPI service
templates/               One folder per client; loaded at runtime
docs/                    Architecture, camera notes, ADRs
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Camera architecture](docs/CAMERA_ARCHITECTURE.md) and [compatibility log](docs/CAMERA_COMPATIBILITY.md)
- [Compositing](docs/COMPOSITING.md) and [frame system](docs/FRAME_SYSTEM.md)
- [Template development](docs/TEMPLATE_DEVELOPMENT.md)
- [Testing](docs/TESTING.md)
- [Privacy](docs/PRIVACY.md)
- [Deployment](docs/DEPLOYMENT.md) and [infrastructure setup](infra/README.md)
- [API reference](docs/API_REFERENCE.md)
- [Review of the master prompt](docs/PROMPT_REVIEW.md)
- [Decisions](docs/decisions/)

## Stack

- **Kiosk** (`apps/kiosk`): React + TypeScript + Vite PWA, run full-screen on the booth iPad; Vitest for tests.
- **Delivery** (`worker/`): Cloudflare Worker with an R2 bucket for finished photos and QR download links.
- **API** (`services/api`): Python, FastAPI + Pydantic, Pillow for compositing, S3-compatible storage via boto3.
- npm workspaces (`apps/*`, `packages/*`), Node 20+.

<!-- tbj:license:start · managed by tbj-brand — edits inside are overwritten -->
## License

This project is dual licensed.

- **Community Edition** — [GNU Affero General Public License v3 (AGPLv3)](LICENSE). Free to use, modify, and self-host. If you distribute a modified version or run it as a network service, you must make the corresponding source available.
- **Commercial License** — for organisations that want to embed, modify, or distribute this software without AGPLv3's obligations. See [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md).
<!-- tbj:license:end -->

<!-- tbj:footer:start · managed by thebooleanjulian-brand — edits inside are overwritten -->
---

<div align="center">
<sub>An <a href="https://accurova.com">Accurova</a> tool · Built by <a href="https://github.com/TheBooleanJulian">@TheBooleanJulian</a> · <a href="https://thebooleanjulian.dev">thebooleanjulian.dev</a></sub>
</div>
<!-- tbj:footer:end -->

# Handover

Manual steps waiting on Julian. Tick them off here when done.

## Open

- [ ] **Put `/admin` behind Cloudflare Access.** `/admin` (diagnostics, composite
  preview, the photo bucket link) is open to anyone with the URL. The bucket link
  itself still needs a Cloudflare sign-in. Steps (also in
  [docs/DEPLOYMENT.md §5](docs/DEPLOYMENT.md#5-protecting-the-admin-pages)):
  1. Open [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) on the Accurova
     account. If asked, pick a team name and the Free plan.
  2. Access → Applications → Add an application → Self-hosted.
  3. Application domain: `photobooth.accurova.com`, path `admin*`.
  4. Policy: Allow, Include → Emails → `juliancheung@accurova.com`.
  5. Login method: One-time PIN (the default).
  6. Check: open <https://photobooth.accurova.com/admin> in a private window. It
     should ask for an email code. Visitors' `/kiosk/*` and `/d/*` pages stay open.
- [ ] **Add booth signage** with the same publicity notice as the welcome screen
  (see [docs/PRIVACY.md](docs/PRIVACY.md#publicity-use-since-2026-12-08)).

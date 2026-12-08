# Privacy

How the system handles personal data **as built today**, and what remains to
be done before a public deployment. This is an engineering description to
support a PDPA review, not legal advice.

## What is personal data here

A photograph of an identifiable visitor is personal data under Singapore's
PDPA. Nothing else about a visitor is collected: no name, contact, account,
device identifier or location. Session records hold a random id, the template
id, timestamps, image dimensions and a hash of the download token.

## Where a photograph exists, and for how long

| Item | Where | Deleted |
| --- | --- | --- |
| Capture, on the tablet | Browser memory and IndexedDB (to survive a reload) | On retake, on session reset, and whenever the kiosk returns to the welcome screen |
| Original capture, on the server | Object storage, `captures/<session>.jpg` | Immediately after successful segmentation (unless `PHOTOBOOTH_RETAIN_ORIGINALS=true`); otherwise on retake, on delivery, or at session expiry (30 min) |
| Segmented foreground | Object storage, `foregrounds/<job>.png` | When the final photo is delivered, on retake, or at session expiry |
| Final photograph | Object storage, `results/<session>.jpg` | 24 hours after delivery (`PHOTOBOOTH_LINK_EXPIRY_HOURS`), by the retention job; R2 lifecycle rule at 2 days as a backstop |
| Publicity copy of the final photograph | R2, `publicity/<Singapore date>/<key>.jpg` (Worker delivery path only) | Kept for Accurova and Little Red Dot Tours publicity until a removal request; not covered by the `results/` lifecycle rule |
| Session and job records | Database | With the final photograph, at expiry |
| Diagnostics report | Inside a QR link, decoded on the operator's phone | Never stored or uploaded |

Retention only happens if the cleanup job runs: schedule `python -m app.retention`
(or `POST /api/admin/cleanup`) every 15 minutes, and add the R2 lifecycle rule.

## Publicity use (since 2026-12-08)

The booth's welcome screen, shown before any photo is taken, tells visitors
that using the booth means agreeing that Accurova and Little Red Dot Tours may
keep their photo and use it in publicity, and gives the removal contact
(juliancheung@accurova.com). The download page repeats this. Using the booth
is the consent; there is no separate opt-in. Each publicity copy records
`createdAt` and `noticeVersion` (the date of the notice wording it was taken
under) in its R2 metadata. Change `NOTICE_VERSION` in `worker/index.js`
whenever the notice wording changes.

**Removal request:** ask the visitor for their download link (or the photo and
the date). Run `node scripts/publicity-key.mjs <link>` to get the file name,
then delete `publicity/<date>/<file>` from the bucket. Without the link, find
it by date and by eye. Reply to confirm it is gone.

## Access controls in place

- Photographs are in private storage; the only way to one is its download
  link, a 256-bit random token. The server stores only the token's hash.
- Wrong, expired and deleted links are indistinguishable.
- Downloads are sent `no-store` and `noindex`.
- Uploads are validated by content, size-limited and rate-limited.
- Session and job ids are random UUIDs; no sequential identifiers are exposed.
- Supabase tables have row level security enabled with no policies, so only
  the API's service role can read them.

## Third parties that would process photographs

| Party | Role | Status |
| --- | --- | --- |
| Cloudflare | Hosts the kiosk site; R2 would store photographs | Site live; R2 not yet connected |
| Supabase | Session metadata only (no images) | Adapter written; not yet connected |
| GPU inference provider | Receives the capture for segmentation | Not chosen |
| API host | Runs the API that handles all images | Not chosen |

Each needs checking for data location and a data-processing agreement. The
segmentation provider matters most: confirm it does not retain or train on
submitted images.

## Outstanding before a public deployment

1. **Notice and consent at the booth.** The welcome screen states the purpose,
   the 24-hour link and the publicity use, and names Accurova and Little Red
   Dot Tours. Add the same wording to signage at the booth.
2. **Children.** Decide and state the rule for minors (for example, a parent
   or guardian starts the session).
3. **Contact for requests.** juliancheung@accurova.com, shown on the booth and
   the download page. A self-service delete button is not built.
4. **Client and sponsor use.** Accurova and Little Red Dot Tours only, under the
   booth notice. Any other party needs its own basis.
5. **Administrator access.** Protect `/admin/*` (see `DEPLOYMENT.md`).
6. **Retention evidence.** Monitor the cleanup job and alert if it stops.
7. **Breach response.** Decide who assesses and notifies under the PDPA's
   data-breach obligation.
8. **Transfer outside Singapore.** Record where each provider stores and
   processes data.

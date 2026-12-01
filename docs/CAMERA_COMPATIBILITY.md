# Camera compatibility log

Only measured results go in the tables below. Expectations are marked as such.

## What is known before testing

- Safari added the ImageCapture API in **18.4** (per caniuse / MDN data, checked 2026-11-11).
- The booth device is an **iPad mini** (since 2026-12-02; it replaced the iPad Pro
  10.5" (2017), which could not get past iPadOS 17 and so had no ImageCapture).
- Browsers usually expose less than sensor resolution through a video stream.
  On the iPad mini the front Ultra Wide camera is capped at 2736×2052 in Safari,
  while the system camera (native capture) produced 3024×4032.

## Test protocol (about 10 minutes)

On the tablet, open `/admin/diagnostics` over HTTPS in Safari, in the
orientation the booth will use (portrait).

**Quick version:** tap **Run full test**, allow the camera, wait about 20
seconds, then scan the QR code with a phone. The phone opens the results with
a Copy button. The tablet needs no account and nothing is uploaded: the
results travel inside the link (`/admin/report#…`). The steps below are the
manual, more detailed version.

1. Tap **Start camera** with Facing = Front and the largest size. Allow the camera.
2. Note "Track settings" and "Frame as displayed".
3. Tap **Probe all sizes** and wait for the table.
4. Tap **Capture** for *Stream frame*. If *ImageCapture* is available, capture that too.
5. Tap **Capture** for *Native camera*, take the photo, confirm it.
6. Tap **Download original** on each capture and check sharpness at 100% on a computer.
7. Switch Facing to **Rear** and repeat steps 1–4.
8. Lock and unlock the tablet, and switch apps and back; check the event log
   shows the stream restarting.
9. Add the page to the Home Screen, open it from there, and repeat steps 1 and 4
   (installed mode can behave differently from a Safari tab).
10. Export the results: scan the **QR code** with a phone (key numbers), or use
    **Share report**, **Copy report** or **Download report** for the full detail.

## Results

### Physical hardware

| Date | Device | OS / browser | Mode | Camera | ImageCapture | Stream max (W×H) | Stream capture | Native capture | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-01 | iPad mini (new; exact model not recorded) | UA says iPadOS 18_6, Safari 26.0 (the UA's OS version may be frozen) | Safari tab | Front Ultra Wide (default pick) | Yes | 2736×2052 | 2052×2736 (5.6 MP) JPEG, 112 ms | Not run | Verdict "acceptable" (above the 2000 px minimum, below the 3000 px preferred). ImageCapture gave the same size as the stream, 1189 ms. Probe: requests above 2736×2052 are clamped to it. The plain "Front Camera" (32BD…) was listed but not tested. |
| 2026-12-01 | iPad mini (as above) | as above | Safari tab | Rear | Yes | 4032×3024 | 3024×4032 (12.2 MP) JPEG, 161 ms | Not run | Verdict "preferred". ImageCapture gave 3024×4032 in 851 ms. Probe delivered every size up to 4032×3024. |
| 2026-12-01 | iPad mini (as above) | as above | Safari tab, after hiding and showing the tab | Front Ultra Wide | Yes, but degraded | 2736×2052 | 2052×2736 JPEG, 144 ms | **3024×4032 (12.2 MP), 5689 ms**, camera not recorded | ImageCapture returned **1080×1920 (below minimum)** in 512 ms while the same track still streamed 2052×2736. The track had muted and unmuted, not ended, so the kiosk did not restart it. The kiosk now falls back to a stream frame when a still is smaller than the stream. Native capture needs a person to take and confirm the photo. |
| _pending_ | iPad mini | | Safari tab | **Front Camera** (`32BD…`, not Ultra Wide) | | | | | Pick it in the diagnostics camera list and run the capture tests. If it streams larger than 2736×2052 the kiosk should prefer it. |
| _pending_ | iPad mini | | Home Screen | Front | | | | | |

The iPad Pro 10.5" (2017) is no longer the booth device (decision 2026-12-02). Its one run, on 2026-11-12, selected stream frames because ImageCapture was missing; no report was exported.

### Simulated / non-target (not evidence about the iPad)

| Date | Environment | Result |
| --- | --- | --- |
| 2026-11-11 | Headless Chrome 153, Linux, fake camera device | Stream 3840×2160; ImageCapture still 3840×2160 PNG in 210 ms; stream frame JPEG in 107 ms; native input unsupported; probe delivered each requested size up to 3840×2160. Confirms the page and providers work end to end. |

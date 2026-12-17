"""End-to-end test of the visitor flow in a real browser.

SIMULATED: Chrome's fake camera and the API's mock segmenter. It proves the
screens, session store, pipeline, compositing and delivery work together; it
says nothing about a real camera or a real segmentation model.

Needs a running kiosk (KIOSK_URL) built against a running API with
PHOTOBOOTH_SEGMENTATION_PROVIDER=mock. CHROME_PATH selects the browser binary;
without it Playwright uses the installed Google Chrome channel.

    python tests/e2e/kiosk_flow.py
"""

import os
import re
import sys
import time

from playwright.sync_api import expect, sync_playwright

KIOSK_URL = os.environ.get("KIOSK_URL", "http://localhost:5173")
TEMPLATE = os.environ.get("TEMPLATE_ID", "little-red-dot-tours")
SHOTS = os.environ.get("SCREENSHOT_DIR")


def mark(label: str) -> None:
    print(f"[e2e] {label}", flush=True)
    print(f"::notice::[e2e] {label}", flush=True)


def annotate_error(text: str) -> None:
    # Workflow-command annotations are visible on the run page without logs.
    encoded = text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    print(f"::error::{encoded}", flush=True)


def main() -> int:
    try:
        return run()
    except Exception:
        import traceback

        tb = traceback.format_exc()
        summary = os.environ.get("GITHUB_STEP_SUMMARY")
        if summary:
            with open(summary, "a", encoding="utf-8") as fh:
                fh.write("## e2e failure\n\n```\n")
                fh.write(tb)
                fh.write("\n```\n")
        annotate_error(tb[-3000:])
        post_pr_comment(tb)
        raise


def post_pr_comment(tb: str) -> None:
    """TEMP diagnostic: mirror the failure traceback to the PR (CI logs are hard to reach)."""
    token = os.environ.get("GITHUB_TOKEN")
    event_path = os.environ.get("GITHUB_EVENT_PATH")
    repo = os.environ.get("GITHUB_REPOSITORY")
    if not (token and event_path and repo):
        return
    try:
        import json
        import urllib.request

        with open(event_path, encoding="utf-8") as fh:
            pr = json.load(fh).get("pull_request") or {}
        number = pr.get("number")
        if not number:
            return
        body = "## e2e failure (diagnostic)\n\n```\n" + tb[-6000:] + "\n```"
        req = urllib.request.Request(
            f"https://api.github.com/repos/{repo}/issues/{number}/comments",
            data=json.dumps({"body": body}).encode(),
            headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"},
            method="POST",
        )
        urllib.request.urlopen(req, timeout=20)
    except Exception as exc:  # diagnostics must never mask the real failure
        print(f"[e2e] could not post PR comment: {exc}", flush=True)


def run() -> int:
    with sync_playwright() as p:
        launch = {
            "args": ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--no-sandbox"],
        }
        if os.environ.get("CHROME_PATH"):
            launch["executable_path"] = os.environ["CHROME_PATH"]
        else:
            launch["channel"] = "chrome"
        browser = p.chromium.launch(**launch)
        context = browser.new_context(viewport={"width": 834, "height": 1112}, permissions=["camera"], has_touch=True)
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        shot = lambda name: SHOTS and page.screenshot(path=os.path.join(SHOTS, f"{name}.png"))  # noqa: E731

        def assert_print_in_viewport(label: str) -> None:
            """Print must be on screen without scrolling (iPad mini portrait regression)."""
            button = page.get_by_role("button", name="Print", exact=True)
            expect(button).to_be_visible(timeout=15_000)
            box = button.bounding_box()
            assert box is not None, f"{label}: Print button has no bounding box"
            mark(f"{label}: box={box} viewport={page.viewport_size}")
            height = page.viewport_size["height"]
            assert box["y"] >= 0 and box["y"] + box["height"] <= height + 1, (
                f"{label}: Print button at y={box['y']:.0f}..{box['y'] + box['height']:.0f} "
                f"outside viewport height {height}"
            )

        page.goto(f"{KIOSK_URL}/kiosk/{TEMPLATE}")
        # exact: the complete screen's "Start over" must not match this locator.
        start = page.get_by_role("button", name="Start", exact=True)
        mark("welcome visible")
        expect(start).to_be_visible(timeout=20_000)
        # TBJ habit: the main menu shows the running build's version.
        version = page.get_by_test_id("app-version")
        expect(version).to_be_visible()
        expect(version).to_have_text(re.compile(r"v\d+\.\d+\.\d+ · \S+"))
        shot("1-welcome")

        # Language switch changes the visitor copy.
        page.get_by_role("button", name="中文").click()
        expect(page.get_by_role("button", name="开始")).to_be_visible()
        page.get_by_role("button", name="English").click()

        start.click()
        page.get_by_role("button", name="I'm ready").click()

        # Choose a frame: the two-photo strip is the default.
        expect(page.get_by_text("Choose your photo frame")).to_be_visible(timeout=15_000)
        expect(page.get_by_role("button", name="Photo strip")).to_have_attribute(
            "aria-pressed", "true", timeout=15_000
        )
        page.get_by_role("button", name="Continue").click()

        # Choose a backdrop first (the camera previews it), then survive a Safari-style reload.
        choice = page.get_by_role("button", name="Emerald Hill shophouse row")
        choice.click()
        expect(choice).to_have_attribute("aria-pressed", "true")
        page.wait_for_timeout(500)  # the session is saved to IndexedDB asynchronously
        page.reload()
        expect(choice).to_have_attribute("aria-pressed", "true", timeout=15_000)
        shot("2-background")
        page.get_by_role("button", name="Continue").click()

        take = page.get_by_role("button", name="Take photo")
        expect(take).to_be_enabled(timeout=15_000)
        expect(page.get_by_text("Photo 1 of 2")).to_be_visible()
        shot("3-camera")

        # Shot 1: capture, retake, capture again.
        take.click()
        expect(page.get_by_text("Happy with this photo?")).to_be_visible(timeout=15_000)
        page.get_by_role("button", name="Retake").click()
        expect(take).to_be_enabled(timeout=15_000)
        take.click()
        expect(page.get_by_text("Happy with this photo?")).to_be_visible(timeout=15_000)
        shot("4-review")
        page.get_by_role("button", name="Use this photo").click()

        # Shot 2 of the photo strip gets its own backdrop.
        expect(page.get_by_text("Choose the backdrop for photo 2")).to_be_visible(timeout=15_000)
        page.get_by_role("button", name="Peranakan Place").click()
        page.get_by_role("button", name="Continue").click()
        expect(page.get_by_text("Photo 2 of 2")).to_be_visible(timeout=15_000)
        expect(take).to_be_enabled(timeout=15_000)
        take.click()
        expect(page.get_by_text("Happy with this photo?")).to_be_visible(timeout=15_000)
        page.get_by_role("button", name="Use this photo").click()
        started = time.time()
        expect(page.get_by_text("Scan to download")).to_be_visible(timeout=60_000)
        print(f"processing took {time.time() - started:.1f}s")
        expect(page.locator("main svg path").first).to_be_attached()  # the QR code
        shot("5-result")

        # Print controls render in the DELIVERED state and fit iPad mini
        # portrait viewports without scrolling.
        mark("strip print 834")
        assert_print_in_viewport("strip result 834x1112")
        page.set_viewport_size({"width": 744, "height": 1133})
        mark("strip print 744")
        assert_print_in_viewport("strip result 744x1133")
        shot("6-result-print-744")
        page.set_viewport_size({"width": 768, "height": 1024})
        mark("strip print 768")
        assert_print_in_viewport("strip result 768x1024")

        page.get_by_role("button", name="Done").click()
        expect(page.get_by_text("Thank you!")).to_be_visible()
        expect(start).to_be_visible(timeout=15_000)  # automatic reset

        # Second session on the one-photo standard frame at iPad mini size:
        # its result must offer Print too (regression: print.frames excluded it).
        page.set_viewport_size({"width": 744, "height": 1133})
        try:
            start.click()
            expect(page.get_by_text("Get ready")).to_be_visible(timeout=15_000)
            ready = page.get_by_role("button", name="I'm ready")
            expect(ready).to_be_enabled(timeout=15_000)
            ready.click(timeout=15_000)
        except Exception:
            annotate_error("second-flow entry failed; visible text:\n" + page.locator("main").inner_text()[:1200])
            raise
        expect(page.get_by_text("Choose your photo frame")).to_be_visible(timeout=15_000)
        page.get_by_role("button", name="classic (1 photo)").click()
        page.get_by_role("button", name="Continue").click()
        page.get_by_role("button", name="Emerald Hill shophouse row").click()
        page.get_by_role("button", name="Continue").click()
        expect(take).to_be_enabled(timeout=15_000)
        take.click()
        expect(page.get_by_text("Happy with this photo?")).to_be_visible(timeout=15_000)
        page.get_by_role("button", name="Use this photo").click()
        expect(page.get_by_text("Scan to download")).to_be_visible(timeout=60_000)
        mark("standard print 744")
        assert_print_in_viewport("standard result 744x1133")
        shot("7-result-standard-print")
        page.get_by_role("button", name="Done").click()
        expect(start).to_be_visible(timeout=15_000)

        # Reprint from Recent photos at the same viewport.
        page.get_by_role("button", name="Recent photos").click()
        expect(page.get_by_text("Recent photos").first).to_be_visible(timeout=15_000)
        page.locator("div.grid button").first.click()
        mark("recent print 744")
        assert_print_in_viewport("recent reprint 744x1133")
        shot("8-recent-print")
        page.get_by_role("button", name="Close").click()

        browser.close()
        if errors:
            print("Browser errors:", *errors, sep="\n  ")
            annotate_error("Browser errors:\n" + "\n".join(errors))
            post_pr_comment("Browser errors:\n" + "\n".join(errors))
            return 1
        print("Visitor flow passed")
        return 0


if __name__ == "__main__":
    sys.exit(main())

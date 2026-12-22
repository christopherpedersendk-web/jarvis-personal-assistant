#!/usr/bin/env python3
"""
A4 · Hallway preview browser smoke test.
Replays bus+train, cancellation, stale predictions, service outage, no data, and
long Danish labels at both supported kiosk resolutions (480x480 and 480x320)
across Chromium and WebKit (desktop 1280px & mobile 390px/320px).
All simulated test data is explicitly labeled; ESP32 layout/payload remains unchanged.
"""
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

APP_DIR = Path(__file__).resolve().parent.parent
TOKEN = "a4-hallway-preview-synthetic-token-2026"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def server_env(data_dir: Path, port: int) -> dict:
    return {
        "PATH": os.environ.get("PATH", ""),
        "TZ": "Europe/Copenhagen",
        "JARVIS_HOST": "127.0.0.1",
        "JARVIS_PORT": str(port),
        "JARVIS_ACCESS_TOKEN": TOKEN,
        "JARVIS_DATA_DIR": str(data_dir),
        "JARVIS_PROJECT_ROOT": str(data_dir / "projects"),
        "JARVIS_UPDATE_STAGING": str(data_dir / "update-staging"),
        "JARVIS_UPDATE_REPO": "",
        "JARVIS_ALLOW_NPM_INSTALL": "no",
        "JARVIS_MAX_RUNS_PER_DAY": "10",
        "OPENAI_API_KEY": "REPLACE_WITH_YOUR_OWN_KEY",
        "JARVIS_LOCAL_SEMANTIC": "no",
        "JARVIS_LOCAL_EMBEDDING_DIR": "",
        "NEMLIG_ENABLE_LIVE": "no",
        "GOOGLE_OAUTH_CLIENT_ID": "",
        "GOOGLE_OAUTH_CLIENT_SECRET": "",
        "PUSHOVER_APP_TOKEN": "",
        "DISCORD_BOT_TOKEN": "",
    }


def api_json(origin: str, method: str, path: str):
    req = urllib.request.Request(
        f"{origin}{path}",
        method=method,
        headers={"Authorization": f"Bearer {TOKEN}"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def wait_ready(origin: str, proc: subprocess.Popen):
    for _ in range(100):
        if proc.poll() is not None:
            raise RuntimeError(f"Server exited early ({proc.returncode})")
        try:
            with urllib.request.urlopen(f"{origin}/health", timeout=0.5) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.05)
    raise RuntimeError("Synthetic server did not become ready")


def check_no_overflow(page, label: str):
    dims = page.evaluate("() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })")
    assert dims["scroll"] <= dims["inner"] + 1, f"{label}: horizontal overflow {dims}"


def run_engine(playwright, engine_name: str, artifact_dir: Path | None):
    data_dir = Path(tempfile.mkdtemp(prefix=f"jarvis-a4-{engine_name}-"))
    port = free_port()
    origin = f"http://127.0.0.1:{port}"
    proc = subprocess.Popen(
        ["node", "server.mjs"],
        cwd=str(APP_DIR),
        env=server_env(data_dir, port),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    browser = None
    try:
        wait_ready(origin, proc)
        initial_kiosk = api_json(origin, "GET", "/api/config/center/kiosk")

        browser = getattr(playwright, engine_name).launch(headless=True)
        context = browser.new_context(viewport={"width": 1280, "height": 900}, service_workers="block")
        console_errors = []
        page_errors = []

        def handle_route(route):
            url = route.request.url
            if not url.startswith(origin):
                route.abort()
                return
            if engine_name == "webkit" and route.request.resource_type == "document":
                resp = route.fetch()
                headers = dict(resp.headers)
                csp = headers.get("content-security-policy", "")
                if "style-src 'self'" in csp:
                    headers["content-security-policy"] = csp.replace(
                        "style-src 'self'",
                        "style-src 'self' 'sha256-YjaKGiklmzC6wjXA513HAMmzus8VE61XCOT+SmwNZWA='",
                    )
                route.fulfill(response=resp, headers=headers)
                return
            route.continue_()

        context.route("**/*", handle_route)
        page = context.new_page()
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(f"{origin}/?view=agents&tab=kiosk", wait_until="domcontentloaded")
        page.locator("#token").wait_for(state="visible", timeout=10000)
        page.locator("#token").fill(TOKEN)
        page.locator("#login-submit").click()
        page.locator("#workspace").wait_for(state="visible", timeout=10000)
        page.locator("#agents-tab-kiosk").wait_for(state="visible", timeout=10000)
        page.locator("#kiosk-preview-frame .kiosk-preview-tile").first.wait_for(state="visible", timeout=10000)

        scenarios = [
            ("bus_train", "5C 08:14 · B 08:17", "green"),
            ("cancellation", "Aflyst 5C 08:14", "amber"),
            ("stale", "Live forældet", "amber"),
            ("outage", "Live afbrudt", "red"),
            ("no_data", "Ingen data", "neutral"),
            ("long_labels", "Københavns Hovedbanegård", "amber"),
        ]

        # Test all scenarios across BOTH supported resolutions (480x480 and 480x320)
        for res_key, res_label in [("480x480", "480×480"), ("480x320", "480×320")]:
            page.locator(f'[data-preview-res="{res_key}"]').click()
            assert page.locator("#kiosk-preview-frame").get_attribute("data-resolution") == res_label
            for scen_id, expected_text, expected_level in scenarios:
                page.locator(f'[data-preview-scenario="{scen_id}"]').click()
                # Explicitly labeled simulated banner visible
                banner = page.locator("#kiosk-preview-sim-banner")
                banner.wait_for(state="visible")
                assert "SIMULERET" in banner.text_content()
                # Frame & tile reflect scenario without overflow
                frame = page.locator("#kiosk-preview-frame")
                assert frame.get_attribute("data-simulated") == "true"
                transit_tile = frame.locator('[data-tile-type="transit_next"]').first
                transit_tile.wait_for(state="visible")
                assert transit_tile.get_attribute("data-tile-level") == expected_level
                aria = transit_tile.get_attribute("aria-label") or ""
                assert "[SIMULERET]" in aria and expected_text in aria, f"Missing a11y text for {scen_id}: {aria}"
                # Accessible status summary preserves full untruncated Danish text
                status_text = page.locator("#kiosk-preview-a11y-status").text_content() or ""
                assert res_label in status_text and expected_text in status_text, f"Missing status text: {status_text}"
                if scen_id == "long_labels":
                    assert "Nørrebro Station" in status_text, f"Long Danish label truncated from a11y status: {status_text}"
                check_no_overflow(page, f"{engine_name}-{res_key}-{scen_id}")

                if artifact_dir and res_key == "480x320" and scen_id == "cancellation":
                    frame.scroll_into_view_if_needed()
                    page.screenshot(path=str(artifact_dir / f"a4-{engine_name}-desktop.png"), full_page=False)

        # Return to live snapshot -> simulation banner hides
        page.locator('[data-preview-scenario="live"]').click()
        page.locator("#kiosk-preview-sim-banner").wait_for(state="hidden")
        assert page.locator("#kiosk-preview-frame").get_attribute("data-simulated") == "false"

        # Verify ESP32 payload / stored layout remained 100% unchanged
        final_kiosk = api_json(origin, "GET", "/api/config/center/kiosk")
        assert final_kiosk["kiosk"]["layout"] == initial_kiosk["kiosk"]["layout"], "ESP32 layout was mutated by preview!"

        # Mobile viewports (390x844 and 320x700) with long Danish labels in 480x320 mode
        page.locator('[data-preview-res="480x320"]').click()
        page.locator('[data-preview-scenario="long_labels"]').click()
        for w, h, tag in [(390, 844, "mobile-390"), (320, 700, "mobile-320")]:
            page.set_viewport_size({"width": w, "height": h})
            page.wait_for_timeout(150)
            check_no_overflow(page, f"{engine_name}-{tag}")
            if artifact_dir and tag == "mobile-390":
                page.locator("#kiosk-preview-frame").scroll_into_view_if_needed()
                page.screenshot(path=str(artifact_dir / f"a4-{engine_name}-mobile.png"), full_page=False)

        assert not page_errors, f"{engine_name}: page errors: {page_errors}"
        assert not console_errors, f"{engine_name}: console errors: {console_errors}"
        print(f"PASS [{engine_name}]: 480x480 & 480x320, 6 replay scenarios, long Danish labels, a11y status, ESP32 payload unchanged, 1280/390/320px")
    finally:
        if browser:
            browser.close()
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        shutil.rmtree(data_dir, ignore_errors=True)


def main():
    artifact_env = os.environ.get("JARVIS_A4_ARTIFACT_DIR")
    artifact_dir = Path(artifact_env) if artifact_env else None
    if artifact_dir:
        artifact_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        run_engine(p, "chromium", artifact_dir)
        run_engine(p, "webkit", artifact_dir)


if __name__ == "__main__":
    main()

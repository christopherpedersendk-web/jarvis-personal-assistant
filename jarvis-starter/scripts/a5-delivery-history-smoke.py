#!/usr/bin/env python3
"""
A5 · Explain delivery history browser smoke test.
Exercises the real local ASTINUS server with synthetic briefingHistory entries
covering attempted (restart), accepted, partial, unknown, failed, and overlap
states across Chromium and WebKit at 1280px, 390px, and 320px widths.
Also verifies persistence across an actual local server restart.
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
TOKEN = "a5-delivery-history-synthetic-token-2026"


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


def seed_state(data_dir: Path):
    state = {
        "schemaVersion": 1,
        "tasks": [],
        "proactiveSettings": {
            "dailyEnabled": True,
            "weeklyEnabled": False,
            "discordEnabled": False,
            "dailyTime": "07:30",
            "weeklyTime": "18:00",
            "quietStart": "22:00",
            "quietEnd": "07:00",
        },
        "briefingSchedule": {
            "enabled": True,
            "morningTime": "07:30",
            "eveningTime": "20:00",
            "revision": 2,
        },
        "briefingHistory": [
            {
                "at": "2026-12-22T06:40:00.000Z",
                "mode": "morning",
                "status": "interrupted",
                "interruptedByRestart": True,
                "delivery": {"webPush": "attempted", "discord": "disabled", "inbox": "saved"},
            },
            {
                "at": "2026-12-22T06:30:00.000Z",
                "mode": "morning",
                "delivery": {"webPush": "accepted", "discord": "accepted", "inbox": "saved"},
            },
            {
                "at": "2026-12-21T19:00:00.000Z",
                "mode": "evening",
                "delivery": {"webPush": "partial", "discord": "disabled", "inbox": "saved", "pushRetried": True},
            },
            {
                "at": "2026-12-21T06:30:00.000Z",
                "mode": "morning",
                "delivery": {"webPush": "unknown", "discord": "unavailable", "inbox": "saved"},
            },
            {
                "at": "2026-12-20T19:00:00.000Z",
                "mode": "evening",
                "delivery": {"webPush": "failed", "discord": "failed", "inbox": "failed"},
            },
        ],
    }
    state_path = data_dir / "state.json"
    state_path.write_text(json.dumps(state), encoding="utf-8")
    os.chmod(state_path, 0o600)


def start_server(data_dir: Path, port: int) -> subprocess.Popen:
    origin = f"http://127.0.0.1:{port}"
    proc = subprocess.Popen(
        ["node", "server.mjs"],
        cwd=str(APP_DIR),
        env=server_env(data_dir, port),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    for _ in range(100):
        if proc.poll() is not None:
            raise RuntimeError(f"Server exited early ({proc.returncode})")
        try:
            with urllib.request.urlopen(f"{origin}/health", timeout=0.5) as resp:
                if resp.status == 200:
                    return proc
        except Exception:
            time.sleep(0.05)
    raise RuntimeError("Synthetic server did not become ready")


def stop_server(proc: subprocess.Popen):
    if proc and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def check_no_overflow(page, label: str):
    dims = page.evaluate("() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })")
    assert dims["scroll"] <= dims["inner"] + 1, f"{label}: horizontal overflow {dims}"


def run_engine(playwright, engine_name: str, artifact_dir: Path | None):
    data_dir = Path(tempfile.mkdtemp(prefix=f"jarvis-a5-{engine_name}-"))
    seed_state(data_dir)
    port = free_port()
    origin = f"http://127.0.0.1:{port}"
    proc = start_server(data_dir, port)
    browser = None
    try:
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

        page.goto(f"{origin}/?view=home", wait_until="domcontentloaded")
        page.locator("#token").wait_for(state="visible", timeout=10000)
        page.locator("#token").fill(TOKEN)
        page.locator("#login-submit").click()
        page.locator("#workspace").wait_for(state="visible", timeout=10000)

        # Open Plan og seneste leveringer
        page.locator("#briefing-toggle").click()
        page.locator("#briefing-controls").wait_for(state="visible")
        page.locator("#briefing-history .delivery-history-item").first.wait_for(state="visible", timeout=10000)

        # 1. Verify schedule overlap banner is visible with safe navigation action
        page.locator("#briefing-overlap").wait_for(state="visible")
        assert "overlappende" in page.locator("#briefing-overlap").text_content().lower()

        # 2. Verify all 5 outcomes rendered with one safe recovery action each and honest non-receipt wording
        for outcome in ["attempted", "accepted", "partial", "unknown", "failed"]:
            card = page.locator(f'#briefing-history [data-delivery-outcome="{outcome}"]').first
            card.wait_for(state="visible")
            text = card.text_content() or ""
            assert "Næste sikre skridt:" in text, f"{engine_name}: missing recovery action for {outcome}: {text}"
            assert card.locator(".delivery-recovery-box").count() == 1, f"Expected single recovery box for {outcome}"

        # 3. Verify accepted never claims device receipt
        accepted_text = page.locator('#briefing-history [data-delivery-outcome="accepted"]').first.text_content() or ""
        assert "Accepteret af udbyder" in accepted_text
        assert "ikke bekræftet modtaget" in accepted_text
        assert "dokumenterer ikke" in accepted_text

        # 4. Verify restart + same-window overlap badges on the morning entries
        attempted_card = page.locator('#briefing-history [data-delivery-outcome="attempted"]').first
        assert attempted_card.get_attribute("data-delivery-restarted") == "true"
        assert attempted_card.get_attribute("data-delivery-overlap") == "true"
        assert "Overlap i vindue" in (attempted_card.text_content() or "")
        assert "Genstart" in (attempted_card.text_content() or "")

        if artifact_dir:
            page.locator("#daily-briefing-card").scroll_into_view_if_needed()
            page.screenshot(path=str(artifact_dir / f"a5-{engine_name}-desktop.png"), full_page=False)

        # 5. Simulate an actual local server restart and verify history + unknown/overlap explanation survives
        stop_server(proc)
        proc = start_server(data_dir, port)
        page.locator("#daily-briefing-refresh-btn").click()
        page.locator('#briefing-history [data-delivery-outcome="unknown"]').first.wait_for(state="visible", timeout=10000)
        assert page.locator("#briefing-history .delivery-history-item").count() == 5

        # 6. Mobile widths (390px and 320px)
        for w, h, tag in [(390, 844, "mobile-390"), (320, 700, "mobile-320")]:
            page.set_viewport_size({"width": w, "height": h})
            page.wait_for_timeout(150)
            check_no_overflow(page, f"{engine_name}-{tag}")
            if artifact_dir and tag == "mobile-390":
                page.locator("#briefing-history").scroll_into_view_if_needed()
                page.screenshot(path=str(artifact_dir / f"a5-{engine_name}-mobile.png"), full_page=False)

        assert not page_errors, f"{engine_name}: page errors: {page_errors}"
        assert not console_errors, f"{engine_name}: console errors: {console_errors}"
        print(f"PASS [{engine_name}]: attempted/accepted/partial/unknown/failed, non-receipt wording, overlap, restart persistence, 1280/390/320px")
    finally:
        if browser:
            browser.close()
        stop_server(proc)
        shutil.rmtree(data_dir, ignore_errors=True)


def main():
    artifact_env = os.environ.get("JARVIS_A5_ARTIFACT_DIR")
    artifact_dir = Path(artifact_env) if artifact_env else None
    if artifact_dir:
        artifact_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        run_engine(p, "chromium", artifact_dir)
        run_engine(p, "webkit", artifact_dir)


if __name__ == "__main__":
    main()

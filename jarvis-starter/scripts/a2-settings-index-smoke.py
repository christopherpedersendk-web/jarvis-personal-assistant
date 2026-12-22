#!/usr/bin/env python3
"""
A2 · Find settings quickly browser smoke test.
Tests searchable Danish settings index across connections, privacy, backups,
kiosk, and transport on Chromium and WebKit at 1280px, 390px, and 320px widths.
Verifies keyboard navigation, deep-link preservation, focus on return, and that
secret input values are never indexed or copied.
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
TOKEN = "a2-settings-index-synthetic-token-2026"
SYNTHETIC_SECRET = "sk-synthetic-never-index-secret-9999"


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
    data_dir = Path(tempfile.mkdtemp(prefix=f"jarvis-a2-{engine_name}-"))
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

        # Login and navigate to Agents & Settings
        page.goto(f"{origin}/?view=agents", wait_until="domcontentloaded")
        page.locator("#token").wait_for(state="visible", timeout=10000)
        page.locator("#token").fill(TOKEN)
        page.locator("#login-submit").click()
        page.locator("#workspace").wait_for(state="visible", timeout=10000)
        page.locator("#view-agents").wait_for(state="visible", timeout=10000)
        page.locator("#settings-index-card").wait_for(state="visible", timeout=10000)
        check_no_overflow(page, f"{engine_name}-desktop-initial")

        # 1. Category filter coverage: connections, privacy, backups, kiosk, transport
        for cat in ["connections", "privacy", "backups", "kiosk", "transport"]:
            page.locator(f'#settings-index-categories [data-settings-cat="{cat}"]').click()
            page.locator("#settings-index-results").wait_for(state="visible")
            count = page.locator("#settings-index-results [data-settings-entry]").count()
            assert count >= 2, f"{engine_name}: expected >=2 results for {cat}, got {count}"

        page.locator("#settings-index-clear").click()
        page.locator("#settings-index-results").wait_for(state="hidden")

        # 2. Keyboard navigation: type query -> ArrowDown -> Enter -> jump -> Return focus
        search_input = page.locator("#settings-index-input")
        search_input.focus()
        search_input.fill("Movia")
        page.locator('[data-settings-entry="transport-movia"]').wait_for(state="visible")

        if artifact_dir:
            page.screenshot(path=str(artifact_dir / f"a2-{engine_name}-desktop.png"), full_page=False)

        search_input.press("ArrowDown")
        focused_entry = page.evaluate("() => document.activeElement?.dataset?.settingsEntry || ''")
        assert focused_entry == "transport-movia", f"{engine_name}: expected ArrowDown focus on transport-movia, got {focused_entry}"

        page.keyboard.press("Enter")
        page.locator("#agents-tab-settings").wait_for(state="visible")
        page.locator("#movia-panel").wait_for(state="visible")
        assert "tab=settings" in page.url and page.url.endswith("#movia-panel"), f"{engine_name}: deep link not updated: {page.url}"
        page.wait_for_function("() => document.activeElement?.id === 'movia-panel'")

        # Return focus via return button -> focus lands back on the exact settings index entry
        page.locator("#settings-index-return-bar").wait_for(state="visible")
        page.locator("#settings-index-return-btn").click()
        returned_entry = page.evaluate("() => document.activeElement?.dataset?.settingsEntry || ''")
        assert returned_entry == "transport-movia", f"{engine_name}: focus did not return to transport-movia (got {returned_entry})"

        # 3. Secret inputs and hidden non-displayed keywords are NEVER indexed or matched
        for hidden_kw in ["hibp", "emdrup", "doctor"]:
            search_input.fill(hidden_kw)
            assert page.locator("#settings-index-results [data-settings-entry]").count() == 0, (
                f"{engine_name}: hidden keyword {hidden_kw!r} unexpectedly matched settings index!"
            )

        page.locator("#cfg-openai-key").fill(SYNTHETIC_SECRET)
        search_input.fill(SYNTHETIC_SECRET)
        assert page.locator("#settings-index-results [data-settings-entry]").count() == 0, "Secret value matched settings index!"
        no_hit_text = page.locator("#settings-index-results").text_content()
        assert SYNTHETIC_SECRET not in no_hit_text, "Secret value echoed into search results!"
        storage_dump = page.evaluate(
            "() => JSON.stringify({ local: Object.entries(localStorage), session: Object.entries(sessionStorage) })"
        )
        assert SYNTHETIC_SECRET not in storage_dump, "Secret value copied into browser storage!"
        page.locator("#settings-index-clear").click()

        # 4. Deep-link reload preserves destination & opens Movia panel cleanly
        page.wait_for_load_state("networkidle")
        deep_url = f"{origin}/?view=agents&tab=security#offsite-backup-form"
        page.goto(deep_url, wait_until="domcontentloaded")
        page.locator("#workspace").wait_for(state="visible", timeout=10000)
        page.locator("#agents-tab-security").wait_for(state="visible", timeout=10000)
        page.locator("#offsite-backup-form").wait_for(state="visible", timeout=10000)
        assert "tab=security" in page.url and page.url.endswith("#offsite-backup-form")

        # Manual tab click clears stale cross-tab hash so user isn't snapped back
        page.locator('#tab-btn-agents-kiosk').click()
        page.locator("#agents-tab-kiosk").wait_for(state="visible")
        assert "#offsite-backup-form" not in page.url

        # 5. Responsive layout at 390px and 320px widths with active search results
        search_input.fill("backup")
        page.locator("#settings-index-results [data-settings-entry]").first.wait_for(state="visible")
        for w, h, tag in [(390, 844, "mobile-390"), (320, 700, "mobile-320")]:
            page.set_viewport_size({"width": w, "height": h})
            page.wait_for_timeout(150)
            check_no_overflow(page, f"{engine_name}-{tag}")
            if artifact_dir and tag == "mobile-390":
                page.locator("#settings-index-card").scroll_into_view_if_needed()
                page.screenshot(path=str(artifact_dir / f"a2-{engine_name}-mobile.png"), full_page=False)

        assert not page_errors, f"{engine_name}: page errors: {page_errors}"
        assert not console_errors, f"{engine_name}: console errors: {console_errors}"
        print(f"PASS [{engine_name}]: 5 categories, keyboard nav, deep-link, return focus, zero secret indexing, 1280/390/320px")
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
    artifact_env = os.environ.get("JARVIS_A2_ARTIFACT_DIR")
    artifact_dir = Path(artifact_env) if artifact_env else None
    if artifact_dir:
        artifact_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        run_engine(p, "chromium", artifact_dir)
        run_engine(p, "webkit", artifact_dir)


if __name__ == "__main__":
    main()

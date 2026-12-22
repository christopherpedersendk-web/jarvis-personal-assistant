#!/usr/bin/env python3
"""
A1 · Mad & Indkøb -> Lager browser smoke test.
Exercises the real local ASTINUS server with disposable synthetic data across
Chromium and WebKit at desktop (1280x900) and mobile (390x844, 320x700) widths.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

APP_DIR = Path(__file__).resolve().parent.parent
TOKEN = "a1-inventory-synthetic-access-token-2026"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def server_env(data_dir: Path, port: int) -> dict:
    env = {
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
    return env


def api_json(origin: str, method: str, path: str, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        f"{origin}{path}",
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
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


def login_and_open_food(page, origin: str, already_logged_in: bool = False):
    page.goto(f"{origin}/?view=food&tab=meals", wait_until="domcontentloaded")
    if not already_logged_in:
        page.locator("#token").wait_for(state="visible", timeout=10000)
        page.locator("#token").fill(TOKEN)
        page.locator("#login-submit").click()
    page.locator("#workspace").wait_for(state="visible", timeout=10000)
    page.locator("#view-food").wait_for(state="visible", timeout=10000)
    page.locator("#meal-inventory-card").wait_for(state="visible", timeout=10000)


def check_no_overflow(page, label: str):
    dims = page.evaluate("() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })")
    assert dims["scroll"] <= dims["inner"] + 1, f"{label}: horizontal overflow {dims}"


def run_engine(playwright, engine_name: str, artifact_dir: Path | None):
    data_dir = Path(tempfile.mkdtemp(prefix=f"jarvis-a1-{engine_name}-"))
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

        fail_put = [False]
        hold_put_once = [False]
        held_put_routes = []

        def handle_route(route):
            url = route.request.url
            if not url.startswith(origin):
                route.abort()
                return
            if fail_put[0] and route.request.method == "PUT" and url.endswith("/api/meals/inventory"):
                route.fulfill(
                    status=500,
                    content_type="application/json",
                    body=json.dumps({"error": "Syntetisk gemmefejl"}),
                )
                return
            if hold_put_once[0] and route.request.method == "PUT" and url.endswith("/api/meals/inventory"):
                hold_put_once[0] = False
                held_put_routes.append(route)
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

        def attach_guards(pg):
            pg.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
            pg.on("pageerror", lambda err: page_errors.append(str(err)))

        page = context.new_page()
        attach_guards(page)
        login_and_open_food(page, origin)

        # 1. Unconfigured vs Empty pantry
        page.locator("#inventory-status-pill").wait_for(state="visible")
        page.wait_for_function(
            "() => document.getElementById('inventory-status-pill')?.textContent?.includes('Ikke opsat')"
        )
        banner_text = page.locator("#inventory-state-banner").text_content()
        assert "endnu ikke opsat" in banner_text, f"Unexpected unconfigured banner: {banner_text}"
        recalc_text = page.locator(".inventory-recalc-note").text_content()
        assert "genberegner indkøbslisten" in recalc_text, f"Missing recalculation note: {recalc_text}"
        check_no_overflow(page, f"{engine_name}-desktop-unconfigured")

        # Configure empty pantry via preview-before-save
        page.locator("#inventory-configure-empty-btn").click()
        page.locator("#inventory-review-panel").wait_for(state="visible")
        review_text = page.locator("#inventory-review-list").text_content()
        assert "tomt (0 varer)" in review_text, f"Missing empty preview: {review_text}"
        page.locator("#inventory-confirm-save-btn").click()
        page.wait_for_function(
            "() => document.getElementById('inventory-status-pill')?.textContent?.includes('Tomt lager')"
        )
        empty_banner = page.locator("#inventory-state-banner").text_content()
        assert "0 varer (tomt lager)" in empty_banner, f"Unexpected empty banner: {empty_banner}"

        # 2. Add items (one fresh, one expired), preview before saving, then save
        page.locator("#inventory-add-name").fill("ris")
        page.locator("#inventory-add-qty").fill("500")
        page.locator("#inventory-add-unit").fill("g")
        page.locator("#inventory-add-expiry").fill("2027-06-01")
        page.locator("#inventory-add-submit").click()

        page.locator("#inventory-add-name").fill("mælk")
        page.locator("#inventory-add-qty").fill("1000")
        page.locator("#inventory-add-unit").fill("ml")
        page.locator("#inventory-add-expiry").fill("2020-01-01")
        page.locator("#inventory-add-submit").click()

        # Verify NOT saved yet
        before_save = api_json(origin, "GET", "/api/meals/inventory")["inventory"]
        assert len(before_save["items"]) == 0, "Draft should not be saved before confirmation"

        # Open proposed change preview
        page.locator("#inventory-review-btn").click()
        page.locator("#inventory-review-panel").wait_for(state="visible")
        diff_text = page.locator("#inventory-review-list").text_content()
        assert "ris" in diff_text and "500 g" in diff_text, f"Missing ris in preview: {diff_text}"
        assert "mælk" in diff_text and "1.000 ml" in diff_text, f"Missing mælk in preview: {diff_text}"
        page.locator("#inventory-confirm-save-btn").click()
        page.wait_for_function(
            "() => document.getElementById('inventory-status-pill')?.textContent?.includes('2 varer')"
        )

        # 3. Create a shopping_ready meal plan that uses ris so reservedQuantity > 0
        plan_res = api_json(
            origin,
            "POST",
            "/api/meals/plans",
            {"startDate": "2026-12-23", "days": 1, "dishes": ["bean-chili"]},
        )
        plan = plan_res["plan"]
        api_json(
            origin,
            "POST",
            f"/api/meals/plans/{plan['id']}/shopping-list",
            {"expectedRevision": plan["revision"]},
        )

        page.locator("#inventory-reload-btn").click()
        page.wait_for_function(
            """() => {
                const ris = document.querySelector('[data-inventory-item="ris"]');
                return ris && ris.textContent.includes('Reserveret') && !ris.textContent.includes('Reserveret: 0 g');
            }"""
        )
        ris_text = page.locator('[data-inventory-item="ris"]').text_content()
        milk_text = page.locator('[data-inventory-item="mælk"]').text_content()
        assert "Reserveret:" in ris_text and "Tilgængelig:" in ris_text, f"Missing quantities on ris: {ris_text}"
        assert "null" not in ris_text and "null" not in milk_text, f"Literal null rendered in badge: {ris_text} / {milk_text}"
        assert "Udløbet" in milk_text and "0 ml (udløbet)" in milk_text, f"Missing expired state on mælk: {milk_text}"

        if artifact_dir:
            page.screenshot(path=str(artifact_dir / f"a1-{engine_name}-desktop.png"), full_page=False)

        # 4. Edit ris + remove mælk -> preview -> save
        ris_qty = page.locator('[data-inventory-item="ris"] input[type="number"]')
        ris_qty.fill("750")
        page.locator('[data-inventory-item="mælk"] button', has_text="Fjern").click()
        page.locator("#inventory-review-btn").click()
        page.locator("#inventory-review-panel").wait_for(state="visible")
        edit_diff = page.locator("#inventory-review-list").text_content()
        assert "Ændres" in edit_diff and "750 g" in edit_diff, f"Missing edit diff: {edit_diff}"
        assert "Fjernes" in edit_diff and "mælk" in edit_diff, f"Missing remove diff: {edit_diff}"
        page.locator("#inventory-confirm-save-btn").click()
        page.wait_for_function(
            "() => document.getElementById('inventory-status-pill')?.textContent?.includes('1 vare')"
        )
        after_edit = api_json(origin, "GET", "/api/meals/inventory")["inventory"]
        assert len(after_edit["items"]) == 1 and after_edit["items"][0]["quantity"] == 750

        # 5. Two tabs concurrent edit conflict
        tab2 = context.new_page()
        attach_guards(tab2)
        login_and_open_food(tab2, origin, already_logged_in=True)
        tab2.wait_for_function(
            "() => document.getElementById('inventory-status-pill')?.textContent?.includes('1 vare')"
        )

        # Tab 2 adds havregryn and saves (advances server revision)
        tab2.locator("#inventory-add-name").fill("havregryn")
        tab2.locator("#inventory-add-qty").fill("300")
        tab2.locator("#inventory-add-unit").fill("g")
        tab2.locator("#inventory-add-submit").click()
        tab2.locator("#inventory-review-btn").click()
        tab2.locator("#inventory-confirm-save-btn").click()
        tab2.wait_for_function(
            "() => document.getElementById('inventory-status-pill')?.textContent?.includes('2 varer')"
        )
        tab2_rev = api_json(origin, "GET", "/api/meals/inventory")["inventory"]["revision"]

        # Tab 1 (stale revision) adds pasta and attempts to save
        page.locator("#inventory-add-name").fill("pasta")
        page.locator("#inventory-add-qty").fill("400")
        page.locator("#inventory-add-unit").fill("g")
        page.locator("#inventory-add-submit").click()
        page.locator("#inventory-review-btn").click()
        page.locator("#inventory-confirm-save-btn").click()
        page.locator("#inventory-conflict-banner").wait_for(state="visible", timeout=5000)

        # Verify conflict keeps Tab 1's draft intact AND did NOT overwrite Tab 2's newer server list
        assert page.locator('[data-inventory-item="pasta"]').is_visible(), "Tab 1 draft item lost on conflict!"
        server_after_conflict = api_json(origin, "GET", "/api/meals/inventory")["inventory"]
        assert server_after_conflict["revision"] == tab2_rev
        assert any(i["name"] == "havregryn" for i in server_after_conflict["items"])
        assert not any(i["name"] == "pasta" for i in server_after_conflict["items"])

        # Explicit reload recovers latest server state
        page.locator("#inventory-conflict-banner button", has_text="Genindlæs aktuelt lager").click()
        page.locator('[data-inventory-item="havregryn"]').wait_for(state="visible")
        assert page.locator('[data-inventory-item="pasta"]').count() == 0
        tab2.close()

        # 6. Failed save (HTTP 500) preserves draft and shows error
        fail_put[0] = True
        page.locator("#inventory-add-name").fill("gulerødder")
        page.locator("#inventory-add-qty").fill("5")
        page.locator("#inventory-add-unit").fill("stk")
        page.locator("#inventory-add-submit").click()
        page.locator("#inventory-review-btn").click()
        page.locator("#inventory-confirm-save-btn").click()
        page.locator("#inventory-error-banner").wait_for(state="visible")
        err_text = page.locator("#inventory-error-banner").text_content()
        assert "Syntetisk gemmefejl" in err_text, f"Missing error text: {err_text}"
        assert page.locator('[data-inventory-item="gulerødder"]').is_visible(), "Draft lost on failed save!"
        fail_put[0] = False
        page.locator("#inventory-discard-btn").click()

        # 6b. Mid-save edits made while PUT /api/meals/inventory is in-flight must NOT be lost
        pre_midsave_rev = api_json(origin, "GET", "/api/meals/inventory")["inventory"]["revision"]
        ris_qty = page.locator('[data-inventory-item="ris"] input[type="number"]')
        ris_qty.fill("800")
        page.locator("#inventory-review-btn").click()
        page.locator("#inventory-review-panel").wait_for(state="visible")
        hold_put_once[0] = True
        page.locator("#inventory-confirm-save-btn").click()
        # Wait for PUT request to be intercepted and held in-flight
        deadline = time.time() + 5
        while not held_put_routes and time.time() < deadline:
            page.wait_for_timeout(20)
        assert held_put_routes, f"{engine_name}: expected PUT /api/meals/inventory to be held in-flight"

        # While PUT is still in-flight: add a new item AND edit ris quantity (leaving focus in ris input)
        page.locator("#inventory-add-name").fill("linser")
        page.locator("#inventory-add-qty").fill("250")
        page.locator("#inventory-add-unit").fill("g")
        page.locator("#inventory-add-submit").click()
        ris_qty = page.locator('[data-inventory-item="ris"] input[type="number"]')
        ris_qty.fill("950")
        ris_qty.focus()

        # Release the in-flight PUT (which saves ris=800 at rev+1)
        held_put_routes.pop(0).continue_()
        page.wait_for_function(
            f"() => document.getElementById('inventory-status-pill')?.textContent?.includes('rev. {pre_midsave_rev + 1}')"
        )
        # Allow post-save background refreshMealsTab() -> loadInventory() to settle
        page.wait_for_timeout(200)

        # Verify mid-save edits were preserved and focus stayed in the ris quantity input
        assert page.locator('[data-inventory-item="linser"]').is_visible(), f"{engine_name}: mid-save added item lost!"
        assert ris_qty.input_value() == "950", f"{engine_name}: mid-save quantity edit lost: {ris_qty.input_value()}"
        focused_aria = page.evaluate("() => document.activeElement?.getAttribute('aria-label') || ''")
        assert focused_aria == "Antal for ris", f"{engine_name}: focus lost during mid-save completion ({focused_aria!r})"
        summary_text = page.locator("#inventory-draft-summary").text_content()
        assert "bevaret i kladden" in summary_text, f"{engine_name}: missing mid-save notice: {summary_text}"

        # Continue editing the still-focused input and save the remaining mid-save draft cleanly
        ris_qty.fill("960")
        page.locator("#inventory-review-btn").click()
        page.locator("#inventory-review-panel").wait_for(state="visible")
        midsave_diff = page.locator("#inventory-review-list").text_content()
        assert "linser" in midsave_diff and "960 g" in midsave_diff, f"{engine_name}: wrong post-midsave diff: {midsave_diff}"
        page.locator("#inventory-confirm-save-btn").click()
        page.wait_for_function(
            f"() => document.getElementById('inventory-status-pill')?.textContent?.includes('rev. {pre_midsave_rev + 2}')"
        )
        final_inv = api_json(origin, "GET", "/api/meals/inventory")["inventory"]
        by_name = {i["name"]: i for i in final_inv["items"]}
        assert by_name["ris"]["quantity"] == 960, f"{engine_name}: expected ris=960 after follow-up save, got {by_name}"
        assert by_name["linser"]["quantity"] == 250, f"{engine_name}: expected linser=250 after follow-up save, got {by_name}"

        # 7. Mobile viewports (390x844 and 320x700)
        for w, h, tag in [(390, 844, "mobile-390"), (320, 700, "mobile-320")]:
            page.set_viewport_size({"width": w, "height": h})
            page.wait_for_timeout(150)
            check_no_overflow(page, f"{engine_name}-{tag}")
            if artifact_dir and tag == "mobile-390":
                page.locator("#meal-inventory-card").scroll_into_view_if_needed()
                page.screenshot(path=str(artifact_dir / f"a1-{engine_name}-mobile.png"), full_page=False)

        assert not page_errors, f"{engine_name}: page errors: {page_errors}"
        # Ignore intentional 409/500 network console logs from our conflict/failure tests
        unexpected_console = [
            msg for msg in console_errors
            if "409" not in msg and "500" not in msg and "Conflict" not in msg and "Internal Server Error" not in msg
        ]
        assert not unexpected_console, f"{engine_name}: console errors: {unexpected_console}"
        print(f"PASS [{engine_name}]: unconfigured/empty, add/edit/remove, expired+reserved, two-tab conflict, failed save, mid-save edit preservation, 1280/390/320px")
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
    artifact_env = os.environ.get("JARVIS_A1_ARTIFACT_DIR")
    artifact_dir = Path(artifact_env) if artifact_env else None
    if artifact_dir:
        artifact_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        run_engine(p, "chromium", artifact_dir)
        run_engine(p, "webkit", artifact_dir)


if __name__ == "__main__":
    main()

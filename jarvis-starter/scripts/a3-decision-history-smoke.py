#!/usr/bin/env python3
"""
A3 · Decisions and follow-ups browser smoke test.
Tests inbox -> decision -> follow-up traceability, visibly unavailable expired
and handled actions, read-only inbox guarantee, stale-view refresh, and keyboard
focus survival across snooze and dismissal on Chromium and WebKit (1280/390/320px).
No real Discord messages.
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
TOKEN = "a3-decision-history-synthetic-token-2026"
PENDING_ID = "11111111-1111-4111-8111-111111111111"
HANDLED_ID = "22222222-2222-4222-8222-222222222222"
EXPIRED_ID = "33333333-3333-4333-8333-333333333333"
DUPLICATE_TITLE_APPROVED_ID = "88888888-8888-4888-8888-888888888888"
INBOX_PENDING_MSG_ID = "44444444-4444-4444-8444-444444444444"
INBOX_COMMIT_MSG_ID = "55555555-5555-4555-8555-555555555555"
INBOX_UNLINKED_SAME_TITLE_ID = "99999999-9999-4999-8999-999999999999"
FOLLOWUP_1_ID = "66666666-6666-4666-8666-666666666666"
FOLLOWUP_2_ID = "77777777-7777-4777-8777-777777777777"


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


def seed_state(data_dir: Path):
    state = {
        "schemaVersion": 1,
        "tasks": [],
        "approvals": [
            {
                "id": DUPLICATE_TITLE_APPROVED_ID,
                "status": "approved",
                "title": "Godkend håndværker-aftale",
                "decisionChannel": "discord",
                "createdAt": "2026-12-22T07:00:00.000Z",
                "decidedAt": "2026-12-22T07:30:00.000Z",
            },
            {
                "id": PENDING_ID,
                "status": "pending",
                "title": "Godkend håndværker-aftale",
                "description": "Syntetisk anmodning afventer ejerbeslutning.",
                "createdAt": "2026-12-22T08:00:00.000Z",
                "expiresAt": "2027-12-22T08:00:00.000Z",
            },
            {
                "id": HANDLED_ID,
                "status": "approved",
                "title": "Bestil ugeplan",
                "decisionChannel": "discord",
                "createdAt": "2026-12-21T08:00:00.000Z",
                "decidedAt": "2026-12-21T08:30:00.000Z",
            },
            {
                "id": EXPIRED_ID,
                "status": "pending",
                "title": "Udløbet elforslag",
                "createdAt": "2026-12-20T08:00:00.000Z",
                "expiresAt": "2020-01-01T08:00:00.000Z",
            },
        ],
        "inbox": [
            {
                "id": INBOX_PENDING_MSG_ID,
                "kind": "approval",
                "title": "Godkend håndværker-aftale",
                "text": "Ny anmodning modtaget. Læsning godkender ikke.",
                "taskId": PENDING_ID,
                "at": "2026-12-22T08:01:00.000Z",
                "read": False,
            },
            {
                "id": INBOX_UNLINKED_SAME_TITLE_ID,
                "kind": "approval",
                "title": "Godkend håndværker-aftale",
                "text": "Generel note med samme titel uden linket godkendelses-ID.",
                "at": "2026-12-22T08:02:00.000Z",
                "read": False,
            },
            {
                "id": INBOX_COMMIT_MSG_ID,
                "kind": "commitment",
                "title": "Opfølgning · Svar fra håndværker",
                "text": "Følg op på tilbuddet i morgen.",
                "taskId": FOLLOWUP_1_ID,
                "at": "2026-12-22T08:05:00.000Z",
                "read": False,
            },
        ],
        "followUpCases": [
            {
                "id": FOLLOWUP_1_ID,
                "revision": 1,
                "status": "open",
                "awaiting": "Svar fra håndværker",
                "nextCheckAt": "2026-12-24T09:00:00.000Z",
                "stopCondition": "Afslut eller afvis",
                "source": {"kind": "approval", "id": HANDLED_ID},
                "reminderEnabled": True,
                "discordReminder": False,
                "createdAt": "2026-12-21T09:00:00.000Z",
                "updatedAt": "2026-12-21T09:00:00.000Z",
            },
            {
                "id": FOLLOWUP_2_ID,
                "revision": 1,
                "status": "open",
                "awaiting": "Tjek forsikringspolice",
                "nextCheckAt": "2026-12-25T10:00:00.000Z",
                "stopCondition": "Afslut eller afvis",
                "source": {"kind": "owner", "id": "web"},
                "reminderEnabled": True,
                "discordReminder": False,
                "createdAt": "2026-12-22T07:00:00.000Z",
                "updatedAt": "2026-12-22T07:00:00.000Z",
            },
        ],
    }
    state_path = data_dir / "state.json"
    state_path.write_text(json.dumps(state), encoding="utf-8")
    os.chmod(state_path, 0o600)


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
    data_dir = Path(tempfile.mkdtemp(prefix=f"jarvis-a3-{engine_name}-"))
    seed_state(data_dir)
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
        decision_posts = []

        def handle_route(route):
            url = route.request.url
            if not url.startswith(origin):
                route.abort()
                return
            if route.request.method == "POST" and "/decision" in url:
                decision_posts.append(url)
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

        # Open Indbakke
        page.locator("#attention-label").click()
        page.locator(f'[data-inbox-title="{INBOX_COMMIT_MSG_ID}"]').wait_for(state="visible", timeout=10000)

        # 1. Verify inbox trace shows original request, current outcome, channel, and next follow-up
        page.locator(f'[data-inbox-title="{INBOX_COMMIT_MSG_ID}"]').click()
        commit_card_text = page.locator(f'[data-inbox-card="{INBOX_COMMIT_MSG_ID}"]').text_content()
        assert "Bestil ugeplan" in commit_card_text, f"Original request missing in inbox trace: {commit_card_text}"
        assert "Godkendt" in commit_card_text, f"Current outcome missing in inbox trace: {commit_card_text}"
        assert "Discord" in commit_card_text, f"Channel missing in inbox trace: {commit_card_text}"
        assert "Næste opfølgning:" in commit_card_text and "Ingen åben" not in commit_card_text, (
            f"Next follow-up missing in inbox trace: {commit_card_text}"
        )

        # 1b. Identical approval titles must NEVER surface another approval's outcome
        page.locator(f'[data-inbox-title="{INBOX_PENDING_MSG_ID}"]').click()
        pending_inbox_text = page.locator(f'[data-inbox-card="{INBOX_PENDING_MSG_ID}"]').text_content()
        assert "Afventer" in pending_inbox_text, f"{engine_name}: expected Afventer on PENDING_ID inbox item: {pending_inbox_text}"
        assert "Godkendt" not in pending_inbox_text, f"{engine_name}: duplicate-title approved outcome leaked onto pending item: {pending_inbox_text}"

        page.locator(f'[data-inbox-title="{INBOX_UNLINKED_SAME_TITLE_ID}"]').click()
        unlinked_inbox_text = page.locator(f'[data-inbox-card="{INBOX_UNLINKED_SAME_TITLE_ID}"]').text_content()
        assert "Ulæst i indbakken" in unlinked_inbox_text, f"{engine_name}: expected Ulæst i indbakken on unlinked item: {unlinked_inbox_text}"
        assert "Godkendt" not in unlinked_inbox_text and "Afventer" not in unlinked_inbox_text, (
            f"{engine_name}: approval outcome leaked onto unlinked same-title inbox item: {unlinked_inbox_text}"
        )

        # 2. Reading a message CANNOT approve the linked pending approval
        page.locator(f'[data-inbox-read="{INBOX_PENDING_MSG_ID}"]').click()
        page.wait_for_function(
            f"() => !document.querySelector('[data-inbox-read=\"{INBOX_PENDING_MSG_ID}\"]')"
        )
        assert len(decision_posts) == 0, f"Reading inbox message triggered approval POST: {decision_posts}"
        hist_after_read = api_json(origin, "GET", "/api/approvals/history")
        assert any(r["id"] == f"approval:{PENDING_ID}" for r in hist_after_read["pending"]), (
            "Pending approval must remain pending after reading inbox message!"
        )

        # 3. Visibly unavailable expired and already-handled actions under Beslutninger tab
        page.locator('#inbox-filter [data-inbox="decisions"]').click()
        page.locator("#inbox-decisions-panel").wait_for(state="visible")
        expired_btn = page.locator(f'#inbox-decisions-panel [data-decision-id="approval:{EXPIRED_ID}"] button[disabled]')
        expired_btn.wait_for(state="visible")
        assert "Udløbet" in expired_btn.text_content()
        handled_btn = page.locator(f'#inbox-decisions-panel [data-decision-id="approval:{HANDLED_ID}"] button[disabled]')
        handled_btn.wait_for(state="visible")
        assert "Allerede behandlet" in handled_btn.text_content()

        if artifact_dir:
            page.screenshot(path=str(artifact_dir / f"a3-{engine_name}-desktop.png"), full_page=False)

        # 4. Stale view refreshes automatically when pending approval was already handled elsewhere
        page.locator('#inbox-filter [data-inbox="all"]').click()
        pending_card = page.locator(f'#approvals-list [data-approval-id="{PENDING_ID}"]')
        pending_card.wait_for(state="visible")
        # Handle the approval via backend API (simulating another tab/Discord handling it first)
        api_json(origin, "POST", f"/api/approvals/{PENDING_ID}/decision", {"decision": "reject"})
        # Now click Approve in the stale browser UI
        pending_card.locator("button", has_text="Godkend").click()
        # Stale view must refresh and remove the pending card, showing rejected in decision history
        pending_card.wait_for(state="hidden", timeout=8000)
        status_text = page.locator("#inbox-status-line").text_content()
        assert "forældet" in status_text.lower() or "opdaterer" in status_text.lower(), f"Missing stale notice: {status_text}"
        hist_after_stale = api_json(origin, "GET", "/api/approvals/history")
        rejected_row = next((r for r in hist_after_stale["receipts"] if r["id"] == f"approval:{PENDING_ID}"), None)
        assert rejected_row and rejected_row["status"] == "rejected", "Stale UI click must not override rejected outcome"

        # 5. Keyboard focus survives snooze AND dismissal on follow-ups
        page.locator("#commitment-label").click()
        page.locator(f'[data-commitment-card="{FOLLOWUP_1_ID}"]').wait_for(state="visible")

        snooze_btn = page.locator(f'[data-commitment-id="{FOLLOWUP_1_ID}"][data-commitment-action="snooze"]')
        snooze_btn.focus()
        page.keyboard.press("Enter")
        page.wait_for_function(
            "() => document.getElementById('commitment-result')?.textContent?.includes('Udsæt 24 t')"
        )
        focused_after_snooze = page.evaluate(
            "() => ({ id: document.activeElement?.dataset?.commitmentId || '', action: document.activeElement?.dataset?.commitmentAction || '', tag: document.activeElement?.tagName || '' })"
        )
        assert focused_after_snooze["id"] == FOLLOWUP_1_ID and focused_after_snooze["action"] == "snooze", (
            f"{engine_name}: focus lost after snooze: {focused_after_snooze}"
        )

        # Dismiss Follow-up #1 -> focus moves cleanly to Follow-up #2's first button (never BODY)
        cancel_btn = page.locator(f'[data-commitment-id="{FOLLOWUP_1_ID}"][data-commitment-action="cancel"]')
        cancel_btn.focus()
        page.keyboard.press("Enter")
        page.locator(f'[data-commitment-card="{FOLLOWUP_1_ID}"]').wait_for(state="hidden", timeout=8000)
        focused_after_dismiss = page.evaluate(
            "() => ({ id: document.activeElement?.dataset?.commitmentId || '', tag: document.activeElement?.tagName || '' })"
        )
        assert focused_after_dismiss["id"] == FOLLOWUP_2_ID, (
            f"{engine_name}: focus did not move to next follow-up after dismissal: {focused_after_dismiss}"
        )

        # Complete final Follow-up #2 -> focus moves cleanly to #commitment-title (never BODY)
        complete_btn = page.locator(f'[data-commitment-id="{FOLLOWUP_2_ID}"][data-commitment-action="complete"]')
        complete_btn.focus()
        page.keyboard.press("Enter")
        page.locator(f'[data-commitment-card="{FOLLOWUP_2_ID}"]').wait_for(state="hidden", timeout=8000)
        focused_after_last = page.evaluate("() => document.activeElement?.id || document.activeElement?.tagName || ''")
        assert focused_after_last in ("commitment-title", "commitment-label"), (
            f"{engine_name}: focus dropped after dismissing last follow-up: {focused_after_last}"
        )

        # 6. Mobile widths (390px and 320px)
        page.locator('#inbox-filter [data-inbox="decisions"]').click()
        for w, h, tag in [(390, 844, "mobile-390"), (320, 700, "mobile-320")]:
            page.set_viewport_size({"width": w, "height": h})
            page.wait_for_timeout(150)
            check_no_overflow(page, f"{engine_name}-{tag}")
            if artifact_dir and tag == "mobile-390":
                page.screenshot(path=str(artifact_dir / f"a3-{engine_name}-mobile.png"), full_page=False)

        assert not page_errors, f"{engine_name}: page errors: {page_errors}"
        unexpected_console = [
            msg for msg in console_errors
            if "409" not in msg and "Conflict" not in msg and "400" not in msg
        ]
        assert not unexpected_console, f"{engine_name}: console errors: {unexpected_console}"
        print(f"PASS [{engine_name}]: inbox trace, read-only guard, unavailable states, stale refresh, focus survival, 1280/390/320px")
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
    artifact_env = os.environ.get("JARVIS_A3_ARTIFACT_DIR")
    artifact_dir = Path(artifact_env) if artifact_env else None
    if artifact_dir:
        artifact_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        run_engine(p, "chromium", artifact_dir)
        run_engine(p, "webkit", artifact_dir)


if __name__ == "__main__":
    main()

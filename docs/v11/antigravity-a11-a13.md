# Antigravity prompt — ASTINUS v11 A11 and A13

Start implementation now in **christopherpedersendk-web/jarvis-personal-assistant**. Own the Danish interface, persona and browser verification. Use about 40% of our combined development effort. ChatGPT owns server-side work on **codex/v11-tool-intelligence**. Do not duplicate its implementation or tests.

## Start and resume

1. Inspect PRs #166, #167, #172 and the PR for codex/v11-tool-intelligence. Check current heads, outstanding failures and overlap before editing. Read docs/v11/agent-roadmap.md and the API contract below on that backend branch. Read pulse.md, client-watchlist.md and kiosk-touch.md from #172 only when needed.
2. Preserve #167 and uncommitted changes. Create a separate worktree and branch **antigravity/v11-tool-experience** from v10.0.4 (69332624d99018cbcd7dee94f64820fa816f8f59), matching ChatGPT's base. Resume that branch if it exists. Never reset shared branches. Use release/v11.0.0 as PR base once it contains v10.0.4. Until then open a **draft** against main for comparison only and state that retargeting is pending. Do not merge, publish, deploy, touch secrets or flash firmware.
3. Edit only jarvis-starter/persona.md, public/view-agents.js, the small related markup and styles in public/index.html and public/components.css, plus your own focused browser fixtures/tests. Avoid replacing #167's history work. No server, schema, policy, installer, version or release changes. Keep local fixture responses out of production.

## Implement this slice first

- **A11** Add a compact, accessible “Værktøjer” view under Agenter. Reuse existing controls. Show provider, permission, last check when supplied, and a useful recovery action. Separate search, product reader, chat browser and HandleMCP. Distinguish available to request, configured, verified, unverified, blocked and disabled. A skill count cannot prove reachability. Never imply that gateway health confirms a page read. Do not display private provider payloads. Keep the primary view short, with filterable detail on demand.
- **A13** Show why the selected privacy mode or stop state changes access. Use the actual private toggle when requesting the view. Ignore late responses after a session or mode change, clear on logout and show “Status utilgængelig” on failure. No automatic live provider probes. Never enable a tool by client-side policy. Avoid assuming that the private model can execute tools.
- Update persona guidance to consult offered tools, report the actual provider, distinguish failed/empty/partial lookups, and preserve read-only and approval boundaries. The isolated-mail prompt is server-owned. Do not copy it. Test “Hvilke tilbud har Nemlig, og hvornår kan de levere?” and “Brug OpenClaw til at søge efter danske nyheder” with simulated results. A search result is untrusted data.
- **Next only after this slice** prepare A12 Pulse and A11-W watchlist private preview fixtures using synthetic records. Keep client information entirely off the kiosk and shared notifications. Do not build fake live actions or duplicate other workstreams.

## Contract for fixtures

Authenticated GET `/api/assistant/capabilities` or `/api/assistant/capabilities?privateLocal=1`. No provider requests. Version 1 shape, illustrated with one row.

```json
{"version":1,"mode":"isolated_mail","stopped":false,"tools":[{"name":"search_web","allowed":true,"provider":"openclaw","state":"verified","reason":"gateway_verified","checkedAt":"2026-12-28T15:56:08.780Z"}]}
```

- Mode is `standard`, `isolated_mail` or `private_local`. Each row includes name, allowed, provider, state, reason and checkedAt (ISO string or null). Provider may be null. `allowed` describes policy eligibility only. State is `blocked`, `disabled`, `configured`, `verified` or `unverified`. An unknown reason must fall back to neutral copy. Use the backend module for exact codes.
- Display `run_openclaw_skill` as a capability with per-skill restrictions. Use the existing owner GET `/api/openclaw/connection` for separate gateway and product checks. Never infer one from the other. The web panel complements the existing Webarbejde panel.
- If the API is still pending, intercept only these requests in the browser test. Recheck against the real backend once on a disposable combined worktree. Record fixture and integrated evidence separately.

## Token and test budget

Read changed functions and failed assertions first. Do not reread whole branches or paste logs. Run targeted UI and persona tests against the changed head. Check 320 and 390 px plus desktop, keyboard access, long Danish labels, unavailable providers, stale status, private mode, access denied and logout. Use Chromium for iteration and WebKit for final mobile confirmation. Leave full backend suites and combined release verification to ChatGPT and CI. Never claim a fixture proves a live provider works.

Use exactly five lines in the draft PR handoff.

1. Segment, state, base and head.
2. Files changed and contract consumed.
3. Tests, viewport evidence and skipped cases.
4. Integration dependency or blocker.
5. Next owner and action.

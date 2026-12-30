# ASTINUS 10.6 — whole-application responsive UX
Owner confirmed 30 December 2026: the redesign covers **all Astinus web
views, on phone and PC**, not just the start page or kiosk editor. Builds on
[owner decision](../decisions/2026-12-30-design-data-kiosk.md) and
[C31/A11 API contract](start-page.md). Application baseline 10.5.1,
main 5f8a3d5. This is a scope and release gate, not implemented UI evidence.

## Product scope and layout
One Danish visual language, one source of truth per workflow. Same functionality
on both viewport classes; presentation differs. Keep desktop persistent compact
left navigation, optional secondary detail pane and comfortable reading widths.
Mobile has stable small bottom navigation plus accessible More, one primary
column, collapsible secondary details, safe-area/keyboard-aware composer and
visible save/review controls; no horizontal page overflow or hover-only features.
Tables may scroll within a labelled region or become labelled stacked rows;
retain every field and action. Preserve theme, contrast, long Danish labels,
visible focus, 44px touch targets, semantic labels, browser history and scroll
restoration. No duplicated forms/IDs, automatic actions or silent draft loss.

Navigation is a proposal for A11: add distinct `?view=start` for the AI-first
overview (default for clean launch); keep explicit `?view=home` as legacy
I dag/plan/chat, including `attention=1`, source and search context. Existing
`?view=food&tab=...`, `?view=home-network`, `?view=agents&tab=...` and aliases
remain valid. Do not repurpose legacy URLs for a different workflow.
No duplicate approval queues or composer; keep the existing conversation and
state across navigation. Primary destinations: Start, Planlægning/Samtale,
Beslutninger, Mad & indkøb, Hjem & netværk, Agenter & indstillinger; mobile may
group secondary destinations in More. The owner can find every existing control.

## Coverage inventory and work packages
Derived from 10.5.1 index.html, gui-navigation.js and the existing view modules.
For each row, record changed paths, desktop/mobile screenshots (synthetic),
real-route fixture evidence and result PASS/FAIL/NOT VERIFIED on exact SHA.
No feature removal or provider behavior change is authorized by UX approval.

| ID | Owner | Coverage and acceptance | Status |
| --- | --- | --- | --- |
| A11 | Antigravity | Start + shared shell: AI priorities, chat entry, pending count and stop state from C31; desktop/mobile navigation, expiry and logout | Pending |
| A12a | Antigravity | I dag / chat, search, planner, tasks, calendar and follow-ups, approvals/receipts, Pulse, daily briefing; existing source links, one composer, review-only vs execution distinctions | Pending |
| A12b | Antigravity | Food meals tab: week plan, shopping list, recipes, inventory revision, grocery comparison/offers, pending carts, supermarket checklist; draft edits and explicit decisions | Pending |
| A12c | Antigravity | Food watches and receipts tabs: price monitoring, gifts, subscriptions, receipts, finance radar and deadline scanner; clear detail/edit states | Pending |
| A13a | Antigravity | Home/network: Sonos, Hue, sensors, Pi-hole/network/security, LAN-agent config, document vault, energy/deadlines, cross-module intelligence/day plan; preserve expected action parameters and readback | Pending |
| A13b | Antigravity | Agents overview/hub: tool evidence, memory, professional watchlist, OpenClaw, playbooks, subagents, automations/webhooks, conversation archive, agent/GitHub/Flow/task bus; bounded status, no auto submissions | Pending |
| A13c | Antigravity | Integrations: email, calendar, notifications, MCP policy and model routing; setup versus verified live capability, no secret echo or auto-grants | Pending |
| A14a | Antigravity | Kiosk web designer: retain KUX-01–06, target scopes, drafts, simulation isolation and legacy firmware warning; responsive editor | Pending |
| A14b | Antigravity | Security/backup/settings: diagnostics, vault, passkeys, backups, audit, configuration, Movia, AI settings, stop/cost, updates, quiet time, reports, Discord; maintain confirmations and sensitive fields | Pending |
| C32 | Codex | Contract review: actual authenticated start route, repeated GETs, no provider poll or history write, stop, privacy, expiry/navigation; integration with UI when available | Partial (backend test only) |
| C33 | Codex | Combined contract/regression review; explicit gaps, fix confirmed backend issues only; prepare isolated combined candidate after UI evidence | Pending |

A12 subdivisions are one task at a time; the later IDs are work packages, not
claims of completion. Antigravity may split by view on separate branches as long
as every row is tracked. Reuse existing view modules and style tokens. Codex
owns server APIs and shared docs; Antigravity owns UI, CSS, JS navigation and
browser scripts. Keep unrelated v11 PRs, SQLite migration (10.7), new agent
logic (10.8) and ESP32 firmware PR #194 outside this candidate.

## Test and release gate
- [ ] Every coverage row above PASS or explicitly scoped out by owner;
  no unexplained hidden/lost controls or unimplemented navigation route.
- [ ] Chromium and WebKit at 320, 390, 1024, 1280 px; screenshots per row and
  viewport class, keyboard-only navigation, focus, long text, zoom, mobile
  orientation/viewport resize and safe-area behavior. Test actual iPhone
  separately; browser emulation is not a physical acceptance.
- [ ] Navigate to each canonical view/subtab from Start and mobile More,
  reload, Back/Forward, old aliases, source IDs, attention deep links,
  settings search and direct drawer/section links. No invalid URL fallback
  or loss of chat/draft state. Include slow async responses during route
  switch and logout; stale or cross-owner data cannot reappear.
- [ ] Real local server with disposable synthetic data: /api/assistant/start
  is owner-only and no-store; fixed links retain meaning; one summary read
  per opening/refresh (coalesce duplicates), bounded expiry-based read only
  while visible, abort/ignore stale requests; never trigger model or tool
  polls by rendering. No service worker/browser persistence of private start
  data; no auto-send. Clear on logout/session loss; unknown count not zero.
- [ ] For each mutable workflow check explicit owner intent, cancel,
  stale/concurrent edits, error/offline/unknown semantics, single dispatch
  and no retry on uncertain outcomes. No new grants or provider writes
  merely by opening a view. Keep disabled or unavailable states honest.
- [ ] Regression for existing 10.5.1 KUX, mobile Safari navigation, approvals,
  privacy, backup, deployment diagnostics and security. Tests use synthetic
  providers, no real purchase/action, firmware/production unchanged.
- [ ] Exact combined GitHub CI, route/browser evidence, version/cache and
  compatibility checks; separate candidate branch/draft PR. No tag/merge/
  deploy until separate owner authorization. Physical kiosk/Hue/Sonos/Movia,
  iPhone and host acceptance remain distinct from browser fixtures.

## C32 initial evidence
On the C31 source tree plus the new focused HTTP regression, a disposable
local-only server renders Start three concurrent times, compares the count with
the real approval summary, checks unchanged chat history, sets synthetic global
stop and confirms two further reads respect it. The network instrumentation
records zero outbound calls. This proves backend request behavior for the
fixture, not browser-side request coalescing or real provider behavior.
Remaining C32: verify UI wiring against real routes when A11 is available.

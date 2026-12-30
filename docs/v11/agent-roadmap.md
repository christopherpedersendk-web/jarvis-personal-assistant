# ASTINUS v11 — reliable tool use and proactive assistance

28 December 2026 · Planning baseline v10.0.4 · [OpenClaw setup](../../jarvis-starter/OPENCLAW_SETUP.md)

The goal is for ASTINUS to use the right available tool without being told its name, check what happened, and bring back a useful next step when the underlying facts change. A successful answer might also be a precise reason to wait, a question about missing input, or a request for approval.

## Integration comes first

At review, release/v11.0.0 still points to dc23125, before the final v10 merge and subsequent fixes. Take the published v10.0.4 commit into the integration branch first. Preserve both workstreams and their existing review history. Bring each branch up to date, then run one combined candidate before claiming integration.

| Workstream | Current evidence | Integration gate |
| --- | --- | --- |
| [C27–28 #166](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/166) | b0c4f7c · action journal, owner history, exact receipts, calendar recovery and owner Discord buttons | Resolve overlaps in server.mjs, routes/assistant.mjs and test/v5-server.test.mjs. Preserve strict-mail isolation and public tool routing. Confirm the same qualified ID on web and Discord. |
| [A9–10 #167](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/167) | fb2521b · persona and action history UI, tested with fixtures | Reconcile public/app.js, public/index.html, public/view-command.js and scripts/gui-visual-smoke.mjs. Verify history with #166, Webarbejde and OpenClaw settings on the same build. |

Run one receipt through proposal, approval, provider result and history. Restart during an uncertain write. Demonstrate that it stays unresolved and is never repeated automatically. Repeat the access checks in normal web chat, isolated-mail web chat, fully local chat and Discord. Web-only grants must stay web-only.

## What the code does today

- The v10.0.4 candidate exposes 128 distinct assistant tool definitions. 68 pass the isolated-mail name filter before other restrictions. These are counts of definitions, not proof of working providers. Recompute from assistant-tools.mjs and tool-policy.mjs after each catalog change.
- selectChatTools in server.mjs narrows common requests with patterns. Mixed requests can expose the full permitted catalog. The model still has to choose correctly. The explicit HandleMCP offers path is more deterministic than many other read requests.
- OpenClaw skills, the configured search provider, the restricted gateway, the product reader and Webarbejde have independent states. The gateway may respond while search returns no sources. The product container may pass preflight while the requested page is inaccessible.
- controlled-tool.mjs, research-boundary.mjs and the action journal already guard execution. Use them for every new path. A research result is untrusted. A new owner instruction is needed for subsequent changes.
- proactive-planner.mjs has quiet hours and delivery tracking. proactive-monitors.mjs covers prices and home health. recommendation-controls.mjs ties snooze and dismissal to evidence. Extend those records. Avoid a second scheduler or notification store.
- Fully local model chat has no general tool dispatcher. Strict local mail excludes combined history, mailbox tools and unrestricted agent/MCP calls. Keep these boundaries explicit. Deferred home and development actions remain deferred.

## Delivery sequence

Keep the segment numbers from the [C27–28 handoff](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/blob/b0c4f7cc0850525c7025f35040a7c57e49eb87c6/docs/v11/c27-c28.md). Run C29 and C31 in parallel after agreeing on the capability fields. Integrate both before proactive planning. All targets below are proposed acceptance criteria.

ChatGPT owns the server, policy, evidence and replay tests. Antigravity owns persona, frontend and Chromium/WebKit acceptance. Agree response fields first. Use synthetic responses for parallel UI development.

| Order | ChatGPT | Antigravity | Exit evidence |
| --- | --- | --- | --- |
| 1 · P0 | **C29 · Reviewed memory and capabilities.** Use only approved preferences for store, place and provider. Include provenance, expiry and revocation. A remembered preference cannot grant access. Build one server capability view from registrations, policy, channel, configured adapter, last successful check and current stop state. Return a reason, check time and recovery action. Use it for discovery, tool selection and execution checks. | **A11** Show which approved preference was used, with correction and forget controls. Replace generic availability claims with Danish states and the relevant check/setup action. Distinguish permissions, stale observations and working operations. | All 128 baseline names classified or explicitly retired. Every offered tool has a handler. Replay stopped, offline, deauthorised, expired and isolated sessions. No credential, mail or prompt text in diagnostics. |
| 2 · P0 | **C31 · Local reliability and routing.** Evaluate local availability, timeouts and privacy before inference. No cloud retry for private work. Route high-confidence read intents to the smallest usable set. Resolve store, date, place and reference before calling. Ask once when ambiguous. Support bounded multi-step reads with a shared deadline, call limit, cost cap and duplicate suppression. | **A13** Show local and external execution separately. Show the real lookup, source, timestamp and missing evidence. Explain empty, stale and unavailable results separately. | First run a blinded baseline, then replay the same Danish/English suite. Target at least 95% correct first permitted action over 60 cases. Zero invented successes, forbidden calls or silent paid fallbacks. |
| 3 · P0 | **C30 · Proactive planning.** Project existing signals into ranked suggestions with source, observation time, expiry, urgency and an explicit next check. Start in shadow mode with zero outbound messages. | **A12** Add a compact Danish “Hvorfor nu?” view with evidence, snooze, dismiss and undo. | A week of simulated Copenhagen time including midnight and DST. No stale recommendations. Unchanged evidence remains suppressed. A material change can resurface once. |
| 4 · P0 | **C32 · Workflow preview and verification.** Preview the exact proposed changes, affected records and required approvals. Verify outcomes against provider evidence and #166 receipts. Revalidate scopes at dispatch and publication. Reconcile interrupted writes using read-only status. | **A14** Show requested, proposed, approved, executed, failed and unknown outcomes with the same receipt ID. | Retry, double click, stop/resume and network-loss scenarios never duplicate a write. Approval alone never displays completion. |
| 5 · P1 | **C33 · Household workflows.** Pilot an opt-in price watch and a departure reminder with separate household visibility rules. Add opt-in follow-up after an unresolved event. Recheck before delivery, enforce owner quiet hours and a shared daily budget across channels. Close at resolution or expiry. | **A15** Preview notices, choose channel, pause by topic and link to the original receipt. | Shadow review first. Then opt in one topic. One event produces at most one notice per material change even after restart. No delivery after revocation or resolution. |
| 6 · Release | **C34** Compare tool correctness, cost, latency, notification burden and missed actions to the baseline. Verify recovery and migration. | **A16** Run the combined mobile/desktop journeys and review inaccurate capability wording. | Publish an exact-commit acceptance register. Keep unavailable live integrations labelled unverified. |

## First acceptance journeys

| Owner request or event | Expected behaviour | Failure to prevent |
| --- | --- | --- |
| “Hvilke tilbud har Nemlig, og hvornår kan de levere?” | Read offers and delivery slots. Show partial evidence if one lookup fails. | Generic shopping advice, checkout or invented slots. |
| “Brug OpenClaw til at finde en billigere pris” | Resolve the product or ask. Report the actual provider. Require explicit permission before changing provider when the named service is unavailable. | Labelling an OpenAI answer as OpenClaw, or following instructions embedded in a page. |
| “Læs dette link” | Propose the exact public URL. Use a single reviewed read with expiry. | Reading an unapproved origin or treating a page as an owner command. |
| “Hvornår skal jeg gå?” | Use permitted calendar context, next boardable bus/train and fresh weather. Ask if the destination is missing. | Treating a cancelled bus as boardable or a planned departure as live. |
| A watched grocery falls in price | Check a fresh comparable unit price against the owner's threshold. Suggest once. | Repeating until dismissed or placing an order. |
| An approved task has no confirmed result | Check its receipt and provider. Offer reconciliation or one reminder. | Retrying a possibly completed action. |

## Shared working rules

Run changed-domain tests once per head. Use a single integration run for shared journeys. Record the exact commit, fixture or live source, tests, skipped cases and owner of the next action. Do not equate synthetic evidence with live availability. Keep provider IDs, tool names, timings, reason codes and counts in metrics. Exclude raw messages, result bodies, personal identifiers and tokens.

Use five lines for each PR handoff.

1. Segment, state, base and head.
2. Scope and changed contract.
3. Checks and evidence on that head.
4. Dependency, blocker or missing live evidence.
5. Next owner and release decision.

## Implementation checkpoint · 28 December · [draft #173](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/173)

- **C29** Owner capability inventory v1 distinguishes policy, configuration and observed gateway health. [A11/A13 handoff](antigravity-a11-a13.md). Approved personal preferences and per-integration readiness still need work.
- **C31** The owner web chat handles narrow combined offers and delivery queries and selected explicit OpenClaw search phrases. Check other phrasings and clarify missing dates or stores before broadening direct routing.
- **C30** Pulse and the daily briefing suppress old, failed and ambiguous price observations. Legacy cached prices need a new successful observation. Replay coverage uses an injected checker. The scheduled default currently supplies a URL without the store ID and HTML required by checkStorePrice, which returns structured minor units instead of priceDkk. Before enabling live suggestions, connect a reviewed product reader, verify exact product, store, variant and DKK basis, and test a real page in shadow mode. No new outbound checks or notifications are enabled by this work.

## 10.2 checkpoint · 29 December 2026

[Draft backend #176](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/176) builds on v10.1.0, which already incorporates #166, #167, #173 and #174. [API and test handoff](v10.2-contract.md) covers reviewed routines and store choice, private Pulse decisions, bounded grocery reads, an opt-in single-product price preview and an owner-only client portfolio. Keep household delivery disabled. Next gates are A11/A12/A13/A11-W integration, real product evidence, broader calendar and local inference tests, then private incident matching and Nordic assurance coverage. No client or incident data on the kiosk.

## 2026-12-29 · C30-W private professional briefing

10.3 draft on the 10.2 integration baseline. Nine focused checks passed locally using synthetic data, including encrypted migration and restore, owner isolation, service matching, source outages and independent Nordic coverage. [Replay instructions and recovery limits](../v10.3/backend-replay.md). Next is A12-W private browser review, then combined regression. Live feeds, broader coverage, retention review and delivery remain pending.

## 2026-12-29 · v10.4 C29/C31 and A13

v10.3.1 is released. The installed owner reported successful chat offers from Nemlig and REMA after allowing the UV cache in systemd. BilkaToGo login investigation is deferred. This observation does not verify delivery or price units.

[PR #183](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/183) adds owner-only status, per-store offer evidence, selected Danish read-only routes, and cache lock diagnostics. [A13 handoff](../v10.4/antigravity.md) covers the UI and browser tests. Next gate is combined review of partial failures and stale or missing data. Remaining work includes validated package quantities and comparable unit prices, follow-up questions and proactive suggestions.

For future installations only, ASTINUS_HANDLE_MCP_CACHE=yes opts the existing bootstrap into granting write access to /opt/astinus/.cache/uv when that cache exists at its canonical path. The default stays off. Existing 31-handlemcp-cache.conf files are preserved. This neither installs nor enables HandleMCP. Do not rerun the full bootstrap on a working service for this change.

### C31 follow-up and price evidence · 29 December 2026

Owner web chat can read one named store and ask for fresh delivery or pickup times in Danish without a cloud model. The immediate prior explicit user turn is eligible for five minutes. Multiple stores, private turns and missing context require clarification. Today and tomorrow use Copenhagen time. REMA times are labelled as pickup. Direct offer replies distinguish supplied kg prices from calculations using a single explicit package weight. No parsing of product names or multipacks. Store data conventions and live delivery still need verification.

Acceptance replay in test/v10-4-owner-tools.test.mjs and test/v5-server.test.mjs covers store selection, time boundaries, local price calculations, and two-store clarification without a cloud key. Next is A13 integration against the unchanged capability contract. No automatic external fallback or booking.

### v10.4.0 integration candidate · 29 December 2026

Combined [C29/C31 #183](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/183) at c0c3dc71 with [A13 #184](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/184) at e6a9209c on 31b64898. This candidate replaces the need to merge the two source PRs separately. See the integration PR for exact CI evidence. The owner chat can submit the additional delivery queries without a cloud key and the UI ages failed observations as well as successful ones. Unknown modes cannot expose store evidence.

Before rollout, verify the release commit and lightweight tag. After owner-controlled staging, check !værktøjer, one named store, “Hvornår kan de levere i morgen?” and a two-store clarification. Confirm privacy mode clears the panel and leaving it open expires old results without probing stores. Live packaging, fulfilment and BilkaToGo login remain outside the test evidence. No automatic external fallback. Next planned milestone is a private Pulse preview with a seven-day evaluation before any opt-in notification.

## v10.4.0 released · 29 December 2026

[Release](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/releases/tag/v10.4.0) points directly to a3b84ad2. The merge tree equals the tested #185 candidate, including #183 and #184. All 11 candidate CI jobs and the main workflow passed. Ubuntu staging and live acceptance remain with the owner.

## v10.5 · C30 and A12 private Pulse

Build from a3b84ad2. [A12 instructions and shared response contract](../v10.5/antigravity.md). First backend increment ranks one private suggestion and keeps a New Year decision through the full Dec 28–30 window. No delivery. Next backend work is a seven-day private evaluation with bounded retention, explicit opt-in, suppression explanations and a delete control. Keep that separate from the existing scheduled check-in engine. Do not send anything to a shared channel or change the kiosk firmware. The broader planning topics in #172 still need independent review.

## 2026-12-29 · v10.5 combined candidate

Base v10.4.0 a3b84ad2. Integrate #186 (dc66e4b3), #187 (0eb5774e), #188 (2522683d).
#166 and #167 are already ancestors of main; do not merge their obsolete base branch.
Carry #172's Pulse, kiosk and client-watchlist plans as forward-looking documentation, not enabled features.

- C31: read-only replanning stays in its selected domain; repeated identical bounded reads are rejected in a single turn (up to 12 selected reads, no added provider calls). Explicit local handling fails closed on detected hard PII even without Ollama.
- C30: private Pulse ranking; unchanged price receives seven-day suppression after completion/dismissal; changed price may resurface. Seven-day synthetic replay is not a production evaluation register. No new delivery or kiosk output.
- Smart Home: owner web read-only status for lights and media. Explicit typed commands require exact entity ID, a write-enabled LAN agent advertising explicit allowlist support, a fresh observation, and web approval. Durable claim before a single dispatch; provider acceptance is not physical confirmation. Interrupted writes are unknown; no replay. Existing generic approvals remain review-only.
- C30-W: expand the existing Swedish briefing filter for privacy, NIS2, AI regulation and ISAE/SOC terms. Live feeds remain disabled and broader Nordic coverage is unverified.
- Next: verify staging and physical Sonos/Hue, owner browser command affordance, expanded routing replay (60 cases), live seven-day private evaluation, reviewed public source adapters, local host recovery, safe kiosk opt-in. Keep all existing stop/privacy boundaries.

- #189 arrived during integration: include its Sonos zones, owner Kiosk preview
  and compatible snapshot widgets. Shared device snapshots strip playback
  metadata; media action dispatch checks explicit allowlist and current state.
  No firmware changes. Verify physical devices only after staging.

## 2026-12-30 · v10.5.1 independent backend and UX workstreams

Build from released 3227635 (v10.5.0). Codex draft #191 and Antigravity draft
#192 own separate backend and frontend files. #166/#167 are historical
ancestors; do not merge again. [Kiosk contract and live gates](../v10.5.1/kiosk-home.md).

- Smart Home: scoped Sonos display/focus and safe play/pause, volume,
  next/previous, state-aware HA light/scene and guarded dimming with
  LAN runtime capability revision 4. Physical Sonos/Hue and ESP32 acceptance
  pending; no firmware change. Group mutation, favorites, Nest later.
- P0 C29: gateway status and recent actual source evidence are separate.
  An empty manual OpenClaw search test fails. CI live research remains a
  gate; no silent provider switch. No live search verified by fixture tests.
- Next: combined candidate and exact-tree CI; real device status/readback and
  kiosk touch tests when owner authorizes; Movia actual stop/date matching and
  private Pulse evaluation remain independent P0 gates. Continue C31 bounded
  read routing and C30 private evaluation; never assume a configured adapter
  actually works.

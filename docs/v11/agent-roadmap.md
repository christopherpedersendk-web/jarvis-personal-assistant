# ASTINUS v11 — reliable tool use and proactive assistance

28 December 2026 · Planning baseline v10.0.4 · [OpenClaw setup](../../jarvis-starter/OPENCLAW_SETUP.md)

The goal is for ASTINUS to use the right available tool without being told its name, check what happened, and bring back a useful next step when the underlying facts change. A successful answer might also be a precise reason to wait, a question about missing input, or a request for approval.

## Priority milestone — [ASTINUS Pulse](pulse.md)

Before the family leaves, can ASTINUS see that rain is likely during the school run and quietly put “Husk regntøj til børnene” on the hallway kiosk? Can it recognise an upcoming D&D session and privately offer a rules refresher? Can it decide that nothing is useful right now?

**C30/A12** own the periodic check, tool selection and private preview. **C33/A15** own opt-in delivery to the kiosk and other channels. C29 supplies approved routines and preferences. C31 checks tool availability and local privacy. C32 handles requested follow-up actions. C34/A16 verify the [six household scenarios and silence tests](pulse.md#acceptance-scenarios) on a combined build. No new scheduler or automatic purchases.

## Priority milestone — [Kiosk touch controls](kiosk-touch.md)

The hallway screen should let the household turn off selected lights and pause or resume music without opening a phone. An authenticated owner can review and decide eligible proposals. Pulse can offer “Senere” on a shared reminder without granting authority over unrelated tasks.

**C32-K/A14-K** build scoped actions, owner verification and the 480×320 interaction preview. **C33-K/A15-K** connect Hue, Sonos and Pulse to the device. **C34/A16** gate release on provider readback, duplicate-tap tests, privacy and a physical panel check. The K suffix denotes a kiosk work package inside the existing segment.

## Priority milestone — [Client watchlist and Nordic assurance briefing](client-watchlist.md)

Every morning, show **Kunder og driftsrisici** for new or changed incidents relevant to the owner's client portfolio and **Nordisk revision og assurance** for wider professional news. Keep the two sections independent. A cloud service outage is a reason to check a dependency, never proof of a client breach.

**C29-W/A11-W** maintain private client, supplier, software and cloud-service relationships. **C30-W/A12-W** match public evidence locally and build the daily report. **C33-W/A15-W** deliver opt-in, time-sensitive notices. **C34/A16** verify coverage, confidentiality, deduplication and recovery. W identifies watchlist work within existing segments. Keep client information off the hallway display and shared channels.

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
| 3 · P0 | **C30 · Pulse evaluation.** Project existing signals into ranked suggestions with source, observation time, expiry, urgency and an explicit next check. Start in shadow mode with zero outbound messages. | **A12** Add a compact Danish “Hvorfor nu?” view with evidence, snooze, dismiss and undo. | A week of simulated Copenhagen time including midnight and DST. No stale recommendations. Unchanged evidence remains suppressed. A material change can resurface once. |
| 4 · P0 | **C32 · Workflow preview and verification.** Preview the exact proposed changes, affected records and required approvals. Verify outcomes against provider evidence and #166 receipts. Revalidate scopes at dispatch and publication. Reconcile interrupted writes using read-only status. | **A14** Show requested, proposed, approved, executed, failed and unknown outcomes with the same receipt ID. | Retry, double click, stop/resume and network-loss scenarios never duplicate a write. Approval alone never displays completion. |
| 5 · P1 | **C33 · Pulse delivery and household workflows.** Pilot an opt-in price watch and a departure reminder with separate household visibility rules. Add opt-in follow-up after an unresolved event. Recheck before delivery, enforce owner quiet hours and a shared daily budget across channels. Close at resolution or expiry. | **A15** Preview notices, choose channel, pause by topic and link to the original receipt. | Shadow review first. Then opt in one topic. One event produces at most one notice per material change even after restart. No delivery after revocation or resolution. |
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

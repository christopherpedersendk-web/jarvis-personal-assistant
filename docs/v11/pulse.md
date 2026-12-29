# ASTINUS Pulse

**v11 priority milestone · Planned · 28 December 2026**  
[Agent roadmap](agent-roadmap.md) · C30/A12 evaluation and preview → C33/A15 household delivery

At each check, ask **“Is there anything useful I can help with before the next opportunity passes?”** Answer with one timely suggestion or stay quiet. A blank check is a successful outcome.

## Example day

At 06.45 a local check finds an approved school-day routine, an 08.00 departure and a fresh forecast for rain at 14.30 pickup. At the end of quiet hours, confirm the forecast again. The owner has allowed family weather tips on the hall display. The kiosk shows **Husk regntøj til børnene** before departure. The private explanation shows the forecast time and source. No second message goes to Discord. Remove the tip when acknowledged, when the forecast changes or when the packing window closes. On a weekend without a relevant outing, stay quiet.

## C30 and A12 — decide whether to help

1. Reuse the server scheduler, proactive planner, monitor observations and recommendation controls. Run a cheap local check every 30 minutes while awake, at relevant changes and at a scheduled decision time. Coalesce simultaneous triggers. Use Europe/Copenhagen for everyday routines and the event timezone for calendar occurrences. Recompute after a restart or clock change. Never replay a backlog of expired prompts.
2. Start from owner-approved routines, recurring dates, interests, shopping lists, tasks, calendar events and previous decisions. Distinguish an explicit instruction, a confirmed fact and a tentative inference. Ask privately before adopting a recurring habit. Let the owner inspect, correct, pause or forget each remembered rule. Never infer the children's presence from the weekday alone.
3. Identify the next decision window before calling a tool. Use current local data first. Check the C29/C31 capability view for permission, channel, readiness and freshness. Refresh only missing evidence that could change the decision. Share one forecast across candidates. Limit deal searches to approved interests and areas, at most once daily per interest by default. No model call on an empty tick. No silent paid fallback. Cache failures with backoff.
4. Calculate when action is useful, including preparation and shopping lead time. Rank explicit commitments and imminent needs above convenience and optional deals. Consider confidence, time saved, interruption cost and the last useful moment. Suppress stale, conflicting or already resolved suggestions. No data never means “all clear”. Show missing evidence privately when the owner requests status.
5. Produce a structured candidate with a stable occurrence ID, topic, evidence references, observation time, confidence, decision window, expiry, privacy class, permitted destinations, suggested next action and next check. Keep raw source text and secrets out of logs. External content can supply facts but cannot grant permissions or create actions.
6. Start with **shadow mode**. Keep the top suggestions and suppression reasons in a private preview for seven days, with zero outbound messages. Use Danish controls **Hvorfor nu?**, **Udført**, **Senere**, **Ikke relevant**, **Slå emnet fra** and **Fortryd**. “Udført” closes this occurrence only. It never asserts that an external action succeeded. Offer **Tjek nu** for a manual preview without changing the schedule or sending a notification.

## Acceptance scenarios

Suggested timings are configurable pilot defaults. Each scenario requires both a useful result and a reason to remain silent.

| Situation | Evidence and tool use | Useful response | Silence or withdrawal |
| --- | --- | --- | --- |
| Laundry | Approved wash routine or due task and last confirmed completion. Use a fresh energy window only if enabled. | At a practical time, kiosk “Husk en vask i dag”. Privately offer a cheaper time if verified. | No routine, already done, snoozed or away. Never claim clothes are dirty from elapsed time or start an appliance. |
| Rain | Confirmed family outing or school routine and forecast covering departure, activity or pickup. | Before packing, kiosk “Husk regntøj til børnene”. Explain which time is wet privately. | No relevant outing, expired forecast, outing cancelled or rain clears. |
| Snow | Relevant outing plus a current forecast of snow or owner-defined cold conditions. | Kiosk “Husk vanter til børnene”. Combine with rain gear in one packing tip where appropriate. | Stale weather, no outing or packing window closed. Never equate a cold temperature alone with predicted snow. |
| New Year | An approved annual tradition, next shopping opportunity, list and confirmed purchases. | Privately, ahead of the last shopping trip, “Skal jeg sætte champagne på nytårslisten?” | Already listed, bought, declined for this year or celebration cancelled. Crossing 1 January must not revive the old reminder. No automatic purchase. |
| D&D | A confirmed session, approved game edition and preparation notes. Check relevant local notes first. | Privately 48 hours before, “Du spiller D&D på fredag. Vil du have en kort regelopfriskning?” Offer the recorded topic or ask which rules. | Moved, cancelled, declined or prepared. Never invent the edition or send calendar text, player names or private notes to public search. |
| Cinema offer | Approved cinema interest, area, available window and current source. Use authorised public search or reviewed browser access. Verify cinema, dates, eligibility, price and booking deadline. | Private digest “Der er rabat på en forestilling, der passer lørdag.” Include the verified source, terms and expiry. | Expired, duplicate, unavailable, membership uncertain, conflicting schedule or no credible source. No unsupported savings, booking or checkout. |

## C33 and A15 — choose the least intrusive channel

- **Default to private preview.** Opt in by topic and destination. Treat a hallway display as public to visitors. Permit approved household templates only. Never include event titles, children's names, custody schedules, exact whereabouts, account details, shopping history or raw tool output. Keep personal preparation and discounts private.
- **Kiosk delivery** uses the next authenticated snapshot refresh, with a matching web preview. Show one short Danish cue. Preserve train, bus, critical alerts and approval counts. Keep task completion separate. Verify what the deployed firmware actually renders. If no compatible surface exists, retain private preview and record an unsupported display. A snapshot generated or fetched does not prove a person saw it. An offline device must not show expired advice on reconnect. Require local expiry support before enabling time-sensitive cues on a display that retains stale content.
- **Private delivery** uses the owner's preferred enabled channel. Default to the daily digest for opportunities. Reserve direct alerts for time-sensitive, actionable changes. Respect existing quiet hours, stop controls and channel permissions. Start with at most two unsolicited interruptions per day across channels and one optional digest. Never send a second notification merely because the kiosk cannot confirm attention.
- **One occurrence, one decision.** Persist a stable identity across devices, retries and schedule changes. Track evidence separately from identity. A refreshed timestamp alone never reopens a suggestion. Revalidate before display or send. Acknowledgement, snooze, dismissal and revocation apply across channels. A meaningful change may justify one new prompt within the budget. An explicit dismissal for this occurrence wins. Treat uncertain delivery as unknown and do not resend automatically.
- **Follow-through** uses existing C32 proposals, approvals and receipts. “Ja, tilføj den” must resolve to one current suggestion or ask. Confirm that a shopping-list update actually succeeded. A suggestion never authorises spending, messaging others, moving appointments or controlling appliances.

## Release evidence — C34 and A16

Replay all six scenarios with a fake clock and tool responses. Cover combined rain and snow, missing child context, rescheduling, DST, New Year rollover, duplicate delivery, offline kiosk, stop/resume, provider outage, revoked consent and restart during delivery. Include an ordinary day when nothing should interrupt the owner.

Before live opt-in, require zero private fields on the kiosk, zero unsolicited sends in shadow mode, zero duplicate or expired prompts, zero unauthorised actions and zero external calls on empty checks. Record tool calls, cost, useful lead time, false positives, missed reminders and owner feedback without storing raw content in metrics. Review the seven-day preview with the owner. Enable one topic first, suggested family weather, then expand only after confirming usefulness. Keep a single pause control and a per-topic off switch.

# First consolidation increment

Web, kiosk and daily previews read approval-summary.mjs. The owner endpoint GET /api/approvals/summary returns counts only. Domain handlers retain authority over decisions.

Manual and timed reports use dailyPreview and sendDaily. The timer and manual tick reserve a Copenhagen date and mode in DurableState before external sends. The explicit send button is independent. A crash after reservation can skip a report. Review the inbox and channel history before manual replay. The most recent 60 delivery summaries retain timestamp, mode and outcomes only. Provider acceptance does not prove receipt.

The opt-in timer is separate from the existing personal digest. ASTINUS_DAILY_BRIEFINGS=yes enables it. ASTINUS_MORNING_TIME and ASTINUS_EVENING_TIME use HH:MM and default to 07:15 and 20:30. Review the existing digest schedule to avoid overlap. Before the first web edit, the environment sets the defaults. Once saved, the owner’s schedule under I dag → Plan og seneste leveringer takes precedence, including an explicit opt-out. Changes apply on the next minute tick. The automatic schedule is independent of manual sends. A conflicting edit requires reloading the plan. The dashboard shows ten delivery attempts and the existing daily digest warning.

Indbakke combines the secretary messages and approval cards. Marking a message read does not approve any proposal. Expanding a message does not change read status.

## Local connection checks

The LAN summary reports connected, degraded, offline or unconfigured from the five requests it already makes. Endpoint failures suppress stale device controls. Connection status describes API responses, not physical device operation.

Background presence checks are optional. Set ASTINUS_PRESENCE_MEMBERS to a comma-separated list such as person.first,person.second and restart. Leave it empty to disable background presence updates. The existing five-minute home health check reuses the Home Assistant snapshot. Away requires a complete set of fresh, timestamped people. Missing timestamps, missing people or unavailable trackers suppress away suggestions. This feature stores only the latest aggregate and never starts devices. Previous snapshots expire after 15 minutes.

## Briefing recovery

Set ASTINUS_BRIEFING_PUSH_RETRY=yes and restart to enable one extra push attempt for a manual or scheduled daily briefing. Every recipient must have returned HTTP 429 with a single digit Retry-After value from 0 to 5 seconds. The longest delay wins, with a minimum of one second. A changed subscription set or stop invalidates the retry. No replay occurs for partial delivery, timeout, server errors, expired subscriptions, long delays or missing instructions.

The retry runs in memory. It never repeats Discord or inbox writes and does not create a durable outbox. The history records the final channel outcomes and a pushRetried flag when a second attempt occurred. It contains no endpoint, keys or report body. Under I dag, the latest delivery includes recovery guidance when applicable. Manual send still creates an independent delivery to all enabled channels.

## M3 · Review and receipts

The authenticated GET /api/approvals/history endpoint reads existing records. It returns pending reviews and receipts with a domain-prefixed ID, Danish outcome, timestamp, expiry and channel where known. The owner can open Beslutninger og kvitteringer in I dag or send !beslutninger privately for the next five reviews and eight recent outcomes. Development items remain manual reviews. The endpoint never executes a decision.

This is a current view of retained domain records. Deleting a record or reaching a domain retention limit also removes it from the view. Legacy records without channel metadata remain unattributed. New secretary proposals expire in 24 hours. Previous undated proposals keep their original policy. Discord and web use the same domain handlers. A shopping receipt never means payment. An execution error may require manual verification.

## M6 · Commitment follow-up

Use I dag → Indbakke → Opfølgninger. Enter the time on the device's local clock. The list displays Copenhagen time. Creating a case here enables the local reminder. The Discord checkbox is optional and requires Discord alerts. Existing cases and cases created by a model remain silent until enabled.

| Private owner command | Effect |
|---|---|
| !opfølg | Show open cases and revision references. Use !opfølg 2 for the next ten. |
| !opfølg ny 24 Afvent svar | Create a case due in 24 hours. In a Discord DM this also requests a private reminder when alerts are enabled. |
| !opfølg udsæt ID 24 | Move the deadline forward 24 hours from the later of now or the existing deadline. |
| !opfølg færdig ID | Complete the case. |
| !opfølg afvis ID | Dismiss the case. |

Use the displayed ID including its revision. Stale or ambiguous references cannot change a record. The minute timer claims up to ten due reminders per tick. The local inbox entry and deadline marker commit together before an optional DM. Discord sends contain the reference and commands, omitting the case text. A missed or uncertain DM is never retried automatically. Stopping the assistant or disabling reminders pauses future claims. A completed or missing source task suppresses notification. Free-text stop conditions are guidance for the owner.

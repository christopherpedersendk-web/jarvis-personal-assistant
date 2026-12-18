# First consolidation increment

Web, kiosk and daily previews read approval-summary.mjs. The owner endpoint GET /api/approvals/summary returns counts only. Domain handlers retain authority over decisions.

Manual and timed reports use dailyPreview and sendDaily. The timer and manual tick reserve a Copenhagen date and mode in DurableState before external sends. The explicit send button is independent. A crash after reservation can skip a report. Review the inbox and channel history before manual replay. The most recent 60 delivery summaries retain timestamp, mode and outcomes only. Provider acceptance does not prove receipt.

The opt-in timer is separate from the existing personal digest. ASTINUS_DAILY_BRIEFINGS=yes enables it. ASTINUS_MORNING_TIME and ASTINUS_EVENING_TIME use HH:MM and default to 07:15 and 20:30. Review the existing digest schedule to avoid overlap. Before the first web edit, the environment sets the defaults. Once saved, the owner’s schedule under I dag → Plan og seneste leveringer takes precedence, including an explicit opt-out. Changes apply on the next minute tick. The automatic schedule is independent of manual sends. A conflicting edit requires reloading the plan. The dashboard shows ten delivery attempts and the existing daily digest warning.

Indbakke combines the secretary messages and approval cards. Marking a message read does not approve any proposal. Expanding a message does not change read status.

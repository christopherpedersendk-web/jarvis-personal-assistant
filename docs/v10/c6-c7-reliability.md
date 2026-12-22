# C6 and C7 · Proactive insights and local AI recovery

## C6 · Read-only warnings

The existing Home insights list uses GET `/api/intelligence/cross-module`. It can show up to five additional cards from the top 24 Today priorities. GET `/api/dashboard` exposes the underlying rows in `todayOverview.priorities`. These checks add no calendar reads over the network, model calls or outbound notifications.

- `calendar_task_overlap` flags a remaining task interval that overlaps an opaque timed event today in Copenhagen. A locked start takes precedence over a planned start. The calculation uses the task's stated duration. It requires fresh complete calendar coverage. Cancelled, transparent, duplicate-ID and all-day events cannot trigger the warning. Adjacent intervals do not overlap. The card omits calendar titles. Silence does not mean the user is available.
- `inventory_expiry` lists up to three unreserved ingredients with positive remaining quantities and a recorded expiry today or within the following two calendar days. It uses the inventory editor's availability calculation. The owner checks stock before deciding what to buy. No change to saved lists or scheduled digest recipients.

## C7 · Running Ollama locally

`GET /api/ollama/status` returns the last observations for the active endpoint and model. `POST /api/ollama/test` reads tags. A reachable tag endpoint alone does not demonstrate successful generation.

| Field | Meaning |
| --- | --- |
| reachable, lastCheckedAt | Latest reported endpoint observation and time |
| modelInstalled | Evidence from the tag list or a successful generation. Null means unknown |
| lastSuccessAt | Last successful local generation for this configuration, preserved through failures |
| consecutiveFailures, retryAt | Generation failure count and earliest time to try another request |

The shared local generation client pauses after two consecutive failures. It starts at five seconds and doubles up to one minute. After each pause one new request probes recovery. No prompt is queued for replay. A successful generation clears the failure count. A successful tag check leaves the pause in place. Observations are in memory and reset on process restart or a detected configuration change. Explicit local chat via the separate chat router rejects incomplete responses and sanitizes errors. It has no generation cooldown. An existing topic digest may still use its deterministic source text on model failure.

## Verification

Run `node --test test/v10-proactive-insights.test.mjs test/v10-ollama-recovery.test.mjs` in jarvis-starter. Simulated calendars, transport and clocks cover the repeated autumn hour, stale snapshots, reservations, recovery, out-of-order results, changed model, interrupted generation and provider stop.

On isolated staging, check the installed model, submit a synthetic private prompt and compare lastSuccessAt. Simulate an unavailable test endpoint and check the pause, recovery and absence of prompt replay. Independently observe network traffic. Do not interrupt a household service for this rehearsal. Real host and model acceptance remain open.

# C30 — private Pulse evaluation (increment; not release acceptance)

Base: foundation #207, 6bce45a. This change is separate from frontend #208.
No version/schema bump, new credentials/scopes, external provider calls,
delivery routes, notification opt-in, or firmware changes.

## Owner endpoint

`GET /api/assistant/pulse-evaluation` (authenticated, private/no-store, no
query parameters, read-only). Returns:

- `shadow: true`, `outboundEnabled: false` (this evaluation never sends).
- `availableTopics`: rain, snow, laundry, game, newYear, price.
- `status`: off, collecting, paused, complete; dates are ISO UTC.
- `startedAt`, `endsAt`, `eraseAt`, `topics` (explicit evaluation opt-in).
- `samples`: actual scheduled check observations, at most one per UTC
  half-hour bucket; checkedAt, status, topic (only when selected), hidden
  count for opted-in topics. No invented missed checks/backfill. Status
  outside_selected_topics means the selected view was outside the chosen
  topics, not a confirmed empty source. no_suggestion does not certify
  provider completeness. Deferred count cannot be assigned safely per topic
  by the current preview contract, so it is not persisted.
- `feedback`: UTC day, topic, action (complete/dismiss/snooze/undo), count;
  counts only accepted explicit preview decisions, never external completion.

`POST /api/assistant/pulse-evaluation` uses existing owner auth/CSRF protections.
JSON, no query parameters. Explicit `confirm:true` required:
- `{"action":"start","confirm":true,"topics":["rain","laundry"]}`: start a
  new seven-day collection from now. Reject if stopped or retained evaluation
  exists. No new outbound messages or additional provider reads.
- `{"action":"pause","confirm":true}`: end collection early, retain review
  until expiry. No resume/restart over existing results; delete first.
- `{"action":"delete","confirm":true}`: remove active history and opt-in
  from application state. This does not erase historical encrypted backups.

No GET side effects. Existing 15-minute scheduler records eligible cached
private Pulse checks, deduped by 30-minute bucket; no catch-up on restart or
collection during global stop. Completed/paused records remain available for
review until 14 days from start (seven collection + seven review days).
Expired records are hidden immediately and removed on scheduled cleanup or
next durable state save, including startup; an offline host cannot delete
until restarted. Data is bounded, no titles, raw prompts, event IDs, names or
locations, no subscription to notifications. Stored in existing private local
state/backup; excluded from general state API. Existing preview decisions,
preferences and other Pulse scheduler behavior are unchanged.

## Antigravity handoff
Bind Start/I dag evaluation view to this endpoint. Render off/collecting/
paused/complete and actual sample/feedback counts; date/time in Copenhagen.
Explain no data during stop/offline, never present an empty sample as sources
verified. Explicit per-topic selection, confirm start/pause/delete; no
automatic start or background write. Delete means application history only,
not historical backups. Do not mix notification opt-in into this form.
Preserve session and request sequence guards, stale expiry and no outbound
action. Verify real disposable routes, unavailable/401, logout/relogin race,
repeat start rejection, deletion + readback; use synthetic clock for seven-day
tests. No claim that Christopher has completed seven live days.

Remaining: real owner evaluation, qualitative feedback and missed-action/
lead-time metrics, 60-case routing benchmark, live monitoring evidence,
Cross-channel notice opt-in/dedup, and safe ESP32 approval. No scope or
production actions authorized.

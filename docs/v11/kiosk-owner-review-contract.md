# C32-K pilot — phone-verified kiosk review
31 December 2026. Development only, off unless ASTINUS_KIOSK_OWNER_REVIEW=yes,
with the existing explicit act:approvals device permission. No new permission
or device configuration has been granted. Older firmware and the dedicated
LAN HTTP listener are unchanged. Require authenticated HTTPS on the main
listener (same trusted proxy boundary as browser sessions).

| POST route | Credentials | Request/result |
|---|---|---|
| /api/kiosk/owner-review/start | device bearer | {} -> locked, code, expiresAt |
| /api/owner/kiosk-review/authorize | authenticated owner browser session and same-origin Origin | code, deviceId, proposalId -> authorized, expiresAt |
| /api/kiosk/owner-review/read | same device bearer | code -> locked OR review with proposalId, title, description, impact, expiry |
| /api/kiosk/owner-review/decision | same device bearer | code, proposalId, decision (approve/reject) -> authoritative receiptId, status, decidedAt, channel:kiosk, executed:false |
| /api/kiosk/owner-review/cancel | same device bearer | code -> closed |

Phone explicitly selects a matching named device and exact pending eligible
proposal; code is displayed by that device, never placed in URLs or logs.
All responses are no-store. Codes are 48-bit random, at most one per device,
bounded to 32 outstanding, 120 seconds initially and at most 45 seconds
after phone authorization. No reusable credential or private proposal in
the shared snapshot; the owner session must still be active. A restart loses
all grants. Cancel on back, idle, disconnect or failed request; discard all
private UI state immediately. Never retry a final decision automatically.
Observe receipt from existing owner decision feed if response is lost.
Device token/permission changes, stop/resume, privacy mode and exact
proposal/meal basis are checked at decision time inside serialized state write.

Only a server-generated meal review is eligible; no cart writes, purchases,
messages, locks, external provider calls or other approval types. No action
execution occurs: approval records approved_not_executed, not executed.
The shared receipt feed now exposes channel kiosk for the same durable row.

Antigravity: build authenticated phone code-entry, explicit device/proposal
selection and consent UI, and device review/expiry/cancel states. Do not send
owner tokens to the kiosk. Do not implement on raw LAN HTTP or flash devices.
Until an authenticated HTTPS device path is available, show phone-only review.
Physical acceptance and actual owner authorization are still required.

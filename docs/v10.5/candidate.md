# ASTINUS v10.5.0 · release candidate

## Integration
- #186: private Pulse prioritisation.
- #187: Danish preview UX, previously tested by Antigravity.
- #188: owner Sonos status and permission boundary.
- #172: milestone documentation only, reconciled with current roadmap.
- #166 and #167: already present in main; no duplicate application.

## Owner web commands
- `!hjem status`, `!lys status`, `!sonos status`: read only.
- `!hjem pause media_player.stue`, `!hjem afspil media_player.stue`,
  `!hjem lydstyrke media_player.stue 35`, `!hjem tænd light.stue`,
  `!hjem sluk light.stue`, `!hjem scene scene.aften`: examples, use actual approved IDs.
- The command creates a ten-minute proposal; the owner's web review is required.
  Generic proposals are still review-only. Typed proposals claim a durable receipt
  before one dispatch and report accepted/unknown, not physical completion.
- Do not use shared Discord, private-local mode or kiosk for write approvals.
- The LAN agent must advertise explicit allowlist enforcement and have a separate
  write token, write enablement and the exact entity approved. Old LAN-agent
  installations cannot execute these typed proposals. Do not relax the allowlist.

## Acceptance and rollout
No production change from this candidate. Confirm actual staging commit and pack
version, backup data, verify owner-only reads and a single low-risk action,
check revocation and receipts, then physical Sonos/Hue. Do not enable any new
Pulse delivery, professional live feed or kiosk action. Antigravity owns UI command
affordance (including no-cloud-key send eligibility) and browser verification.
Service-worker shell version changed to 10.5.0 for cache refresh.
No firmware or schema bump.

## Kiosk integration (#189)
Owner kiosk browser shows Sonos zone metadata and explicit controls. Shared
device snapshots omit track, artist, source, album and the full zone inventory;
a configured tile can show zone status. Media writes require the existing
Smart Home scope, explicit LAN allowlist capability and matching fresh desired
service; no guessed queue playback. A new approved firmware is not required
for the server contract; physical rendering and touch remain unverified.

## Security audit follow-up
The integration CI flagged a newly reported high severity tar dependency in both
optional OpenClaw and semantic runtimes (the semantic quality threshold itself
passed). Pin tar 8.2.3 in both runtime overrides and regenerate the existing lock
files. Local lockfile audits return zero vulnerabilities; hosted install and
contract/security gates still need to pass on the final head. No audit bypass,
OpenClaw provider replacement or deployment.

## Browser privacy correction
Hosted Chromium regression exposed late Kiosk metadata after logout. Invalidate
the client session before awaiting server logout, discard late agent refresh
and media-action responses, clear owner preview and accessibility text, and
allow explicit owner home commands in no-cloud-key web mode. Added a delayed
snapshot regression; this is a security correction, not a visual redesign.

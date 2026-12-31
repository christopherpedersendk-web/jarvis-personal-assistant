# Astinus v11.0.0-rc.1 — test prerelease
31 December 2026. Owner authorized merge and test release. Not production
deployment, not a declaration of milestone completion.

## Version and channel
Package 11.0.0-rc.1, service-worker cache astinus-shell-v11-0-0-rc-1,
schema 1/readable from 0. Normal stable update discovery, staging approval
and root deployment deliberately reject prerelease tags. The RC version is
valid for exact metadata and comparing an installed RC with future stable
releases. Use isolated staging checkout of the exact tag and verify /health
and /ready; do not select this build on the production update timer or
replace the live data directory. Automated next-patch publication from
an RC base fails closed; isolated synthetic self-development CI uses a
clearly simulated stable base to preserve its existing repair test.

## Scope
Includes combined #213 (prior f9bf7d7 passed all six CI workflows), frontend
4d495a8, C29/C30/C31, private/public monitoring contracts, phone-verified
meal-review pilot, existing stable household controls. No activation of
ASTINUS_KIOSK_OWNER_REVIEW, ASTINUS_PROFESSIONAL_LIVE,
ASTINUS_PROFESSIONAL_EXPANDED, or Pulse delivery. No new scopes, no firmware.

## Evidence and outstanding acceptance
- Previous exact development head 6/6 CI, 22/22 targeted frontend tests.
- RC metadata validation, 29 targeted update/metadata tests and 40 targeted
  RC/update/self-development/Codex tests passed locally (overlap; not sum).
- Exact RC head CI and merge tree equality required before tagging.
- On staging: restore rehearsal on a copy, health/readiness, mobile/desktop,
  owner login/permissions, DNS/actual provider reads, actual Pulse 7 days,
  backup/recovery. Physical ESP32 touch/reconnect, Hue, Sonos metadata and
  playback; C32-K device HTTPS and review UI unimplemented, keep off.
- Remaining Finland and wider source coverage, cross-domain blinded
  intelligence benchmark; do not claim these complete.
- Production stays on v10.6.3 until separate approval.

# Release roadmap

Updated 18 December 2026. Keep v9.6.0 and existing tags unchanged during stabilisation. Track implementation in the [development tracker](development-tracker.md) and evidence in the [acceptance register](acceptance-register.md).

## 1. Security and recovery gate before a patch candidate

- Require green CI on the exact candidate and review the [security findings](security-findings.md). Record the installed build and rehearse a restore.
- Verify local-only traffic on isolated staging, including unavailable Ollama and queued voice requests. Disable cloud sessions already in progress before switching modes.
- Validate both exported kiosk layouts and complete the [display migration](../../jarvis-starter/deploy/esp32/README.md) on a test device. Check certificate rejection, token rotation and recovery after power loss. Keep the upstream HTTP port private.
- Review enabled electricity rules before upgrading. The approval repair in #129 can make previously failed actions work. Start with simulated targets. Keep presence and daily deliveries disabled unless explicitly enabled.

## 2. Reliability and shared decisions

Keep ASTINUS_BRIEFING_PUSH_RETRY unset by default. In staging, simulate HTTP 429 on every push destination, then verify one retry and a single inbox entry. Repeat with partial acceptance, a timeout and an owner stop. None should retry. Disable recovery by removing the setting and restarting. No queued send survives a restart.

Next, prioritise proactive follow-up and continuity between Discord and web. Verify one decision receipt across both interfaces. Rehearse update activation and rollback in staging with a deliberately unsuccessful health check.

## 3. Usability and controlled expansion

Simplify settings and navigation, then verify inventory, transport and planning against the same privacy and owner-approval rules. Require explicit review for software releases, checkout and physical actions.

## Rollback

Stop new scheduled and device work before restoring the previous build. Preserve the durable claims and reconcile uncertain deliveries before retrying. Disable saved briefing schedules in the web UI and clear ASTINUS_PRESENCE_MEMBERS if needed. Keep the HTTPS proxy and CA intact. Never revert to forwarding bearer tokens over HTTP. No schema migration is required for #126–131.

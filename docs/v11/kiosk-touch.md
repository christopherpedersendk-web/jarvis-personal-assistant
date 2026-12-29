# v11 milestone · Kiosk touch controls

**Planned · P0 for v11 · 28 December 2026**  
[Agent roadmap](agent-roadmap.md) · [Pulse](pulse.md) · [ESP32 setup](../../jarvis-starter/deploy/esp32/README.md)

**Goal** — On the way out, tap **Sluk lys** for selected rooms, **Pause** for the kitchen Sonos or **Gennemgå** for a pending decision. Show the real outcome before the user walks away. Routine controls should work without an AI model or a paid call.

## Starting point in v10.0.4

- The [480×320 profile](../../jarvis-starter/deploy/esp32/astinus-discovery-480x320.yaml) already posts actions from four touch tiles to `/api/kiosk/action`. Confirm the actual installed build and touch calibration before relying on new gestures or screens.
- [kiosk-controller.mjs](../../jarvis-starter/kiosk-controller.mjs) exposes device scopes, an approval count and several actions. The badge is passive. The controller checks for an approval handler, but [the route](../../jarvis-starter/routes/kiosk-and-siri.mjs) does not wire that handler. There is no dedicated Sonos action in that route.
- [tool-policy.mjs](../../jarvis-starter/tool-policy.mjs) defers direct Hue and Sonos tools pending the LAN agent. Validate a working, authorised local integration before enabling its buttons. Keep existing stop, privacy, journal and policy checks. Never route around a restriction through a generic playbook or arbitrary Home Assistant command.

## Touch experience

Keep departures, weather and critical alerts on the home screen. Offer a configurable controls page with four large tiles. Use visible labels, high contrast, generous spacing and distinct pressed, pending and confirmed states. A wake-up touch must never execute an action. No essential control depends on a swipe, long press or colour alone.

| Tile | Example interaction | Evidence required |
| --- | --- | --- |
| **Lys** | Show “Entré · tændt”. Tap **Sluk** or **Tænd**. Allow an owner-configured favourite such as “Sluk nedenunder”. | Read back the exact Hue light or room group. Report partial success, e.g. “3 af 4 slukket”. Exclude protected lights from group controls. |
| **Musik** | Show “Køkken · spiller”. **Pause** silences that player or its explicitly named group. **Afspil** resumes the existing queue. Optional volume ± within an owner limit. | Read back Sonos transport and group membership. If the group changed, request a fresh selection. An empty queue shows “Vælg musik på telefonen”. Never autoplay unrelated media. |
| **Godkendelser** | Display only a count while locked. **Gennemgå** opens a private owner review. Show the exact proposal, target, impact and expiry before **Godkend**, **Afvis** or **Tilbage**. | Reuse the qualified receipt from C28 and C32. “Godkendt” is distinct from “Udført”. Show a confirmed result, failure or “Resultat ukendt”. |
| **Husk** | Show one approved household-safe Pulse suggestion, e.g. “Husk regntøj”. **Set** or **Senere** applies only to this reminder. | Acknowledge the occurrence across channels. Acknowledging a packing tip must never mark a separate task complete or approve a proposal. |

Return to the normal dashboard after inactivity. Clear private review data on timeout, back, disconnect or device revocation. Keep a working home button and prevent touches on one page from landing on the next. If new layouts require firmware, keep older devices on the existing snapshot and offer private phone review.

## Authority and safety

- **Shared household** — explicit, per-device permission for named lights, rooms, players, bounded volume and household reminders. Default new devices to read-only. Children and visitors can reach the hallway display. An unlocked screen, possession of a device token and a long press are insufficient proof of owner identity.
- **Owner decisions on the kiosk** — opt in by proposal type. Start with a low-risk proposal such as adding reviewed items to a shopping list. Use a short-lived owner verification tied to this device and exact proposal, for example a rate-limited owner PIN over authenticated HTTPS or a one-time phone confirmation. Then allow the final decision on the kiosk. Do not send private content before verification or cache it in the shared snapshot.
- **Private handoff** — keep purchases, payments, external messages, locks, security changes, credentials, deployments and other high-impact actions on the authenticated owner device. Use **Fortsæt på telefonen**. No bulk approval. Never store owner credentials, provider secrets or reusable approval grants on the ESP32.
- **Execution** — bind each offered action to its device, target, intended state, revision, expiry and unique operation ID. Validate again on the server at execution. Prefer explicit desired state over blind toggling. Refuse stale, revoked, changed or previously decided requests. Deduplicate retries, disable repeat taps while pending and reconcile ambiguous results before retry. Never queue offline commands. Record a minimal receipt with source, target, time and result.

## Delivery and release checks

| Segment | ChatGPT | Antigravity |
| --- | --- | --- |
| C32-K / A14-K | Confirm provider support, define the scoped action and receipt contract, add one-time owner verification and integrate existing approval handlers. | Build a Danish 480×320 preview with realistic loading, locked, disabled, partial and offline states. Add per-device configuration for rooms, groups, defaults and permissions. |
| C33-K / A15-K | Connect permitted local adapters, verify readback and reconcile Pulse acknowledgements. Preserve the existing snapshot contract. | Implement matching touch screens, wake protection, navigation and expiry handling. Provide a separately reviewable firmware build if needed. |
| C34 / A16 | Replay forged targets, missing scopes, expiry, device revocation, provider loss, restart during a write and concurrent decisions from web, Discord and kiosk. | Verify touch corners and centre, double taps, reconnect, idle relock, hallway privacy, and uninterrupted bus/train display on the actual panel. |

**Definition of done** — demonstrate one real Hue off/on cycle, one Sonos pause/resume cycle, one eligible owner-approved proposal with the same receipt on web and kiosk, one denied unauthorised attempt and one snoozed Pulse reminder. No duplicate side effects, stale commands or private data in shared snapshots. Record simulated and live evidence separately. A working browser preview alone cannot close this milestone.

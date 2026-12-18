# Security follow-up

Updated 18 December 2026. All items retain open acceptance work.

## SEC-01 · Provider isolation

#127 routes explicitly private messages locally. #131 applies the existing local_only policy to both web message routes, direct OpenAI requests, new realtime calls, transcription and speech synthesis. The global and email privacy settings both affect provider selection. Without a local transcription endpoint, cloud transcription remains unavailable in this mode. Provider requests reject redirects. Closing a previously established realtime call remains possible.

These controls do not isolate the process from all networking. Check active sessions, background jobs, Discord and document workflows on isolated staging. A private message flag is scoped to the message.

## SEC-02 · Kiosk transport

#126 adds a dedicated HTTPS profile. #131 changes web exports to a server-defined HTTPS origin, certificate verification and disabled redirects. Existing firmware and the legacy static profile remain separate migration work. Follow the [display instructions](../../jarvis-starter/deploy/esp32/README.md) and retire old device tokens after migration.

## SEC-03 · Household safety

#129 persists claims before Home Assistant calls and requires current complete prices for unattended electricity actions. Review enabled rules before rollout. #130 refreshes aggregate presence only for explicitly configured members. Incomplete or stale observations suppress away suggestions. Verify real tracker timestamps and zone behavior. Presence alone never initiates a physical action.

## SEC-04 · Cost controls

The chat limit includes both message endpoints, voice notes and realtime. Independent cost budgets, endpoint load testing and provider concurrency review remain open.

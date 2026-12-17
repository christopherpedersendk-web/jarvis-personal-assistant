# Candidate acceptance

Run from jarvis-starter with Node 22.6 or newer.

`node --test test/v10-*.test.mjs test/v9.6-scheduled-briefings-presence.test.mjs test/v9.2-cross-module-intelligence.test.mjs test/v9.1-track2-briefing.test.mjs`

12 targeted tests passed locally during development. Use GitHub Actions for exact commit regression results.

| Finding | Evidence | Pending |
|---|---|---|
| SEC-01 | v10-boundaries tests both message routes, missing Ollama and history | Cloud egress capture, voice device |
| SEC-03, REL-04 | v10-reliability covers stale and unavailable data | Live LAN sync |
| REL-01–03 | Summer and winter windows, concurrent ticks, failed storage, restart and channel failures | Timed staging delivery |
| REL-05 | Six review categories and expired items | Cross-device display |
| SEC-04 | Server guard changed | Full endpoint load tests |

No deployment, physical action or real outbound notification is part of these fixtures.

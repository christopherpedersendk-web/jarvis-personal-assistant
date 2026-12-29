# C30-W · Private briefing replay

Development only. Use synthetic clients and disposable storage. Keep the 10.2 candidate separate. Compare against #178 and read the v1 contract and example on codex/v10.3-plan.

## Run locally

From jarvis-starter with the project Node runtime, run the focused replay.

```sh
node --test --test-name-pattern='C30-W|10.2 owner' test/v10-3-professional.test.mjs test/v5-server.test.mjs
```

The C30-W HTTP test builds both files, a linked synthetic portfolio, an isolated server and a kiosk token. It checks owner access, no-store, bootstrap and kiosk isolation, pause and restart. For browser work use the same synthetic server setup in a disposable worktree with a new JARVIS_DATA_DIR and test credentials only. Never copy production state.

1. With ASTINUS_PROFESSIONAL_REPLAY unset, GET /api/assistant/professional-briefing as owner returns dataMode unconfigured. Show missing coverage. A GET never triggers collection.
2. Copy the test's replay generator with a current observedAt. Write each object as JSON beside state.json in professional-github.json and professional-se-fi.json. Each object has observedAt (ISO UTC) and body (a string containing the JSON response or RSS XML). Maximum 2 MiB file and 1 MiB body. Use only synthetic public content. Set ASTINUS_PROFESSIONAL_REPLAY=yes for this test process only and start it. Use the existing watchlist preview and confirmation to link a synthetic client to a GitHub cloud entry if starting empty.
3. Display dataMode offline_replay as “Testdata · ingen liveovervågning”. Expect a service delay with a dependency match and a separate Swedish consultation without a deadline. Verify pause, unlink, unauthorized responses and provider stop clear private rows. Check small screens and never navigate automatically to source links.
4. Use a fresh test directory for independent cases. Successful samples are due again after 15 minutes. Failures back off from 5 to 320 minutes. Reading the same sample does not renew its timestamp. At one hour for incidents or 24 hours for publications the source is delayed. Missing files mean unavailable. Neither implies an all-clear.

## Boundaries and recovery

Only offline formats for [GitHub Status](https://www.githubstatus.com/api) and [Swedish Finansinspektionen](https://www.fi.se/sv/prenumerera/) are included. No live verification, outbound monitoring, breach detection or delivery. Validate real samples, access terms and redistribution rights before any live implementation. The local public cache stores projected fields. Raw replay files remain on disk until the test directory is removed. Never put customer information in source files.

Corrections and withdrawals are tested at the normalized layer only. Absence from a feed does not prove resolution. Per-client region and version are matcher fixtures only. A future optional encrypted relationship record keyed by client ID and dependency ID should require explicit review, revision checks and removal on unlink. Unknown scope stays possible.

Before any future migration, preserve a protected pre-upgrade copy of the full data directory and matching keys separately. Startup seals legacy watchlist rows using ASTINUS_SECRETS_KEY or the access token fallback. Use a dedicated key outside the data directory. On rotation provide the old secret via ASTINUS_SECRETS_PREVIOUS_KEY, including the old token if it was the key. An unreadable envelope blocks startup. Restore matching keys before retrying. Older backups and journals may still contain plaintext. Roll back using the pre-upgrade copy and corresponding keys, never by opening migrated state in 10.2. Review retention and test isolated recovery before onboarding real clients.

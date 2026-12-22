# C1 · Offline restore rehearsal

Run `node --test test/v10-restore-rehearsal.test.mjs` from jarvis-starter. Disposable directories only. The four checks reopen the vault and follow-up, reject a wrong key and damaged archive, simulate a failed second replacement, and exercise retention during apply. Reports contain test outcomes, never the temporary keys. The service must be stopped before a real apply.

## What to recover

| Material | Handling |
|---|---|
| state.json | Includes follow-ups, schedules and durable claims. Reconcile activity after the snapshot before resuming automation. |
| encrypted-config.json, private-settings.json, agent-hub.json | Preserve the separate vault key. Disable real integrations on a staging copy. |
| conversation-archive.sqlite, document-vault.sqlite | Validate database consistency independently. File backup does not capture pending SQLite WAL changes. |
| password-vault.enc.json, password-vault-index.json, password-sentinel-state.json | Retain separate unlock material and verify offline. |
| Environment, backup keys, certificates, runtime and Movia data | Provision separately. Reimport a verified timetable and recheck mappings before enabling a listener. |
| update-state.json | Excluded. Use fresh staging state and require new approval. Restore does not remove existing files absent from the archive. |

Compare the verified manifest against expected files. Missing files, non-regular files and files over 25 MiB are skipped on creation. A fresh safety archive no longer runs retention before restore. The next normal backup resumes retention.

Restore validates the full manifest before writing, stages private files on the destination filesystem and keeps hard links to prior files during replacement. A caught publication failure reverses earlier replacements. If rollback fails, preserve the reported work directory for manual recovery. This requires hard-link support and exclusive offline access. Power loss or process termination during publication still needs manual reconciliation. A real Ubuntu restore, post-restore health checks and recovery timing remain open.

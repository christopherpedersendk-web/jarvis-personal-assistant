# v10 staging observation and acceptance

Run this optional helper as the Ubuntu staging user. It never starts, installs, updates or approves Astinus. It samples the local staging server every 15 minutes. A sample checks a clean Git checkout before and after the probes, the exact package version on /health and /ready, and ready storage. /ready performs the application's normal temporary storage check.

## One staging session

Use the [combined checklist](v9.12-staging.md) with synthetic data. Finish planned rollback drills before the long observation period. Start the intended staging service separately on 127.0.0.1 port 18787. Verify the service process and working directory manually. Different commits can report the same version. The probes alone cannot establish the running commit.

Run from the clean candidate's jarvis-starter directory on Ubuntu with Node 22.6+ and Git. If the candidate predates the helper, keep the reviewed script outside the checkout and set observer to its absolute path. Keep data and logs outside the checkout too. Use the same user and one watcher per candidate.

```bash
observer="$PWD/scripts/v10-staging.mjs"
sha=$(git rev-parse HEAD)
printf '%s\n' "$sha"
```

Compare that full SHA with the approved staging candidate and its CI. The released v9.12.0 baseline was 4595f5255b4633c6bedbb43c44d132055a1bae57. Use the approved v10 candidate SHA for v10 acceptance. Every different SHA needs its own evidence.

```bash
node "$observer" sample "$sha" && node "$observer" watch "$sha"
```

Keep the watcher in a persistent terminal. It prints on state changes. Ctrl+C stops only observation. To resume, rerun watch with the same pinned SHA. Use a second terminal with the same variables to record an observed check. For example, after a successful isolated restore, use the following commands.

```bash
node "$observer" review "$sha" restore pass
node "$observer" report "$sha"
```

Use pass, fail or pending for each review. The latest entry wins. Keep supporting references separately in the private test record. No command accepts tokens, notes or arbitrary URLs.

| Check | Evidence to review |
| --- | --- |
| ci | Full automated checks on this exact commit |
| installation | Verify checkout, process, version, startup and readiness on isolated Ubuntu |
| channels | Compare owner decisions across web and a synthetic Discord channel, including denial, expiry and restart |
| privacy | Independently observe outbound traffic in local-only mode including Ollama failure and queued speech |
| plans | Review the C15–C20 scenarios, including restart without duplicate provider work |
| models | Record local host timings and capacity limits under overlapping requests |
| restore | Reopen restored synthetic state and vault in isolation |
| rollback | Force an unsuccessful activation on staging and verify the prior compatible build recovers |
| integrations | Verify enabled integrations and confirm unverified ones remain disabled, including live Movia |

## Reading the result

- A failed check, checkout change or interval exceeding 30 minutes restarts the healthy window. The proposed cadence tolerates one missed interval subject to the 30-minute limit. The elapsed time ends at the last successful sample. A stale report cannot pass. This is sampled availability, so short outages between polls can go undetected.
- Report returns 2 for HOLD, 0 for OWNER_REVIEW after 168 hours plus all nine recorded passes, and 1 on error. A failed single sample returns 1. Watch continues through failed probes. Neither status authorizes release.
- The private local log lives under ~/.astinus-v10-staging/ in a separate JSONL file per SHA. It contains timestamps, revision, probe outcomes and manual check results. No response bodies are retained. The log is operator-maintained and editable. Inspect clock or file issues before continuing if validation fails. Preserve disputed logs separately and start a fresh observation if the record is unreliable.
- Share the single report line and sanitized failing details only. Hardware, production traffic, live Movia and firmware remain separate acceptance work.

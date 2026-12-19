# Movia at one boarding point

18 December 2026 · P0 · opt-in. The server imports a downloaded NeTEx ZIP. No Rejseplan REST key or firmware change is required. Leave ASTINUS_MOVIA_DIR unset for the existing provider. Live is **off**. No real files, subscription, chosen quay or device were available for this implementation.

Sources and attribution — Rejsekort & Rejseplan A/S on behalf of Movia for [SIRI-ET events, dataset 788](https://du-portal-ui.dataudveksler.app.vd.dk/data/788/overview), [Rejseplanen NeTEx, dataset 242](https://du-portal-ui.dataudveksler.app.vd.dk/data/242/overview), [source overview](https://labs.rejseplan.dk/hc/da/articles/24750139021341-Oversigt-over-udstillede-data). Review the licences and retain attribution when distributing results.

## Web setup (recommended)

Open **Agenter → Indstillinger → Krypteret Konfigurationscenter → Offentlig transport · Movia** using the owner account over HTTPS. The manual setup below remains available. Do not run both listeners against the same subscription.

1. Choose a trusted dataset 242 ZIP (up to 512 MiB) and search by stop name or ID. Select the physical stop and direction, confirm the platform, line ID, short label and destination and choose **Importér køreplan**. If the export lacks names or route links, use the exact IDs described below. Search and import run on the server and can take several minutes. Only the latest uploaded archive is retained. A failed parse keeps the last board. Refresh with a new ZIP before its calendar expires.
2. **Forhåndsvisning** renders the Morgen transit tile, even when your default layout has no transit widget. A successful web import takes precedence for buses. Existing rail sources and explicit provider lookups remain available.
3. For live service follow the subscription steps below. Enter tenant and client UUIDs, client secret, Azure Service Bus hostname (no scheme, port or path), topic and subscription. Choose **Gem krypteret**, then **Test forbindelse**. Blank fields retain existing values. Save resets live verification. **Slet adgang** clears the web credentials and disables its listener, retaining the planned board. The web API returns flags only for credentials. Secrets go to the server worker via stdin and never to the kiosk.
4. Choose **Hent afgange til sammenligning**. Select a planned departure, then filter the independent SIRI calls by line, stop or direction. Choose the exact call only after checking both source identifiers, physical platform, service date and sequence. The picker fills in the six fields. Alternatively enter them manually in the order below. Each submitted row needs a fresh matching prediction. Use **Test live-data** on a dedicated test subscription. It peeks at up to 50 messages without settling them and requires a fresh expected departure matched to the imported board. Check the displayed times against the actual journey. Only then choose **Aktivér live-data** within five minutes. The listener consumes the dedicated subscription. **Slå live fra** stops it. A change to credentials or timetable requires re-verification. Track dated mappings and refresh them before the next service day.
5. The web path manages the listener itself. No manual JSON, ASTINUS_MOVIA_DIR or ASTINUS_MOVIA_LIVE setting is needed. Python 3.11+ with tzdata must be installed. For live tests and listening the server interpreter must also have azure-identity and azure-servicebus 7.x. A server administrator can select a prepared virtual environment via ASTINUS_MOVIA_PYTHON. For automatic provisioning or a separate installation see the [candidate instructions](../releases/v9.8.0-candidate.md). The web board and ZIP are private server files under the data directory in movia-web. Credentials use the existing encrypted vault.

Local regression includes the encrypted vault round trip, secret suppression, failed activation, streaming upload, synthetic stop search/import and preservation of the prior board. Real AMQP access, the provider’s exact identifiers, a national ZIP and hardware acceptance remain outstanding.

## Planned service (manual alternative)

1. Sign in at [Dataudveksleren](https://du-portal-ui.dataudveksler.app.vd.dk/guides) with the appropriate organisation identity. Open 242, choose **Modtag adgang**, select NeTEx and download the ZIP to private server storage. Only use trusted portal downloads. Do not unpack into the web root.
2. In the XML, find the Movia line and outbound journey pattern. Trace the exact ScheduledStopPointRef through PassengerStopAssignment to a unique QuayRef. Check boarding, DirectionRef or DirectionType, LineRef and the corresponding passing time. Do not use station names, GTFS IDs or guessed codes. Save a private stop.json using actual values in place of these placeholders.

```json
{"stop":"ScheduledStopPoint ID","quay":"Quay ID","direction":"DirectionRef or DirectionType","line":"LineRef","label":"short line","name":"stop name","destination":"towards"}
```

3. Run under the server account from jarvis-starter with Python 3.11+ and Copenhagen tzdata. Use a private directory outside the repository. Example for staging only.

```sh
umask 077
D="$HOME/.local/state/astinus-movia"
mkdir -p "$D"
python3 movia.py import "$D/stop.json" "$D/netex.zip" "$D/bus.json"
export ASTINUS_MOVIA_DIR="$D"
```

Set the same absolute directory in the ASTINUS server environment. Optionally import a station platform with a separate train.json output and train-stop.json input using the same command. An existing configured train provider takes precedence. Explicit stop, search and coordinate lookups continue to use the original provider. No live settings are needed for planned service.

Repeat the import daily with a current ZIP and after each new publication. Download is a separate operator step. The worker streams XML twice, keeps service days from two days ago through 30 days ahead and atomically replaces the board only after a successful import. Check exit status. Missing or conflicting quay assignments, conflicting times, invalid ZIP/XML and empty timetables fail the import. Revalidate mapping and restart the listener after replacement. Generation mismatch suppresses old predictions.

Supported profile includes ServiceJourney, JourneyPattern or ServiceJourneyPattern, direct or route-derived line and direction, TimetabledPassingTime, DepartureDayOffset, DayTypeAssignment dates, OperatingDay, dated OperatingPeriod and UicOperatingPeriod bit strings. Verify these structures and calendar exceptions in the actual export. Unsupported references can omit trips. Ambiguous or nonexistent Copenhagen DST clocks are omitted. The board looks ahead 24 hours.

## Restricted real-time setup

1. In the portal profile create a service account, securely retain the client ID and credential, then link it to dataset 788 with purpose and display name. Under **Modtag adgang → Abonner på hændelser** choose the subscription icon. Record the tenant, service account and AMQP URL from the resulting dialog. See [account setup](https://vejdirektoratet.atlassian.net/wiki/spaces/DP/pages/3232563240/V+rkt+jer+til+at+udstille+og+modtage+data) and [AMQP receiving guide](https://vejdirektoratet.atlassian.net/wiki/spaces/DP/pages/3235643466/AMQP+-+Modtag+beskeder).
2. The adapter targets Azure Service Bus AMQP 1.0 over TLS with tenant/client credentials. **Confirm** the assigned endpoint, authentication grant, topic, subscription and UTF-8 XML body framing against the authorized subscription before using this transport. These details have not been tested against the broker. Use a dedicated test subscription to collect authorized samples. Do not consume a shared production queue. Never commit raw samples, feed files or credentials. Keep listener settings mode 0600 outside the repo, separate from the board directory, with no wire logging.
3. For each operating date establish an independently reviewed crosswalk. Each mapping row contains six strings in order — NeTEx ServiceJourney ID, ISO service date, NeTEx pattern point ID, SIRI DatedVehicleJourneyRef, SIRI StopPointRef and SIRI Order. Confirm the FramedVehicleJourneyRef/DataFrameRef represents that date, including journeys past midnight. Check the physical quay, route direction, call order and planned time independently. Repeated mapping keys or targets fail validation. No guessing from line and clock. The following file is sufficient for offline verification.

```json
{"verified":false,"mapping":[["journey-id","2026-12-18","pattern-point-id","dated-ref","stop-ref","4"]]}
```

4. Run `python3 movia.py verify /private/settings.json "$D" /private/sample.xml`. Require exactly one matched prediction, check the two local times against the timetable and real event, and confirm a wrong stop, order or date fails. Replay actual journey cancellations and skipped calls separately. Validate RecordedAtTime, ExpectedDepartureTime, cancellation flags and no-boarding values. Update the adapter and fixtures if the profile differs. The command does not change the board. Renew dated entries as service days change.
5. Only after these checks add tenant, client, secret, namespace (broker hostname only), topic and subscription fields to the private settings JSON and set verified to true. In an isolated Python environment install azure-identity and azure-servicebus (7.x). Run `python3 movia.py listen /private/settings.json "$D"` under supervision. Enable ASTINUS_MOVIA_LIVE=1 on the staging server only after validating output. Stop the worker and unset the switch to return to planned service.

The listener persists before acknowledgment and backs off from 1 to 60 seconds. Unsupported envelopes go to the subscription dead-letter queue. A successful empty poll updates connectivity without advancing observedAt. An unrelated valid event advances observedAt without changing the timetable. Predictions expire after 180 seconds or a 35-second heartbeat gap. Confirmed cancellations and skips remain excluded for that dated call until superseded or the board changes.

## One-stop smoke test

- With REST credentials absent, select the Morgen layout. Compare the next bus to the chosen quay and direction in 242. Verify Planlagt in the owner preview and the same title, value and sub in authenticated GET /api/kiosk/snapshot. Use short line labels. Check the physical display for clipping separately.
- With a train available verify both times in the same tile. Inspect authenticated /api/transit/departures for feed and observedAt. Check a fresh expected departure, a cancellation with a later boardable bus, a skipped call and a healthy but unrelated event. Stop the listener, wait 36 seconds and confirm the planned time with a stale warning and unchanged observation. Restart it and verify recovery. Retry with a bad ZIP and verify the prior board survives.
- Local replay on 18 December 2026 passed `node --test test/movia.test.mjs test/v78-esp32-kiosk.test.mjs` (9 tests, including a suite of 5 Python cases). Synthetic 08:12 became 08:16 Forventet (+4 min.), reverted to 08:12 Planlagt when stale, and Aflyst 08:12 left 08:22 selectable. No live match, full national import, production deployment, browser rendering or hardware acceptance is claimed.

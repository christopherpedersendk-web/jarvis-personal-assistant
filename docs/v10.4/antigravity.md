# A13 · ASTINUS 10.4 · owner tool status

Start now in christopherpedersendk-web/jarvis-personal-assistant. Inspect PR #183, other open 10.4 work and main. Start a separate branch antigravity/v10.4-tool-status from 31b64898f5040122f95c7f87913e31ad9018707f (v10.3.1). Preserve existing work. If main has advanced, record the delta. Target main with a draft PR. Never merge #183 into your development branch. Use a disposable combined worktree for integration checks.

Own frontend, persona.md only if needed, Danish UX and browser tests. ChatGPT owns server, connector, installer, backend tests, roadmap and release coordination. No firmware, deployment, release, real store accounts or credentials. Leave BilkaToGo login alone.

1. Extend the existing Agenter tool overview in place. Use the existing owner API helper for GET /api/assistant/capabilities. Keep policy, configuration and observed results separate. Show which tools require approval. Never infer that all OpenClaw skills work from a gateway result or an enabled count.
2. The additive v1 field groceryOffers is an array of {store,state,checkedAt}. Example below. It reflects the latest list_grocery_offers call per store, including valid empty responses. It says nothing about checkout, prices, cart access, delivery slots or other tools. No extra probes on page load. Refresh on owner request and after relevant chat activity. Do not retry stores from the UI.
3. Map states to short Danish text with an icon and label. connected means “Seneste tilbudsopslag lykkedes”. not_configured means “Mangler opsætning”. not_verified means “Ikke testet”. stale means “Forældet kontrol”. timeout means “Tidsgrænse overskredet”. unavailable means “Opslag mislykkedes”. access_denied means “Adgang afvist” without guessing password issues. cache_read_only means “UV-cachen er skrivebeskyttet”. Show local Copenhagen check times. Expire success after five minutes even if the screen stays open. Unknown states, invalid dates and missing legacy data must never look verified.
4. groceryOffers is absent in blocked, stopped or private-local contexts. Clear previously displayed data immediately on logout, mode change, denied or failed requests. Discard out-of-order results. No credentials, stack traces, kiosk or shared-channel output. Do not store snapshots in localStorage.
5. Browser-test mobile and desktop with intercepted owner responses. Cover old 10.3.1 without groceryOffers, mixed results, denied access, timeouts, cache errors, stale success, logout and denied late replies. Check that viewing the page cannot initiate shopping requests. Test the exact Danish questions below with fixtures only. Avoid duplicating backend tests.

```json
{"groceryOffers":[{"store":"nemlig","state":"connected","checkedAt":"2026-12-29T16:17:47.000Z"},{"store":"bilkatogo","state":"not_verified","checkedAt":null},{"store":"rema1000","state":"cache_read_only","checkedAt":"2026-12-29T16:18:00.000Z"}]}
```

Freeze the fixture clock at 2026-12-29T16:19:00Z and advance it across the five-minute boundary. Use the existing v1 fields as well.

- Hvilke værktøjer har du adgang til, hvilke virker, og hvilke kræver yderligere opsætning?
- Brug HandleMCP til at hente fem aktuelle tilbud med priser fra henholdsvis Nemlig og REMA 1000.

Hand off five lines in the draft PR covering base and head, changed surfaces, test results, gaps and next owner. Do not repeat full CI locally.

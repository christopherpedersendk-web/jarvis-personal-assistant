# C30-W — bounded public live-source adapter and coverage projection

31 December 2026. Backend increment on #209 (C30 private Pulse evaluation),
with the same #207 foundation. Off by default. This is **development code**,
not owner consent to activate a production feed.

## Sources and transport

Two pre-existing reviewed source IDs only:
- github — https://www.githubstatus.com/api/v2/incidents.json (GitHub public
  status API, documented at https://www.githubstatus.com/api).
- se-fi — https://www.fi.se/sv/publicerat/allt-publicerat/rss (Swedish
  Finansinspektionen RSS method documented at https://www.fi.se/sv/prenumerera/).

No new configurable URLs, account access, tokens, cookies, portfolio
information, company search terms, redirect following, or write operations.
Use fixed HTTPS GET, one MiB decompressed response limit, current
provider-control stop scope, existing per-section budgets and retry/backoff.
Reject invalid bodies using existing parsers. New live cache
`professionalLiveEvidence` is separate from offline replay
`professionalEvidence`; never promote a replay record to a live observation.
The live cache is excluded from general state API. No notices or delivery.

`ASTINUS_PROFESSIONAL_LIVE=yes` would enable the reviewed two-source
collector only in a separately authorized environment. Both flags
`ASTINUS_PROFESSIONAL_REPLAY` and `ASTINUS_PROFESSIONAL_LIVE` set together
fail closed (neither collector starts). Global stop and local-only privacy
inhibit live collection/readback; revocation before commit discards results.
GET never triggers external collection. Tests explicitly default live off.
No configuration was changed on Christopher's host.

## Additive private owner response

GET /api/assistant/professional-briefing retains status code, version,
privacy and existing coverage counts `fresh/delayed/unavailable/unconfigured`
and `issues`. `dataMode` is unconfigured, offline_replay or live.
Each coverage has new fields:
- `sources[]`: registered source id, label, jurisdiction (SE where known),
  state, actual lastAttemptAt and lastSuccessAt (UTC, nullable).
- `checkedSources`: number of fresh successful registered sources;
  `totalSources`: number of registered sources, NOT the number of broad
  unconfigured domains. An unconfigured category remains in issues.
- `status`: unconfigured, unavailable, stale, partial or fresh.
- `lastCheckedAt`: latest actual successful observation, possibly stale;
  `lastAttemptAt`: latest actual attempt. Null means no evidence, not the
  response projection's generatedAt.
- `canAllClear:false`: even a fresh source cannot establish no other
  relevant incidents.

Antigravity: handle unconfigured, offline replay, stale and failed states
explicitly, use real source times (never generatedAt), and preserve the
authenticated private Start/Agents boundary. Fresh success is not a
guarantee that all countries or vendors are covered. Verification is
separate from client impact; never transfer private match data to kiosk,
shared views or Discord. CONTRACT-05/06 describe outstanding frontend issues.

## Acceptance and remaining limits

Synthetic transport tests cover fixed source allowlist, no redirects or
credentials, byte bounds, abort/stop, privacy revocation, separate caches,
no fetch while disabled and truthful coverage. Existing replay/parser
regressions retained. Public documentation confirms the two endpoints. A disposable one-shot
anonymous public endpoint probe on 2026-12-31 returned 50 GitHub Status rows
and 5 relevant Swedish FI rows through the new transport and parsers.
This is not installed-runtime/owner acceptance. Focused backend regressions:
16/16 passed locally; full integration CI remains pending.
Only GitHub and Sweden are implemented; DK/NO/FI/IS and broader incident
providers need reviewed source adapters. Seven-day preview, source coverage,
relevance and no false notifications remain owner acceptance gates.

## C30-W expansion (separate opt-in, 31 December 2026)

The original two-source default is unchanged. With separately authorized
ASTINUS_PROFESSIONAL_LIVE=yes and ASTINUS_PROFESSIONAL_EXPANDED=yes, add four
fixed anonymous sources (no extra account, no portfolio egress):
- Cloudflare Status v2 public incidents: https://www.cloudflarestatus.com/api
- Danish Finanstilsynet consultations only:
  https://hoeringsportalen.dk/Syndication/HearingsByAuthorityFeed?authorityId=653
- Norway Finanstilsynet English news Atom:
  https://www.finanstilsynet.no/en/rss/news-feed/
- Central Bank of Iceland English press release RSS:
  https://cb.is/api/documents/views/articles/RSS-feed-english/rss

One anonymous disposable probe via bounded transport + refreshEvidence
returned 50 Cloudflare incident rows, 2 relevant Danish consultations,
11 relevant Norwegian rows and 0 relevant Icelandic rows. Zero is not
all-clear; source scope is limited and titles are filtered. Danish Atom
has an update timestamp only (publishedAt field represents source update,
not initial publication); no deadline is inferred. Finland, wider Danish
news, audit standard-setters and additional vendor coverage remain gaps.
The separate per-section polling budget still applies. Offline replay
remains on its original two sources. No production collector is enabled.

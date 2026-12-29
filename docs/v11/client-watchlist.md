# v11 milestone · Client watchlist and Nordic assurance briefing

**Planned · P0 for the private daily briefing · P1 for opt-in alerts**  
[Agent roadmap](agent-roadmap.md) · [Pulse](pulse.md)

Each morning answer two independent questions. **What changed that could matter to my clients? What changed in Nordic audit and assurance practice?** Keep both sections even on a quiet day. No monitoring is activated by this plan.

## Example morning update

Illustrative Danish output with fictional entities and times. Production entries require dated, clickable sources.

> **Kunder og driftsrisici** · 07.00 dansk tid  
> **Nordlys A/S · mulig relevans.** Leverandør A bekræfter forsinket behandling af betalinger i EU fra 05.40. Nordlys bruger tjenesten i EU. Kundens egne transaktioner er ikke verificeret.  
> **Følg op** · Afklar, om nattens afstemning er fuldført. Bed om køstatus og undtagelsesrapport, hvis der er afvigelser.  
> **Dækning** · 17 af 18 kilder kontrolleret. Én statuskilde har ikke svaret siden 04.15.
>
> **Nordisk revision og assurance**  
> **Sverige · høring** · Nyt udkast om dokumentation ved brug af serviceleverandører. Se høringsfrist, berørte opgaver og originalkilde. Ingen endelig ændring bekræftet.

## C29-W / A11-W — maintain the portfolio

- Add an owner-only **Kundeovervågning** view and equivalent permission-checked chat tools to list, add, edit, link, pause, resume, archive and remove records. Support bulk onboarding with a duplicate and ambiguity preview. Show the proposed changes before saving and confirm the resulting record. Never infer a client relationship from email, meeting attendance or a news article.
- Model a company once with stable ID, legal name, approved aliases, public domains, country and optional public registration ID. Roles include client, supplier and organisation of interest. Support standalone companies, products and cloud services even without a client link.
- Link multiple clients to a shared supplier, product or service. Record edition, known version range, module, cloud region, relevant business process, criticality, owner-approved source, last review date and confidence. Unknown values stay unknown. Keep client-specific notes and engagement tags private. Never collect passwords or tenant secrets for this list.
- Example request — “Tilføj Nordlys A/S som kunde. De bruger Leverandør A til betalinger i EU. Hold også øje med System B, men kun i morgenrapporten.” Ask about ambiguous entities only. Show what is monitored, which sources are missing and how to change the decision.
- Review stale dependencies periodically. Ending one engagement removes its relevance immediately without dropping other clients sharing that service. Offer deletion with a clear retention preview. Recheck permissions before using cached matches or delivering queued alerts.

## C30-W / A12-W — gather once, match locally

1. **Collect public evidence.** Prefer company disclosures, vendor status histories and security bulletins, national cybersecurity authorities, CERTs, regulators and incident notices. Use reputable reporting for leads with clear attribution. Follow source terms and documented access methods. Identify subscription-only or tenant-only coverage gaps. A public status page never establishes tenant impact.
2. **Protect the client relationship.** Default to shared public feeds and local matching. Never send the portfolio, client-to-vendor links, engagement notes or internal identifiers to external search or model providers. Require explicit permission before an external lookup naming a monitored company. Keep private mappings encrypted and owner-scoped. Treat fetched content as untrusted data. No automatic client contact or intrusive testing.
3. **Record events, not just URLs.** Track provider incident ID or a stable fingerprint, source links, first seen, event time, last verified update, affected product, versions and regions, current state and what changed. Merge reporting of the same event. Detect edits to an existing status URL. Retain corrections, withdrawals and resolutions. Show one incident with the relevant client list in the private view.
4. **Separate evidence from exposure.** Label outage, degradation, vulnerability advisory, reported incident and confirmed breach separately. Track investigating, mitigated, resolved and corrected states. Show whether a dependency matches, might match or is excluded. Unknown versions or regions warrant a check. Explicit mismatches suppress the client-specific item. Confirmed supplier breach never automatically means confirmed client breach.
5. **Prioritise audit relevance.** Rank by credible impact, scope match, business criticality, urgency and what changed. Include a short explanation, suggested question, and proportionate evidence request where useful. Examples include access review after an identity incident, batch completeness after an outage, or recovery evidence after disruption. Keep proposed audit follow-up separate from conclusions about control failure, materiality or reporting obligations.
6. **Measure coverage.** Reuse the briefing scheduler, source cache, stop control, cost limits and retry backoff. Schedule sources fairly across the whole portfolio. The existing topic runner processes six subscriptions per pass and tracks seen URLs. Do not rely on that alone. Track last successful observation independently from last attempt. Show fresh, delayed, unavailable and unconfigured counts, including affected watch items. Distinguish “Ingen nye verificerede hændelser i kontrollerede kilder” from incomplete coverage.

## Preserve Nordic audit and assurance news

Maintain a separate daily source budget and section for Denmark, Sweden, Norway, Finland and Iceland, with relevant EU/EEA and international developments. Include national audit oversight bodies, professional associations, standard setters and regulators. Prioritise audit quality and inspection findings, ISA and ISAE changes, IT controls, SOC assurance, outsourcing, operational resilience, sustainability assurance and AI governance. Summarise in Danish with jurisdiction, original source, publication date, effective date or consultation deadline if stated, and practical relevance. Distinguish a proposal from final guidance or an adopted requirement. If one item also affects a watched client, link the two private entries without repeating the story or exposing the relationship in general news.

## C33-W / A15-W — routing and feedback

- Deliver at the existing morning briefing time in Europe/Copenhagen. Include new, materially changed and resolved events since the previous successful report. Carry forward only unresolved high-priority items with a clear “uændret” marker. A quiet watchlist never displaces Nordic news, and a busy news day never hides a priority incident.
- Start in private preview. Default to daily only. Offer opt-in early alerts for a verified, time-sensitive incident matching an important dependency or a direct company disclosure. Respect quiet hours and the shared Pulse budget. Unconfirmed reports and routine advisories stay in the digest. Suppress duplicate notifications across channels and restarts. Explain the reason for any escalation.
- Detailed client information belongs only in the authenticated private owner view. Push and lock-screen text may say “Ny relevant hændelse · åbn ASTINUS” when enabled. No client names, watchlist metadata or incident details in kiosk snapshots, shared Discord, general briefing payloads, logs or analytics. Build a separate redacted delivery payload before dispatch.
- Offer **Vis kilder**, **Hvorfor relevant?**, **Opret opfølgning**, **Ikke relevant**, **Ret relation** and **Sæt på pause**. An approved follow-up links to the incident and receipt. Dismissing an item does not close the underlying incident or mute unrelated clients.

## C34 / A16 — acceptance before enabling

Use synthetic clients, fake clocks and replayable source fixtures. Verify the following on an integrated build.

| Scenario | Required outcome |
| --- | --- |
| Two clients share a service, only one uses the affected region | One incident, relevant client only. Unknown region is explicitly uncertain. No claim of client impact. |
| A vulnerability affects one version and another is patched | Match affected versions, exclude confirmed unaffected versions and request missing version evidence. Never call it a breach. |
| Similar company names and an unverified media report | No false match or urgent alert. Later confirmation, correction and resolution update the same record. |
| More than six sources, repeated URL, midnight, restart and provider outage | Every due source gets a turn. A changed status is detected. No duplicate alert or false all-clear. Last success remains visible. |
| Client removed after a notice is queued | Suppress that relationship before delivery. Retain other legitimate matches. |
| Kiosk, shared channel, lock screen, external requests and logs inspected | No private portfolio data or client-to-supplier associations escape. |
| Quiet client day, busy incident day and a Nordic consultation | Both sections survive. A consultation remains labelled as such. Show source coverage and deadlines. |

Review seven days of private previews for missed events, false matches, duplicate alerts, coverage and useful lead time. Enable early alerts only after the owner chooses a topic, threshold and destination.

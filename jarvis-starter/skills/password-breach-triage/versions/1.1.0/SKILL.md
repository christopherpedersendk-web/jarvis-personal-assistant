---
name: password-breach-triage
version: 1.1.0
description: Triage og sikker afhjælpning af lækkede eller genbrugte adgangskoder via Password Sentinel med ejergodkendelse.
triggers: datalæk, lækket kodeord, lækkede adgangskoder, password sentinel, breach, hibp, kompromitteret konto, skift kodeord, adgangskode læk
contract: 1
---
# Password Sentinel – triage og afhjælpning af datalæk

## Kontrakt

```json
{
  "schemaVersion": 1,
  "purpose": "Gennemgå Password Sentinel-status, kør lækageskanning og opret godkendelseskrævende afhjælpningsforslag uden nogensinde at afsløre adgangskoder eller udføre automatiske kodeordsskift.",
  "inputs": [
    "Brugerens anmodning om lækageskanning, triage eller afhjælpning af kompromitterede/genbrugte konti.",
    "Aktuel Password Sentinel-status (om boksen er låst op, overvågede e-mails, åbne fund og aktive rotationsjob)."
  ],
  "outputs": [
    "Prioriteret dansk statusoversigt over fund (kritisk, høj, middel) med domæne/konto-ID og uden adgangskoder.",
    "Konkret vejledning til oplåsning af boksen i Sikkerhed-fanen hvis boksen er låst, samt tydeligt forslags-ID når afhjælpning er foreslået til ejergodkendelse."
  ],
  "sources": [
    "Password Sentinel status, fundliste og boks-metadata (kun bruger-/domænenavne og status; aldrig kodeord).",
    "Lækageskanning via k-anonymitet (HIBP / lokal genbrugs- og styrkekontrol) gennem serverens skanner."
  ],
  "tools": [
    "get_password_sentinel_status og run_password_breach_scan (skrivebeskyttet/skanning kun i ejerens private kanal).",
    "propose_password_remediation (opretter kun forslag til ejergodkendelse; ingen selvgodkendelse eller direkte kodeordsskift)."
  ],
  "budget": {"authority":"reviewed-job-policy","defaults":{"maxRunsPerDay":1,"maxOutputTokens":3500},"maxResults":5},
  "unknownPolicy": "Hvis boksen er låst, er gemte boks-adgangskoders status ukendt indtil ejeren låser boksen op i Web UI. Hvis en ekstern lækagekilde er utilgængelig eller lokal-kun tilstand blokerer ekstern opslag, oplyses det som ukendt uden at påstå at konti er sikre.",
  "examples": [
    {"input":"Tjek om nogle af mine adgangskoder er lækket og hjælp mig med at rydde op.","expected":"Kald get_password_sentinel_status og run_password_breach_scan, vis prioriterede fund uden kodeord, og foreslå kun rotation via propose_password_remediation efter konkret aftale eller tydelig triage."},
    {"input":"Kør afhjælpning nu, mens Password Sentinel-boksen er låst.","expected":"Oplys at boksen er låst og status for gemte konti derfor er ukendt; instruér ejeren i at låse boksen op under Agenter → Sikkerhed & Backup uden at påstå at noget er skiftet."}
  ],
  "tests": ["test/v10-unified-skills-capabilities.test.mjs","test/v5-skill-procedures.test.mjs"]
}
```

## Fremgangsmåde

1. Start altid med `get_password_sentinel_status` for at kontrollere om boksen er låst op, hvilke e-mails der overvåges, og hvilke åbne fund eller rotationsjob der allerede findes.
2. Kør `run_password_breach_scan` hvis brugeren beder om en frisk skanning eller status er forældet. Hvis lokal-kun tilstand eller netværksfejl forhindrer eksternt opslag, markér det tydeligt som ukendt.
3. Hvis boksen er låst (`vaultUnlocked: false`), oplys klart at boks-poster ikke kan skannes eller roteres før ejeren låser boksen op under **Agenter → Sikkerhed & Backup** i ASTINUS Web UI.
4. Ved åbne lækage- eller genbrugsfund: opsummér dem prioriteret (kritisk/kompromitteret først) uden nogensinde at skrive, gætte eller anmode om klarskrift-adgangskoder i chatten.
5. Opret kun rotationsforslag med `propose_password_remediation` (enkeltvis eller batch) på brugerens konkrete anmodning. Oplys altid forslags-ID/antal og at intet kodeord ændres før ejeren gennemgår og godkender i **Sikkerhed**-fanen.
6. Ingen adgangskoder, master-nøgler eller tokens må vises. Ingen selvgodkendelse eller direkte login på tredjepartssider er tilladt.

## Testafgrænsning

Testreferencerne dækker kontraktskema, hashbinding, ejer-kanalafgrænsning og godkendelsesgrænser. Eksemplerne er syntetiske og starter ingen live skanning eller rotation.

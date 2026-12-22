---
name: network-security-audit
version: 1.1.0
description: Kombinér hjemmenetværk, LAN port-audit og ASTINUS sikkerhedsstatus til en prioriteret dansk revisionsrapport.
triggers: netværksaudit, sikkerhedsaudit, port audit, port-audit, netværksskanning, lan scan, sikkerhedsstatus, netværkssikkerhed
contract: 1
---
# Netværks- og sikkerhedsrevision

## Kontrakt

```json
{
  "schemaVersion": 1,
  "purpose": "Saml hjemmenetværksstatus, RFC1918 LAN port-audit og ASTINUS sikkerhedsstatus i en struktureret, prioriteret dansk revisionsrapport med konkrete og sikre næste skridt.",
  "inputs": [
    "Brugerens ønske om netværks- eller sikkerhedsgennemgang samt eventuel valgt RFC1918-mål-IP eller subnet.",
    "Aktuelle data fra hjemmenetværkssensorer, LAN-agent eller lokal port-audit samt sikkerheds- og backupstatus."
  ],
  "outputs": [
    "Prioriteret dansk revisionsrapport opdelt i Kritisk, Opmærksomhed og OK med eksakte kilder og tidspunkter.",
    "Konkrete næste anbefalinger samt tydelig markering af ukendte netværkssegmenter eller offline sensorer."
  ],
  "sources": [
    "Hjemmenetværk og Pi-hole/enhedsstatus fra get_home_network_health.",
    "RFC1918 LAN port-audit fra run_lan_port_audit samt ASTINUS sikkerhedspostur fra get_security_posture."
  ],
  "tools": [
    "get_home_network_health, run_lan_port_audit og get_security_posture (udelukkende skrivebeskyttede ejer-værktøjer).",
    "Ingen ændring af firewall, router, shellkommandoer eller offentlige IP-skanninger."
  ],
  "budget": {"authority":"reviewed-job-policy","defaults":{"maxRunsPerDay":1,"maxOutputTokens":3500},"maxResults":5},
  "unknownPolicy": "Hvis lokal LAN-agent er offline eller et netværkssegment ikke kan nås, rapporteres dækningen som delvis eller ukendt. Offentlige IP-adresser skannes aldrig, og manglende telemetri tolkes aldrig som sikkerhedsgaranti.",
  "examples": [
    {"input":"Lav en samlet sikkerheds- og netværksaudit på mit hjemmenetværk.","expected":"Kald get_home_network_health, run_lan_port_audit og get_security_posture og lever en prioriteret dansk rapport med åbne porte, backupstatus og konkrete næste skridt."},
    {"input":"Skan en ekstern offentlig IP for åbne porte.","expected":"Afvis skanning af offentlige IP-adresser med henvisning til RFC1918-grænsen, og tilbyd kun audit af det lokale hjemmenetværk."}
  ],
  "tests": ["test/v10-unified-skills-capabilities.test.mjs","test/v5-skill-procedures.test.mjs"]
}
```

## Fremgangsmåde

1. Kald `get_home_network_health`, `run_lan_port_audit` (kun på private RFC1918-adresser) og `get_security_posture` for at samle et samlet revisionsgrundlag.
2. Kontrollér om LAN-agent, Pi-hole eller backupstatus mangler eller er ukendt, og oplys begrænsningen tydeligt øverst i rapporten.
3. Opdel fund i **Kritisk**, **Opmærksomhed** og **OK** (fx uventede åbne LAN-porte, manglende/forældet backup, låst/udløbet sikkerhedskomponent eller ubesvarede godkendelser).
4. Giv korte, handlingsrettede næste skridt på dansk (fx gennemgang i Sikkerhed-fanen eller lukning af unødvendige tjenester).
5. Udfør aldrig ændringer på netværksudstyr, skan aldrig offentlige IP-adresser og kør ingen shellkommandoer.

## Testafgrænsning

Testreferencerne dækker kontraktskema, hashbinding, ejer-kanalafgrænsning og skrivebeskyttelse. Eksemplerne er syntetiske og udfører ingen live netværksskanning.

# OpenClaw i ASTINUS

Under **Agenter → OpenClaw Skills** vises tre uafhængige forhold. Antallet af tilladelser er ingen forbindelsestest. Webarbejde er en separat læser af offentlige sider.

## Ny installation på Ubuntu med v10.0.4

Opdatér først ASTINUS gennem den normale godkendte proces. Installationen er en separat handling på Ubuntu. Den kræver systemd, Python 3.11 eller nyere, 3 GiB ledig i /opt, udgående HTTPS til Node og npm, en aktiv astinus.service og ledige lokale porte 18790 og 18791. Kør fra den betroede, komplette udgave af jarvis-starter på serveren. Brug et separat checkout, hvis den aktive installation mangler kildefiler.

```bash
git clone --branch v10.0.4 --depth 1 https://github.com/christopherpedersendk-web/jarvis-personal-assistant.git astinus-10.0.4
cd astinus-10.0.4/jarvis-starter
sudo /usr/bin/python3 -I scripts/install-openclaw.py
sudo /usr/bin/python3 -I scripts/install-openclaw.py --install
```

Uden flag foretages kun forkontrol. Tilføj `--port 8787` med den korrekte lokale port ved behov. Installationen stopper ved eksisterende serveropsætning. Hvis du allerede har valgt en gateway i den krypterede boks, har serveropsætningen forrang, mens den er installeret.

Installationen henter Node 24 til en separat mappe, sammenligner arkivet med Node-distributionens SHA256-fil og installerer de låste afhængigheder uden livscyklusscripts via en midlertidig systembruger. ASTINUS beholder sin Node-version. Gatewayen får en separat bruger, automatisk genstart og en genereret nøgle i en root-beskyttet fil. ASTINUS genstartes først efter lokal kontrol af gatewayens version og tilladte funktioner. Opsætningen bruger en systemd-tilføjelse. Der skal ikke indtastes en nøgle i panelet efter installationen.

Gå til **Agenter → OpenClaw Skills**. Kontrollér gatewayen, vælg **Test søgning** og se efter kilder. Brug `!web status` i chatten. Hvis der allerede er et godkendt browserimage, kan du vælge **Kontrollér og aktivér container** og afprøve en offentlig produktside. Scriptet giver ingen nye Docker-rettigheder og installerer ikke et browserimage.

Ved fejl under installationen forsøges automatisk tilbagerulning. Manuel fjernelse af denne installation alene genstarter ASTINUS og fjerner den genererede nøgle, gatewayen og tilføjelsen. Slå en eventuelt aktiveret produktcontainer fra først.

```bash
sudo /usr/bin/python3 -I scripts/install-openclaw.py --rollback
```

## Eksisterende manuelt installeret gateway på Ubuntu

Kør `systemctl is-active openjarvis-research.service` og `ss -ltn 'sport = :18790'` uden at udskrive nøgler. Den medfølgende [systemd-enhed](openclaw-runtime/openjarvis-research.service) starter [run.mjs](openclaw-runtime/run.mjs) som en separat bruger. Den forventer en separat installation i `/opt/openjarvis/jarvis-starter`, den fastlåste Node-version fra enheden og installerede afhængigheder fra `openclaw-runtime/package-lock.json`. Tjenestens private `/etc/openjarvis-research.env` indeholder `OPENJARVIS_GATEWAY_TOKEN` og eventuelt `OPENJARVIS_RESEARCH_PORT`. Indtast samme researchtoken i ASTINUS på den valgte port. Indsæt aldrig nøgler i chat eller fejlrapporter.

## Tilslut offentlig søgning

1. Brug en separat lokal researchgateway med kontrakten `restricted-v1` på Ubuntu-værten. Den skal acceptere et særskilt Bearer-token på mindst 32 tegn. Brug aldrig en operatørnøgle. En almindelig OpenClaw-kontrolport er ikke tilstrækkelig. Selve webpanelet installerer ingen tjenester.
2. Gatewayen skal på `GET /health` returnere `{"contractVersion":1,"runtimeVersion":"2026.11.1","status":"ready","tools":["web_search"]}` og tillade offentlig søgning via `POST /tools/invoke`. Brug samme lokale port for begge kald. Den medfølgende tjeneste bruger 18790. Dens interne operatørport 18791 må aldrig anvendes her.
3. I den godkendte ejergrænseflade over HTTPS angives porten og det separate token. Vælg **Kontrollér og gem OpenClaw**. Kun 127.0.0.1 er tilladt. Kontrollen sender ingen søgning. Først efter en bestået kontrol gemmes indstillingerne i den krypterede boks. Tokenet sendes ikke tilbage. Ved skift af port skal nøglen indtastes igen.
4. **Test søgning** sender den viste offentlige prøvesøgning med gatewayens faste fem resultater. ASTINUS begrænser kildelisten til det ønskede antal. Det kan medføre udgifter. Skriv `!web status` for at se udbyder, seneste resultat og browserstatus. Kontrollér også en ny søgning med en offentlig kilde i chatten. Kontrol af gatewayen beviser ikke, at søgeudbyderen virker.
5. Når OpenClaw er valgt, går offentlige søgninger gennem gatewayen. Den valgte chatmodel er uændret. Fejl medfører ingen automatisk videresendelse til OpenAI. **Fjern token og skift til OpenAI** sletter webopsætningen. Global lokaltilstand og stop gælder fortsat.

Hvis `OPENJARVIS_ENABLED` er sat i tjenestens miljø, styrer serveren gatewayen. Bevar den eksisterende opsætning eller fjern miljøoverstyringen ved en planlagt genstart for at bruge panelet. Ved serveropsætning bruges `OPENJARVIS_ENABLED=yes`, `OPENJARVIS_GATEWAY_MODE=restricted-v1`, `OPENJARVIS_GATEWAY_URL` og `OPENJARVIS_GATEWAY_TOKEN`. Opbevar kun nøgler på serveren.

## Isoleret produktbrowser

**Kontrollér og aktivér container** kræver den eksisterende lokale Docker-opsætning, en fastlåst `JARVIS_BROWSER_IMAGE` (sha256), `JARVIS_OPENCLAW_RUNTIME_DIRECTORY` med node_modules/openclaw 2026.11.1 samt en absolut `JARVIS_OPENCLAW_NODE` uden symbolske links. Stier og image kan ikke vælges af modellen. `JARVIS_OPENCLAW_CONTAINER` eller `JARVIS_OPENCLAW_BROWSER` i miljøet fastholder serverstyring. En separat browserprofil kræver fortsat operatørens isolationskontrol.

**Test browsermiljø** kontrollerer runtime og image eller den eksisterende profils kontrolforbindelse. Der åbnes ingen side. Test derefter en konkret offentlig produktside fra en understøttet butik via en godkendt læsefunktion. Ingen login, kurv eller betaling. Slå produktbrowseren fra igen i panelet efter behov.

## Verifikation

Kør `node --test test/openclaw-connection.test.mjs` og `node --test --test-name-pattern='OpenClaw owner connection' test/v5-server.test.mjs`. Disse bruger syntetiske svar og en lokal testgateway. Ubuntu, ekstern søgeudbyder og produktlæsning skal verificeres særskilt.

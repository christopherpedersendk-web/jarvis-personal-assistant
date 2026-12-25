# OpenClaw i ASTINUS

Under **Agenter → OpenClaw Skills** vises tre uafhængige forhold. Antallet af tilladelser er ingen forbindelsestest. Webarbejde er en separat læser af offentlige sider.

## Kontrol på Ubuntu

Kør `systemctl is-active openjarvis-research.service` og `ss -ltn 'sport = :18790'` uden at udskrive nøgler. Den medfølgende [systemd-enhed](openclaw-runtime/openjarvis-research.service) starter [run.mjs](openclaw-runtime/run.mjs) som en separat bruger. Den forventer en separat installation i `/opt/openjarvis/jarvis-starter`, den fastlåste Node-version fra enheden og installerede afhængigheder fra `openclaw-runtime/package-lock.json`. Tjenestens private `/etc/openjarvis-research.env` indeholder `OPENJARVIS_GATEWAY_TOKEN` og eventuelt `OPENJARVIS_RESEARCH_PORT`. Indtast samme researchtoken i ASTINUS på den valgte port. Indsæt aldrig nøgler i chat eller fejlrapporter.

## Tilslut offentlig søgning

1. Brug en separat lokal researchgateway med kontrakten `restricted-v1` på Ubuntu-værten. Den skal acceptere et særskilt Bearer-token på mindst 32 tegn. Brug aldrig en operatørnøgle. En almindelig OpenClaw-kontrolport er ikke tilstrækkelig. ASTINUS installerer ikke en ny tjeneste.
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

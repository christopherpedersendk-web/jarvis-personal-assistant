import { createOpenJarvis } from './openjarvis.mjs';
import { webChatLocalOnly } from './privacy.mjs';

const fail = message => { throw Object.assign(new Error(message), { safeMessage: message }); };
const validCredential = value => typeof value === 'string' && /^[!-~]{32,1024}$/.test(value);
const fresh = at => at && Date.now() - Date.parse(at) < 60_000;
const SEARCH_EVIDENCE_TTL_MS = 15 * 60_000;

// The owner may supply a new credential for a loopback port. A stored
// credential is never reused at another address. Host settings take priority.
export function createOpenClawConnection({ vault, control, env = process.env, fetcher = fetch,
  hostBrowser, makeBrowser, setBrowser, now = Date.now }) {
  const managed = env.OPENJARVIS_ENABLED !== undefined;
  const managedBrowser = env.JARVIS_OPENCLAW_CONTAINER !== undefined || env.JARVIS_OPENCLAW_BROWSER !== undefined;
  let saved = vault.openClawInternal(), browser = hostBrowser, busy = false;
  let lastSearch = null, browserCheck = null, searchSequence = 0;
  function build(config) {
    const settings = !managed && config.token ? {
      OPENJARVIS_ENABLED:'yes', OPENJARVIS_GATEWAY_MODE:'restricted-v1',
      OPENJARVIS_GATEWAY_URL:'http://127.0.0.1:' + config.port, OPENJARVIS_GATEWAY_TOKEN:config.token,
    } : env;
    return createOpenJarvis({env:settings, control, fetcher});
  }
  let client = build(saved);
  // Only probe the local restricted contract. Never start a search on startup.
  if (client.status().enabled && !webChatLocalOnly(env)) void client.inspect();
  if (!managedBrowser && saved.browser) {
    try { browser = makeBrowser(); setBrowser(browser); }
    catch { browserCheck = {ok:false, at:new Date().toISOString()}; }
  }

  function snapshot() {
    const s = client.status();
    const verified = s.diagnostics.readyForResearch;
    const search = !s.enabled ? 'OpenAI valgt · OpenClaw fra'
      : s.gatewayMode !== 'restricted-v1' ? 'OpenClaw · ældre gateway uden versionskontrol'
      : verified ? 'OpenClaw · gateway bekræftet'
      : s.connectionError || 'OpenClaw · gateway afventer ny kontrol';
    const product = browserCheck && fresh(browserCheck.at)
      ? browserCheck.ok ? 'Miljø kontrolleret · ingen side læst' : (browser ? 'Aktiveret' : 'Fra') + ' · miljøkontrol mislykkedes'
      : browser ? 'Aktiveret · ikke kontrolleret' : 'Fra';
    const age = lastSearch ? now() - Date.parse(lastSearch.at) : null;
    const searchState = !s.enabled ? 'not_configured' : !lastSearch ? 'unchecked'
      : !Number.isFinite(age) || age < 0 || age > SEARCH_EVIDENCE_TTL_MS ? 'stale' : lastSearch.state;
    const testLabel = {unchecked:'Ingen søgning testet',not_configured:'OpenClaw-søgning slået fra',
      verified:'Kilder modtaget',empty:'Ingen bekræftede kilder',failed:'Seneste søgning mislykkedes',stale:'Søgekontrol forældet'}[searchState];
    const test = testLabel + (lastSearch ? ' · ' + lastSearch.at : '');
    return { managed, managedBrowser, enabled:s.enabled, verified, browserEnabled:Boolean(browser),
      browserSaved:!managedBrowser && Boolean(saved.browser), port:managed ? null : saved.port || 18790,
      localOnly:webChatLocalOnly(env), search, product, test, checkedAt:s.lastCheckedAt,
      searchState, searchCheckedAt:lastSearch?.at || null };
  }

  async function search(query, count) {
    const current = client;
    if (webChatLocalOnly(env)) fail('Ekstern søgning er blokeret i lokal tilstand.');
    const sequence = ++searchSequence;
    let state = 'failed';
    try {
      const result = await current.search(query,count);
      if (client !== current) fail('Forbindelsen er ændret. Prøv igen.');
      state = result.sources?.length ? 'verified' : 'empty';
      return result;
    } finally {
      if (client === current && searchSequence === sequence) lastSearch = {state, at:new Date(now()).toISOString()};
    }
  }

  async function action(input) {
    if (busy) fail('En kontrol er i gang.');
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(k => !(input.action === 'connect' ? ['action','port','token'] : ['action']).includes(k)))
      fail('Ugyldige felter.');
    busy = true;
    try {
      const { action } = input;
      if (!['disconnect','browserOff'].includes(action)) {
        if (webChatLocalOnly(env)) fail('Skift global lokaltilstand før kontrol.');
        control.assertAllowed();
      }
      if (action === 'connect' || action === 'disconnect') {
        if (managed) fail('Gatewayen styres på serveren.');
        const next = {browser:Boolean(saved.browser)};
        if (action === 'connect') {
          if (!Number.isInteger(input.port) || input.port < 1024 || input.port > 65535 ||
              !validCredential(input.token)) fail('Angiv port 1024–65535 og separat token på mindst 32 tegn.');
          Object.assign(next, {port:input.port, token:input.token});
        }
        const candidate = build(next);
        if (next.token) {
          await candidate.inspect();
          const s = candidate.status();
          if (!s.diagnostics.readyForResearch) fail(s.connectionError || 'Gateway kunne ikke bekræftes.');
        }
        await vault.setOpenClaw(next);
        saved = next;
        client = candidate;
        lastSearch = null;
      } else if (action === 'check') {
        if (!client.status().enabled) fail('Tilslut OpenClaw først.');
        await client.inspect();
      } else if (action === 'test') {
        if (!client.status().enabled) fail('Tilslut OpenClaw først.');
        try { const result = await search('OpenClaw documentation', 1);
          if (!result.sources?.length) fail('Ingen bekræftede kilder.'); }
        catch { fail('OpenClaw-søgning mislykkedes. Kontrollér gateway og søgeudbyder.'); }
      } else if (action === 'browserOn' || action === 'browserOff' || action === 'browserCheck') {
        if (managedBrowser && action !== 'browserCheck') fail('Produktbrowseren styres på serveren.');
        let candidate = browser;
        if (action !== 'browserOff') {
          try {
            if (action === 'browserOn') candidate = makeBrowser();
            await control.controlled(signal => candidate.preflight(signal));
          } catch {
            browserCheck = {ok:false, at:new Date().toISOString()};
            fail('Kontrollér OpenClaw 2026.11.1, Node, lokal Docker og fastlåst browserimage på serveren.');
          }
        }
        if (action !== 'browserCheck') {
          const next = {...saved, browser:action === 'browserOn'};
          await vault.setOpenClaw(next);
          saved = next;
          browser = next.browser ? candidate : null;
          setBrowser(browser);
        }
        browserCheck = browser ? {ok:true, at:new Date().toISOString()} : null;
      } else fail('Ukendt handling.');
      return snapshot();
    } finally { busy = false; }
  }

  // Existing routes and research workflows keep this stable reference.
  return { status:()=>client.status(), inspect:()=>client.inspect(), search, action, snapshot };
}

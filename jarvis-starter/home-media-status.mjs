const media = /\b(?:sonos|media_player|medieafspiller\w*|højttaler\w*|højtaler\w*)\b/iu;
const inquiry = /\b(?:status|tilstand\w*|spiller|afspiller|playing|paused|tilgængelige|forbundet|online|offline|tændt|slukket|adgang til|kan du se|har jeg|i hjemmet|home assistant)\b/iu;
const inventory = /^(?:vis(?: mig)?|list|show|tjek) (?:alle |mine |vores )?(?:sonos|medieafspillere|højttalere|højtalere)[?.!]?$/iu;
const readOnly = /(?:ingen ændringer|uden at ændre|foretag (?:dig )?ikke|kun (?:læsning|status)|read.only|no changes|do not change)/iu;
const lights = /(?:\blys(?:et|ene)?\b|\blamper\b|\bhue\b|\blight\b)/iu;
const command = /(?:^|\s)(?:tænd|sluk|sæt|start|stop|pause|afspil|skru|ændr|aktivér|play|turn|set)(?:\s|$)/iu;

export function asksMediaStatus(message) {
  const text = message.trim().replace(/\s+/gu, ' ');
  return /^!?sonos status[?.!]?$/iu.test(text) ||
    (media.test(text) && (readOnly.test(text) || ((inventory.test(text) || inquiry.test(text)) && !command.test(text))));
}

export function asksHomeStatus(message) {
  const text = message.trim().replace(/\s+/gu, ' ');
  if (/^!(?:privat|lokal|local)\b/iu.test(text)) return null;
  if (/^!?hjem status[?.!]?$/iu.test(text)) return 'all';
  if (/^!lys status[?.!]?$/iu.test(text)) return 'light';
  if (lights.test(text) && /^(?:vis(?: mig)? (?:alle |mine |vores )?(?:lys|lamper)|hvilke (?:lys|lamper) (?:er tændt|er slukket|kan du se)|(?:er|står) (?:lyset|lysene) (?:tændt|slukket)|hvad er status på (?:lys|lyset|lamperne|hue))[?.!]?$/iu.test(text))
    return 'light';
  if (asksMediaStatus(text)) {
    // Do not swallow shopping or mixed requests in a deterministic home read.
    if (/\b(?:tilbud|pris|køb|bestil|søg|find|send|vejret|kalender|mail)\b/iu.test(text)) return null;
    return 'media_player';
  }
  return null;
}

export function wantsDeviceControl(message) {
  const text = message.trim();
  // Only an explicit imperative, not a quoted instruction or a question about how.
  return /^(?:(?:kan|vil) du (?:lige )?|(?:please|venligst) )?(?:tænd(?:e)?|sluk(?:ke)?|sæt(?:te)?|start(?:e)?|stop(?:pe)?|pause|afspil(?:le)?|skru(?:e)?|ændr(?:e)?|aktivér|aktivere|play|turn|set)\s/iu.test(text)
    && (media.test(text) || lights.test(text) || /\b(?:scene|stikkontakt|switch|termostat|klima|media_player|light|climate)\b/iu.test(text))
    && !readOnly.test(text) && !/\b(?:ikke|aldrig|never|don't|do not)\b/iu.test(text);
}

const states = new Map(Object.entries({
  playing:'afspiller', paused:'på pause', idle:'inaktiv', standby:'standby',
  off:'slukket', on:'tændt', unavailable:'utilgængelig', buffering:'indlæser'
}));

export async function readMediaStatus(client, control, now = Date.now) {
  return readHomeStatus(client, control, 'media_player', now);
}

export async function readHomeStatus(client, control, domain, now = Date.now) {
  if (!['media_player', 'light', 'all'].includes(domain)) throw Error('Ukendt statusområde');
  const label = domain === 'media_player' ? 'medieafspillere' : domain === 'light' ? 'lysenheder' : 'lys, scener og medieafspillere';
  const allowed = domain === 'all' ? new Set(['light','scene','media_player']) : new Set([domain]);
  try {
    const scope = control.current();
    control.assertAllowed(scope);
    if (!client.status().configured) return 'LAN-agenten er ikke konfigureret. Se Hjem → Lokal LAN-agent.';
    const snapshot = await client.homeState();
    control.assertAllowed(scope);
    if (snapshot?.configured === false) return 'Home Assistant er ikke konfigureret på LAN-agenten.';
    if (snapshot?.ok === false || !Array.isArray(snapshot?.entities)) throw Error('Invalid snapshot');
    const observed = Date.parse(snapshot.observedAt);
    const age = now() - observed;
    if (!Number.isFinite(age) || age > 120000 || age < -30000)
      return 'Kunne ikke bekræfte en aktuel måling fra Home Assistant.';
    const rows = snapshot.entities.filter(e => typeof e?.entityId === 'string' &&
      /^(?:media_player|light|scene)\.[a-z0-9_]{1,120}$/u.test(e.entityId) && allowed.has(e.entityId.split('.')[0]));
    if (!rows.length) return 'Ingen ' + label + ' i LAN-agentens svar. Tjek Tilladte HA-enheder under Hjem → Lokal LAN-agent. Listen kan være begrænset til 200 enheder.';
    const time = new Date(observed).toLocaleTimeString('da-DK', {timeZone:'Europe/Copenhagen'});
    return ['Home Assistant · ' + label + ' kl. ' + time + ' (mærke ikke oplyst)',
      ...rows.slice(0, 30).map(e => e.entityId + ' · ' + (states.get(e.state) || 'ukendt')),
      ...(rows.length > 30 ? ['Viser 30 af ' + rows.length + ' enheder.'] : [])
    ].join('\n');
  } catch {
    return 'Kunne ikke hente status fra Home Assistant. Tjek forbindelsen under Hjem → Lokal LAN-agent.';
  }
}

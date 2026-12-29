const media = /\b(?:sonos|media_player|medieafspiller\w*|højttaler\w*|højtaler\w*)\b/iu;
const inquiry = /\b(?:status|tilstand\w*|spiller|afspiller|playing|paused|tilgængelige|forbundet|online|offline|tændt|slukket|adgang til|kan du se|har jeg|i hjemmet|home assistant)\b/iu;
const inventory = /^(?:vis(?: mig)?|list|show|tjek) (?:alle |mine |vores )?(?:sonos|medieafspillere|højttalere|højtalere)[?.!]?$/iu;
const readOnly = /(?:ingen ændringer|uden at ændre|foretag (?:dig )?ikke|kun (?:læsning|status)|read.only|no changes|do not change)/iu;
const command = /(?:^|\s)(?:tænd|sluk|sæt|start|stop|pause|afspil|skru|ændr|aktivér|play|turn|set)(?:\s|$)/iu;

export function asksMediaStatus(message) {
  const text = message.trim().replace(/\s+/gu, ' ');
  return /^!?sonos status[?.!]?$/iu.test(text) ||
    (media.test(text) && (readOnly.test(text) || ((inventory.test(text) || inquiry.test(text)) && !command.test(text))));
}

export function wantsDeviceControl(message) {
  return command.test(message) && !readOnly.test(message) && !/\b(?:ikke|aldrig|never|don't|do not)\b/iu.test(message);
}

const states = new Map(Object.entries({
  playing:'afspiller', paused:'på pause', idle:'inaktiv', standby:'standby',
  off:'slukket', on:'tændt', unavailable:'utilgængelig', buffering:'indlæser'
}));

export async function readMediaStatus(client, control, now = Date.now) {
  try {
    const scope = control.current();
    control.assertAllowed(scope);
    if (!client.status().configured) return 'LAN-agenten er ikke konfigureret. Se Hjem → Lokal LAN-agent.';
    const snapshot = await client.homeState();
    control.assertAllowed(scope);
    if (snapshot?.configured === false) return 'Home Assistant er ikke konfigureret på LAN-agenten.';
    if (!Array.isArray(snapshot?.entities)) throw Error('Invalid snapshot');
    const observed = Date.parse(snapshot.observedAt);
    const age = now() - observed;
    if (!Number.isFinite(age) || age > 120000 || age < -30000)
      return 'Kunne ikke bekræfte en aktuel måling fra Home Assistant.';
    const rows = snapshot.entities.filter(e => typeof e?.entityId === 'string' &&
      /^media_player\.[a-z0-9_]{1,120}$/u.test(e.entityId));
    if (!rows.length) return 'Ingen medieafspillere i LAN-agentens svar. Tjek Tilladte HA-enheder under Hjem → Lokal LAN-agent. Listen kan være begrænset til 200 enheder.';
    const time = new Date(observed).toLocaleTimeString('da-DK', {timeZone:'Europe/Copenhagen'});
    return ['Home Assistant · medieafspillere kl. ' + time + ' (mærke ikke oplyst)',
      ...rows.slice(0, 30).map(e => e.entityId + ' · ' + (states.get(e.state) || 'ukendt')),
      ...(rows.length > 30 ? ['Viser 30 af ' + rows.length + ' medieafspillere.'] : [])
    ].join('\n');
  } catch {
    return 'Kunne ikke hente mediestatus. Tjek forbindelsen under Hjem → Lokal LAN-agent.';
  }
}

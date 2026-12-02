import { redactSecrets } from './privacy.mjs';

function isTailscaleOrLoopbackHost(hostname) {
  if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1') return true;
  const match = hostname.match(/^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const [, b, c, d] = match.map(Number);
  // Tailscale CGNAT range: 100.64.0.0/10
  return b >= 64 && b <= 127 && c <= 255 && d <= 255;
}

export function validateLanAgentUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw new Error('Angiv en privat Tailscale- eller loopback-adresse til LAN-agenten.');
  }
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('LAN-agentens URL skal være en ren origin uden sti eller credentials.');
  }
  if (!isTailscaleOrLoopbackHost(parsed.hostname)) {
    throw new Error('LAN-agenten må kun tilgås via Tailscale (100.64.0.0/10) eller loopback.');
  }
  return parsed.origin;
}

export function createLanAgentClient({
  env = process.env,
  control,
  fetcher = fetch,
} = {}) {
  const rawUrl = env.JARVIS_LAN_AGENT_URL || '';
  const readToken = env.JARVIS_LAN_READ_TOKEN || '';
  const writeToken = env.JARVIS_LAN_WRITE_TOKEN || '';
  const configured = Boolean(rawUrl && readToken.length >= 32);
  const origin = configured ? validateLanAgentUrl(rawUrl) : null;

  async function request(path, { method = 'GET', body, write = false } = {}) {
    if (!configured) throw new Error('Raspberry Pi LAN-agenten er ikke konfigureret.');
    const token = write ? writeToken : readToken;
    if (write && token.length < 32) {
      throw new Error('LAN-agentens særskilte write-token er ikke konfigureret.');
    }
    return control.controlled(async signal => {
      const response = await fetcher(new URL(path, origin), {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      const text = await response.text();
      if (Buffer.byteLength(text) > 256_000) {
        throw new Error('LAN-agentens svar overstiger størrelsesgrænsen.');
      }
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new Error(`Ugyldigt svar fra LAN-agenten (HTTP ${response.status}).`);
      }
      if (!response.ok) {
        throw new Error(redactSecrets(payload?.error || `LAN-agent fejl (${response.status})`, [readToken, writeToken]));
      }
      return redactSecrets(payload, [readToken, writeToken]);
    });
  }

  return {
    status: () => ({
      configured,
      writeConfigured: Boolean(configured && writeToken.length >= 32),
      endpoint: origin,
    }),
    health: () => request('/health'),
    lanDevices: () => request('/lan/devices'),
    piholeSummary: () => request('/security/pihole'),
    securityAlerts: ({ quietHours = false } = {}) =>
      request(`/security/alerts${quietHours ? '?quiet=1' : ''}`),
    homeState: () => request('/home/state'),
    homeAction: action => request('/home/action', { method: 'POST', body: action, write: true }),
    blockPiholeDomain: domain => request('/security/pihole/block', { method: 'POST', body: { domain }, write: true }),
  };
}

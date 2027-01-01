// Shared API client, safe DOM builder, URL validator, and toast helper.
// Strictly uses document.createElement + textContent (safe DOM creation only).
(() => {
  let token = '';
  try { token = globalThis.localStorage?.getItem('jarvisAccessToken') || ''; } catch { token = ''; }
  let toastTimer = null;
  let unauthorizedHandler = null;

  function isCookieSession(value) {
    return typeof value === 'string' && value.startsWith('cookie-session:');
  }

  function getToken() {
    return token;
  }

  function setToken(next) {
    token = typeof next === 'string' ? next : '';
    try {
      if (token) globalThis.localStorage?.setItem('jarvisAccessToken', token);
      else globalThis.localStorage?.removeItem('jarvisAccessToken');
    } catch { /* ignore blocked storage */ }
  }

  function onUnauthorized(fn) {
    unauthorizedHandler = typeof fn === 'function' ? fn : null;
  }

  function notifyUnauthorized(expectedToken) {
    if (expectedToken !== token) return;
    if (unauthorizedHandler) unauthorizedHandler();
  }

  function toast(message) {
    if (typeof document === 'undefined') return;
    const node = document.getElementById('toast');
    if (!node) return;
    node.textContent = String(message || '');
    node.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.add('hidden'), 4500);
  }

  async function api(path, options = {}) {
    const { responseMeta, responseType, ...requestOptions } = options;
    const requestToken = token;
    const authHeaders = requestToken && !isCookieSession(requestToken) ? { Authorization: `Bearer ${requestToken}` } : {};
    const headers = { ...authHeaders, ...(requestOptions.headers || {}) };
    if (requestOptions.body && typeof requestOptions.body === 'string' && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(path, {
      ...requestOptions,
      credentials: 'same-origin',
      headers,
      cache: 'no-store',
    });
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      let payload = null;
      try {
        payload = await response.json();
        detail = payload?.error || detail;
      } catch { /* non-JSON error body */ }
      if (response.status === 401) notifyUnauthorized(requestToken);
      const error = new Error(detail);
      error.status = response.status;
      error.code = payload?.code;
      error.outcome = payload?.outcome;
      error.requestId = payload?.requestId || response.headers.get('X-Jarvis-Request-Id');
      if (error.requestId && /^[0-9a-f-]{36}$/.test(error.requestId)) {
        error.message += ` Reference: ${error.requestId}.`;
      }
      throw error;
    }
    if (responseType === 'blob') return response.blob();
    if (response.headers.get('Content-Type')?.includes('application/json')) return response.json();
    if (path === '/api/realtime' && responseMeta) {
      responseMeta.leaseId = response.headers.get('X-Jarvis-Voice-Lease');
    }
    return response.text();
  }

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = String(v);
      else if (/^on/i.test(k)) {
        if (typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'dataset' && typeof v === 'object') {
        Object.assign(node.dataset, v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child != null && child !== false) {
        node.append(typeof child === 'string' || typeof child === 'number'
          ? document.createTextNode(String(child))
          : child);
      }
    }
    return node;
  }

  function safeUrl(raw, { httpsOnly = false } = {}) {
    if (typeof raw !== 'string' || !raw.trim() || /[\u0000-\u001F\u007F]/.test(raw)) return null;
    try {
      const url = new URL(raw.trim());
      const validProtocol = httpsOnly
        ? url.protocol === 'https:'
        : (url.protocol === 'https:' || url.protocol === 'http:');
      if (!validProtocol || url.username || url.password) return null;
      return url.href;
    } catch {
      return null;
    }
  }

  function pill(level, label) {
    const normalized = ['green', 'yellow', 'red', 'neutral'].includes(level) ? level : 'neutral';
    return el('span', { className: `pill pill-${normalized}` },
      el('span', { className: `status-dot dot-${normalized}`, 'aria-hidden': 'true' }),
      label || normalized);
  }

  function formatTime(value, timeZone = 'Europe/Copenhagen') {
    if (!value || !Number.isFinite(Date.parse(value))) return 'Tidspunkt ukendt';
    try {
      return new Intl.DateTimeFormat('da-DK', {
        timeZone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
      }).format(new Date(value));
    } catch {
      return new Intl.DateTimeFormat('da-DK', {
        timeZone: 'UTC', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
      }).format(new Date(value)) + ' UTC';
    }
  }

  // Create text nodes, safe inline formatting (**bold**, `code`), and validated HTTP(S) anchors only; never interpret HTML.
  function appendSafeLinks(root, value) {
    const text = String(value || '');
    const pattern = /(https?:\/\/[^\s<>"'[\]]+|\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      const token = match[0];
      root.append(document.createTextNode(text.slice(last, match.index)));
      if (token.startsWith('http://') || token.startsWith('https://')) {
        const raw = token.replace(/[.,;!?)]+$/, '');
        const href = safeUrl(raw);
        if (href) {
          root.append(el('a', { href, target: '_blank', rel: 'noopener noreferrer', text: raw }));
        } else {
          root.append(document.createTextNode(raw));
        }
        last = match.index + raw.length;
      } else if (token.startsWith('**') && token.endsWith('**')) {
        root.append(el('strong', { text: token.slice(2, -2) }));
        last = match.index + token.length;
      } else if (token.startsWith('`') && token.endsWith('`')) {
        root.append(el('code', { text: token.slice(1, -1) }));
        last = match.index + token.length;
      } else {
        root.append(document.createTextNode(token));
        last = match.index + token.length;
      }
    }
    root.append(document.createTextNode(text.slice(last)));
  }

  globalThis.JarvisApi = Object.freeze({
    getToken, setToken, isCookieSession, onUnauthorized, notifyUnauthorized,
    api, toast, el, safeUrl, pill, formatTime, appendSafeLinks,
  });
})();

// Application bootstrap, auth session lifecycle, 4-view router, Global Search modal, and polling.
(() => {
  if (typeof document === 'undefined') return;

  const { api, toast, el, getToken, setToken, onUnauthorized } = globalThis.JarvisApi;
  const byId = id => document.getElementById(id);

  let currentRoute = globalThis.JarvisNavigation.fromURL(window.location.href);
  let aiReady = false;
  let serverLocalOnly = false;
  let ollamaConfigured = false;
  let chatContext = null;

  function b64uToUint8Array(b64u) {
    const str = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = '='.repeat((4 - (str.length % 4)) % 4);
    const bin = atob(str + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bufToB64u(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  async function checkPasskeyLoginAvailability() {
    const btn = byId('login-passkey-btn');
    if (!btn) return;
    if (typeof window === 'undefined' || !('PublicKeyCredential' in window) || !navigator.credentials?.get) {
      btn.hidden = true;
      return;
    }
    try {
      const resp = await fetch('/api/auth/passkey/login/options', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        cache: 'no-store',
      });
      if (!resp.ok) {
        btn.hidden = true;
        return;
      }
      const data = await resp.json();
      btn.hidden = data?.available !== true;
    } catch {
      btn.hidden = true;
    }
  }

  function showLogin() {
    byId('login')?.classList.remove('hidden');
    byId('workspace')?.classList.add('hidden');
    checkPasskeyLoginAvailability();
  }

  function showWorkspace() {
    byId('login')?.classList.add('hidden');
    byId('workspace')?.classList.remove('hidden');
  }

  onUnauthorized(() => {
    setToken('');
    startView.clearState?.();
    v11Hub?.clearState?.();
    commandView.clearState();
    homeView.clearState?.();
    agentsView.clearPrivateState?.();
    closeMoreSheet();
    showLogin();
  });

  function isWorkspaceVisible() {
    const ws = byId('workspace');
    return Boolean(ws && !ws.classList.contains('hidden'));
  }

  // Mobile More Sheet (accessible dialog for secondary destinations on <= 767px)
  const moreSheet = byId('mobile-more-sheet');
  const moreToggle = byId('mobile-more-toggle');

  function openMoreSheet() {
    if (!moreSheet || !isWorkspaceVisible()) return;
    moreSheet.classList.remove('hidden');
    moreToggle?.setAttribute('aria-expanded', 'true');
    byId('mobile-more-close')?.focus?.();
  }

  function closeMoreSheet({ restoreFocus = false } = {}) {
    if (!moreSheet || moreSheet.classList.contains('hidden')) return;
    moreSheet.classList.add('hidden');
    moreToggle?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) moreToggle?.focus?.();
  }

  moreToggle?.addEventListener('click', () => {
    if (moreSheet?.classList.contains('hidden')) openMoreSheet();
    else closeMoreSheet({ restoreFocus: true });
  });
  byId('mobile-header-menu')?.addEventListener('click', () => {
    if (moreSheet?.classList.contains('hidden')) openMoreSheet();
    else closeMoreSheet({ restoreFocus: false });
  });
  byId('mobile-more-close')?.addEventListener('click', () => closeMoreSheet({ restoreFocus: true }));
  moreSheet?.addEventListener('click', event => {
    if (event.target === moreSheet) closeMoreSheet({ restoreFocus: true });
  });

  // Global Search Modal (Cmd/Ctrl+K, Escape)
  const searchModal = byId('search-modal');
  const searchInput = byId('search-input');
  const searchResults = byId('search-results');

  function openSearchModal() {
    if (!searchModal || !isWorkspaceVisible()) return;
    closeMoreSheet();
    searchModal.classList.remove('hidden');
    searchInput?.focus();
  }

  function closeSearchModal() {
    if (!searchModal) return;
    searchModal.classList.add('hidden');
  }

  byId('global-search-open')?.addEventListener('click', openSearchModal);
  byId('mobile-search-open')?.addEventListener('click', openSearchModal);
  byId('mobile-more-search')?.addEventListener('click', openSearchModal);
  byId('search-close')?.addEventListener('click', closeSearchModal);
  searchModal?.addEventListener('click', event => {
    if (event.target === searchModal) closeSearchModal();
  });

  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (searchModal?.classList.contains('hidden')) openSearchModal();
      else closeSearchModal();
    } else if (event.key === 'Escape') {
      if (searchModal && !searchModal.classList.contains('hidden')) {
        event.preventDefault();
        closeSearchModal();
      } else if (moreSheet && !moreSheet.classList.contains('hidden')) {
        event.preventDefault();
        closeMoreSheet({ restoreFocus: true });
      }
    }
  });

  byId('search-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const query = (searchInput?.value || '').trim();
    if (!query || !searchResults) return;
    searchResults.replaceChildren(el('p', { className: 'muted small-text', text: 'Søger …' }));

    const [knowRes, orgRes, recRes, docRes, archRes, pbRes] = await Promise.allSettled([
      api('/api/knowledge/search', { method: 'POST', body: JSON.stringify({ query }) }),
      api('/api/organizer/search', { method: 'POST', body: JSON.stringify({ query }) }),
      api(`/api/receipts?q=${encodeURIComponent(query)}`),
      api(`/api/documents/search?q=${encodeURIComponent(query)}&limit=4`),
      api(`/api/archive/search?q=${encodeURIComponent(query)}&limit=4`),
      api('/api/playbooks'),
    ]);

    const items = [];
    if (knowRes.status === 'fulfilled') {
      for (const hit of (knowRes.value.results || knowRes.value.items || []).slice(0, 5)) {
        items.push({ kind: 'Viden', title: hit.title || hit.text || hit.summary || 'Resultat', detail: hit.snippet || hit.detail || '', target: { view: 'agents' } });
      }
    }
    if (orgRes.status === 'fulfilled') {
      for (const hit of (orgRes.value.results || orgRes.value.items || []).slice(0, 5)) {
        items.push({ kind: 'Liste', title: hit.title || hit.text || 'Punkt', detail: hit.collectionTitle || '', target: { view: 'home' } });
      }
    }
    if (recRes.status === 'fulfilled') {
      for (const r of (recRes.value.receipts || []).slice(0, 4)) {
        items.push({ kind: 'Kvittering', title: `${r.itemTitle} (${r.merchant || ''})`, detail: `Garanti til ${r.warrantyExpiresAt || 'ukendt'}`, target: { view: 'food', tab: 'receipts' } });
      }
    }
    if (docRes.status === 'fulfilled') {
      for (const m of (docRes.value.matches || []).slice(0, 4)) {
        items.push({ kind: 'Dokument', title: m.title || m.filename || 'Husstandsdokument', detail: String(m.snippet || m.text || '').slice(0, 140), target: { view: 'home-network' } });
      }
    }
    if (archRes.status === 'fulfilled') {
      for (const m of (archRes.value.matches || archRes.value.results || []).slice(0, 4)) {
        items.push({ kind: 'Samtalearkiv', title: `${m.role === 'user' ? 'Dig' : 'ASTINUS'} · ${String(m.at || '').slice(0, 10)}`, detail: String(m.snippet || m.text || '').slice(0, 140), target: { view: 'agents', hash: '#archive-search-form' } });
      }
    }
    if (pbRes.status === 'fulfilled') {
      const qLower = query.toLowerCase();
      for (const pb of (pbRes.value.playbooks || []).filter(p => `${p.title} ${p.description} ${(p.triggers || []).join(' ')}`.toLowerCase().includes(qLower)).slice(0, 4)) {
        items.push({ kind: 'Playbook', title: `${pb.title || pb.name} (${pb.status === 'approved' ? 'Aktiv' : 'Kladde'})`, detail: pb.description || '', target: { view: 'agents', hash: '#playbooks-list' } });
      }
    }

    searchResults.replaceChildren();
    if (!items.length) {
      searchResults.append(el('p', { className: 'muted small-text', text: 'Ingen resultater fundet.' }));
      return;
    }
    for (const item of items) {
      searchResults.append(el('div', { className: 'list-row' },
        el('div', { className: 'stack-sm' },
          el('strong', { text: item.title }),
          item.detail ? el('span', { className: 'muted small-text', text: item.detail }) : null,
        ),
        el('div', { className: 'row-actions' },
          el('span', { className: 'pill pill-neutral', text: item.kind }),
          item.target ? el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Åbn',
            onClick: () => {
              closeSearchModal();
              if (item.target.hash) window.location.hash = item.target.hash;
              navigate(item.target.view, item.target.tab ? { tab: item.target.tab } : {});
            },
          }) : null,
        ),
      ));
    }
  });

  // Mount the 5 views (Start + 4 domain views)
  const startView = globalThis.JarvisStartView.mount({
    navigate: (view, opts) => navigate(view, opts),
    onPrefillPrompt: prompt => {
      const field = byId('message');
      if (!field) return;
      field.value = String(prompt || '');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.focus();
    },
    isActive: () => currentRoute.view === 'start',
  });

  const v11Hub = globalThis.JarvisV11Hub?.mount({
    isStartActive: () => currentRoute.view === 'start',
    isAgentsActive: () => currentRoute.view === 'agents',
  });

  const commandView = globalThis.JarvisCommandView.mount({
    navigate: (view, opts) => navigate(view, opts),
    onRefreshAll: () => refreshBootstrap(),
    getAiReady: () => aiReady,
  });

  const foodView = globalThis.JarvisFoodView.mount({
    navigate: (view, opts) => navigate(view, opts),
    onAskChat: prompt => {
      navigate('home');
      commandView.prefillPrompt(prompt);
    },
  });

  const homeView = globalThis.JarvisHomeView.mount({
    onAskChat: prompt => {
      navigate('home');
      commandView.prefillPrompt(prompt);
    },
  });

  const agentsView = globalThis.JarvisAgentsView.mount({
    navigate: (view, opts) => navigate(view, opts),
    onStopVoice: () => commandView.stopVoice(),
  });

  async function streamMessage(outgoing, onStep) {
    const privateLocal = Boolean(commandView.isPrivateLocal?.());
    const response = await fetch('/api/message/stream', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ message: outgoing, ...(privateLocal ? { privateLocal: true } : {}) }),
      cache: 'no-store',
    });
    if (!response.ok) {
      let body = {};
      try { body = await response.json(); } catch { /* ignore */ }
      throw Object.assign(new Error(body.error || `HTTP ${response.status}`), {
        status: response.status,
        code: body.code,
        outcome: body.outcome,
      });
    }
    const contentType = String(response.headers.get('content-type') || '');
    if (!contentType.includes('text/event-stream') || !response.body?.getReader) {
      return response.json();
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = null;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let eventName = 'message';
        let dataStr = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (dataStr) {
          let payload = {};
          try { payload = JSON.parse(dataStr); } catch { /* ignore malformed frame */ }
          if (eventName === 'progress' && payload.label) {
            onStep?.(payload.label);
            commandView.updateExecutionProgress?.(payload);
          } else if (['tool_start', 'tool_result', 'provider', 'fallback'].includes(eventName)) {
            if (payload.label) onStep?.(payload.label);
            commandView.updateExecutionProgress?.(payload);
          } else if (eventName === 'done') {
            finished = payload;
          } else if (eventName === 'error') {
            commandView.renderExecutionTrace?.({
              provider: payload.provider || '',
              fallbackFrom: payload.fallbackFrom || '',
              unavailableIntegrations: payload.unavailableIntegrations || [],
              steps: [{ label: payload.label || 'Anmodning', status: 'failed', provider: payload.provider || '', note: payload.error || 'Samtalen kunne ikke færdiggøres.' }],
            }, { live: false });
            throw Object.assign(new Error(payload.error || 'Samtalen kunne ikke færdiggøres.'), {
              code: payload.code,
              outcome: payload.outcome || 'unknown',
            });
          }
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
    if (!finished) {
      throw Object.assign(new Error('Forbindelsen blev afbrudt før svaret blev bekræftet.'), { outcome: 'unknown' });
    }
    return finished;
  }

  // Match the server's model-free, read-only follow-ups. A store name alone
  // is a clarification only immediately after the owner was asked to choose.
  let storeChoiceUntil = 0;
  function canSendGroceryRead(value, awaitingChoice) {
    const text = value.toLowerCase().trim().replace(/\s+/gu, ' ').replace(/[?.!]$/u, '');
    return /^(?:vis|find|hent|tjek) (?:dagens |ugens |aktuelle )?tilbud (?:fra|hos) (?:nemlig(?:\.com)?|bilkatogo|rema ?1000)$/u.test(text)
      || /^(?:hvornår kan (?:nemlig(?:\.com)?|bilkatogo|rema ?1000) levere|(?:vis (?:leverings|afhentnings)tider|hvilke (?:leverings|afhentnings)tider er (?:der|tilgængelige)) (?:hos|fra) (?:nemlig(?:\.com)?|bilkatogo|rema ?1000)|hvornår kan de levere|hvilke leveringstider har de|hvornår kan jeg hente)(?: i dag| i morgen)?$/u.test(text)
      || (awaitingChoice && /^(?:nemlig(?:\.com)?|bilkatogo|rema ?1000)$/u.test(text));
  }

  // Attach durable chat drafts
  const chatController = globalThis.JarvisChat.attach({
    document,
    api,
    refresh: () => refreshBootstrap(),
    getToken,
    getContext: () => chatContext,
    setContext: next => { chatContext = next; },
    canSend: () => aiReady
      || (serverLocalOnly && ollamaConfigured)
      || Boolean(commandView.isPrivateLocal?.())
      || (!serverLocalOnly && !chatContext && canSendGroceryRead(byId('message')?.value || '', Date.now() < storeChoiceUntil))
      || (!serverLocalOnly && !chatContext && /^(?:(?:vis|find|hent|tjek) (?:tilbud og (?:leverings|afhentnings)tider|(?:leverings|afhentnings)tider og tilbud)(?: (?:hos|fra|på) (?:nemlig(?:\.com)?|bilkatogo|rema ?1000))?|(?:brug handlemcp til at (?:hente|finde)|vis|hent|find) (?:fem|5) (?:aktuelle )?tilbud(?: med priser)? (?:fra|hos) (?:henholdsvis )?nemlig(?:\.com)? og rema ?1000(?: med priser)?|brug handlemcp til at (?:undersøge|finde|tjekke|hente) (?:aktuelle )?tilbud på .{1,80} hos (?:alle butikker|de butikker,? du har adgang til))[?.!]?$/iu.test((byId('message')?.value || '').trim().replace(/\s+/gu, ' ')))
      || (!serverLocalOnly && !chatContext && /^!(?:(?:sonos|lys) status|hjem(?: (?:status|(?:pause|afspil|lydstyrke|tænd|sluk|scene) [a-z_]+\.[a-z0-9_]{1,120}(?: \d{1,2})?))?)[?.!]?$/iu.test((byId('message')?.value || '').trim().replace(/\s+/gu, ' ')))
      || /^(?:!web status|!dagsplan|!beslutninger(?:\s+[a-z_]+:[a-z0-9_-]{1,120})?|!opfølg(?:\s+\d+)?|hvad skal jeg være opmærksom på i dag[?]?)$/iu.test((byId('message')?.value || '').trim())
      || /^(?:!værktøjer|værktøjsstatus|hvilke værktøjer har du adgang til(?:,? hvilke virker,? og hvilke kræver yderligere opsætning)?)[?.!]?$/iu.test((byId('message')?.value || '').trim().replace(/\s+/gu, ' ')),
    streamMessage,
    onReply: ({ prompt, answer, execution }) => {
      storeChoiceUntil = answer === 'Hvilken butik mener du – Nemlig, BilkaToGo eller REMA 1000?'
        ? Date.now() + 300000 : 0;
      commandView.showEphemeralTurn?.(prompt, answer, execution);
      if (/\b(?:handlemcp|tilbud|nemlig|bilkatogo|rema|openclaw|værktøj)/iu.test(String(prompt || ''))
        || (Array.isArray(execution?.steps) && execution.steps.length > 0)) {
        agentsView.notifyToolActivity?.();
      }
    },
  });

  function dockComposerForView(view) {
    const dock = byId('shared-composer-dock');
    const targetSlot = byId(view === 'start' ? 'start-composer-slot' : 'home-composer-slot');
    if (dock && targetSlot && dock.parentElement !== targetSlot) {
      targetSlot.append(dock);
    }
  }

  byId('message-form')?.addEventListener('submit', () => {
    if (currentRoute.view === 'start' && (byId('message')?.value || '').trim()) {
      navigate('home');
    }
  });

  const viewScrollPositions = new Map();

  function applyRoute(route, { fromHistory = false, replace = false } = {}) {
    const previousView = currentRoute?.view || '';
    const changedView = Boolean(previousView && previousView !== route.view);
    const mainEl = byId('main-content');
    if (previousView === 'start' && route.view !== 'start') {
      startView.leave?.();
      agentsView.clearStartBriefingSummary?.();
    }
    if (changedView) {
      const currentScroll = Math.max(
        typeof mainEl?.scrollTop === 'number' ? Math.round(mainEl.scrollTop) : 0,
        typeof window.scrollY === 'number' ? Math.round(window.scrollY) : 0,
      );
      viewScrollPositions.set(previousView, Math.max(0, currentScroll));
    }
    currentRoute = route;
    document.title = `ASTINUS · ${route.title}`;

    for (const panel of document.querySelectorAll('[data-view-panel]')) {
      panel.classList.toggle('hidden', panel.dataset.viewPanel !== route.view);
    }
    dockComposerForView(route.view);

    for (const link of document.querySelectorAll('[data-view]')) {
      const linkView = link.dataset.view;
      const linkAttention = link.dataset.attention === '1';
      const linkTab = link.dataset.tab || '';
      let active = false;
      if (linkAttention) {
        active = route.view === 'home' && route.attention === true;
      } else if (linkTab) {
        active = route.view === linkView && route.tab === linkTab;
      } else if (linkView === 'home' && link.closest?.('.sidebar-nav')) {
        active = route.view === 'home' && route.attention !== true;
      } else {
        active = linkView === route.view;
      }
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }

    if (moreToggle) {
      const moreActive = route.view === 'agents' || (route.view === 'home' && route.attention === true);
      moreToggle.classList.toggle('active', moreActive);
    }

    if (!fromHistory) {
      const nextUrl = globalThis.JarvisNavigation.toURL(window.location.href, route);
      if (replace) history.replaceState({ view: route.view, tab: route.tab, attention: route.attention }, '', nextUrl);
      else history.pushState({ view: route.view, tab: route.tab, attention: route.attention }, '', nextUrl);
    }

    if (route.panel === 'search') openSearchModal();

    if (route.view === 'home' && route.attention) {
      const approvalsPanel = byId('approvals-panel');
      if (approvalsPanel) {
        approvalsPanel.open = true;
        approvalsPanel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      }
    }

    const hashId = /^#[a-z0-9-]+$/i.test(window.location.hash || '') ? window.location.hash.slice(1) : '';
    let hashAgentsTab = null;
    if (hashId) {
      const targetEl = byId(hashId);
      if (targetEl) {
        const tabPanel = targetEl.closest?.('[data-agents-tab-panel]');
        if (tabPanel?.dataset?.agentsTabPanel) hashAgentsTab = tabPanel.dataset.agentsTabPanel;
        if (hashId === 'approvals-panel') targetEl.open = true;
        setTimeout(() => targetEl.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 120);
      }
    } else if (changedView) {
      const restoreY = fromHistory ? (viewScrollPositions.get(route.view) || 0) : 0;
      const runScroll = () => {
        if (mainEl && typeof mainEl.scrollTop === 'number') mainEl.scrollTop = restoreY;
        if (typeof window.scrollTo === 'function') window.scrollTo({ top: restoreY, left: 0, behavior: 'auto' });
      };
      if (fromHistory && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(runScroll);
      } else {
        runScroll();
      }
    }

    if (route.view === 'agents') {
      agentsView.setTab?.(hashAgentsTab || route.tab || 'overview', { silent: true });
    }

    if (isWorkspaceVisible() && getToken()) {
      refreshActiveView();
    }
  }

  function navigate(view, options = {}) {
    const route = globalThis.JarvisNavigation.resolve(view, options);
    applyRoute(route, { replace: Boolean(options.replace) });
    if (route.view === 'food' && route.tab) {
      foodView.setTab(route.tab, { silent: true });
    }
  }

  document.addEventListener('click', event => {
    const link = event.target?.closest?.('[data-view]');
    if (!link) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    closeMoreSheet();
    const activeEl = document.activeElement;
    if (activeEl && /^(INPUT|TEXTAREA)$/.test(activeEl.tagName || '') && typeof activeEl.blur === 'function') {
      activeEl.blur();
    }
    const opts = {};
    if (link.dataset.attention === '1') opts.attention = true;
    if (link.dataset.tab) opts.tab = link.dataset.tab;
    navigate(link.dataset.view, opts);
  });

  window.addEventListener('popstate', () => {
    closeMoreSheet();
    const route = globalThis.JarvisNavigation.fromURL(window.location.href);
    applyRoute(route, { fromHistory: true });
    if (route.view === 'food' && route.tab) foodView.setTab(route.tab, { silent: true });
  });

  function refreshActiveView() {
    if (!getToken() || !isWorkspaceVisible()) return;
    if (currentRoute.view === 'start') {
      startView.refresh();
      v11Hub?.refreshStart();
      agentsView.refreshStartBriefingSummary?.();
    } else if (currentRoute.view === 'home') {
      commandView.refreshApprovals();
      commandView.refreshPulse?.();
    } else if (currentRoute.view === 'food') {
      foodView.setTab(currentRoute.tab || 'meals', { silent: true });
    } else if (currentRoute.view === 'home-network') {
      commandView.refreshGlance();
      homeView.refresh();
    } else if (currentRoute.view === 'agents') {
      agentsView.refresh();
      v11Hub?.refreshAgentsActivity();
    }
  }

  async function refreshBootstrap() {
    const sessionToken = getToken();
    const state = await api('/api/state?scope=bootstrap');
    if (sessionToken && sessionToken !== getToken()) return;
    const wasHidden = !isWorkspaceVisible();
    showWorkspace();
    aiReady = state.configured === true;
    serverLocalOnly = Boolean(state.localOnly);
    ollamaConfigured = state.ollamaConfigured === true;
    commandView.acceptHistoryPage({ items: state.history || [], ...(state.historyPagination || {}) });
    commandView.renderAiReadiness(aiReady, { localOnly: serverLocalOnly, isolatedWeb: state.isolatedWeb === true, ollamaConfigured });
    const statusPill = byId('astinus-status-pill');
    if (statusPill && (statusPill.textContent || '').trim() === 'Henter status') {
      const dotCls = aiReady ? 'dot-green' : 'dot-neutral';
      const label = serverLocalOnly ? 'Lokal tilstand' : (aiReady ? 'Klar' : 'Begrænset');
      statusPill.replaceChildren(
        el('span', { class: `status-dot ${dotCls}`, 'aria-hidden': 'true' }),
        document.createTextNode(label),
      );
    }
    if (wasHidden) {
      if (currentRoute.panel === 'search') openSearchModal();
      if (currentRoute.view === 'home' && currentRoute.attention) {
        byId('approvals-panel').open = true;
      byId('approvals-panel')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      }
    }
    document.dispatchEvent(new CustomEvent('jarvis:refreshed'));
    refreshActiveView();
  }

  // Login form
  let loginInProgress = false;
  byId('login-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const tokenInput = byId('token');
    const presented = (tokenInput?.value || '').trim();
    if (!presented) return;
    loginInProgress = true;
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: presented }),
        cache: 'no-store',
      });
      if (!response.ok) {
        let detail = `HTTP ${response.status}`;
        try { detail = (await response.json()).error || detail; } catch { /* ignore */ }
        throw new Error(detail);
      }
      const payload = await response.json();
      setToken(`cookie-session:${payload.sessionEpoch}`);
      if (tokenInput) tokenInput.value = '';
      await refreshBootstrap();
    } catch (error) {
      setToken('');
      toast(error.message);
    } finally {
      loginInProgress = false;
    }
  });

  byId('login-passkey-btn')?.addEventListener('click', async () => {
    const btn = byId('login-passkey-btn');
    if (typeof window === 'undefined' || !('PublicKeyCredential' in window) || !navigator.credentials?.get) {
      toast('Din browser understøtter ikke Passkeys.');
      return;
    }
    loginInProgress = true;
    if (btn) btn.disabled = true;
    try {
      const optResp = await fetch('/api/auth/passkey/login/options', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        cache: 'no-store',
      });
      if (!optResp.ok) {
        let detail = `HTTP ${optResp.status}`;
        try { detail = (await optResp.json()).error || detail; } catch { /* ignore */ }
        throw new Error(detail);
      }
      const opts = await optResp.json();
      if (!opts?.available || !opts?.challenge) {
        if (btn) btn.hidden = true;
        throw new Error('Ingen Passkey er registreret endnu.');
      }
      const publicKey = {
        challenge: b64uToUint8Array(opts.challenge),
        rpId: opts.rpId,
        timeout: opts.timeout || 120_000,
        userVerification: opts.userVerification || 'preferred',
        allowCredentials: (opts.allowCredentials || []).map(c => ({
          ...c,
          id: b64uToUint8Array(c.id),
        })),
      };
      const cred = await navigator.credentials.get({ publicKey });
      if (!cred) throw new Error('Passkey-login blev annulleret.');
      const verifyResp = await fetch('/api/auth/passkey/login/verify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challenge: opts.challenge,
          credentialId: cred.id || bufToB64u(cred.rawId),
          response: {
            clientDataJSON: bufToB64u(cred.response.clientDataJSON),
            authenticatorData: bufToB64u(cred.response.authenticatorData),
            signature: bufToB64u(cred.response.signature),
          },
        }),
        cache: 'no-store',
      });
      if (!verifyResp.ok) {
        let detail = `HTTP ${verifyResp.status}`;
        try { detail = (await verifyResp.json()).error || detail; } catch { /* ignore */ }
        throw new Error(detail);
      }
      const payload = await verifyResp.json();
      setToken(`cookie-session:${payload.sessionEpoch}`);
      toast(`Logget ind med Passkey (${payload.passkeyLabel || 'enhed'}).`);
      await refreshBootstrap();
    } catch (error) {
      setToken('');
      toast(error.message || 'Passkey-login fejlede.');
    } finally {
      if (btn) btn.disabled = false;
      loginInProgress = false;
    }
  });

  // Logout (sidebar, mobile More sheet, and settings button)
  let logoutInProgress = false;
  async function performLogout() {
    if (logoutInProgress) return;
    logoutInProgress = true;
    // Invalidate the client session before awaiting server cookie revocation.
    setToken('');
    const buttons = [byId('logout-settings'), byId('logout-sidebar'), byId('mobile-more-logout')].filter(Boolean);
    for (const b of buttons) b.disabled = true;
    startView.clearState?.();
    v11Hub?.clearState?.();
    commandView.clearState();
    homeView.clearState?.();
    agentsView.clearPrivateState?.();
    closeMoreSheet();
    storeChoiceUntil = 0;
    chatController.clearDraft();
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', keepalive: true });
    } catch { /* Offline logout still clears local session state */ }
    finally {
      aiReady = false;
      serverLocalOnly = false;
      ollamaConfigured = false;
      setToken('');
      closeSearchModal();
      byId('search-results')?.replaceChildren();
      showLogin();
      for (const b of buttons) b.disabled = false;
      logoutInProgress = false;
      byId('token')?.focus?.();
    }
  }

  byId('logout-settings')?.addEventListener('click', performLogout);
  byId('logout-sidebar')?.addEventListener('click', performLogout);
  byId('mobile-more-logout')?.addEventListener('click', performLogout);
  // Initial route + session restore
  async function bootstrap() {
    const initial = globalThis.JarvisNavigation.fromURL(window.location.href);
    applyRoute(initial, { replace: true });
    if (initial.view === 'food' && initial.tab) foodView.setTab(initial.tab, { silent: true });

    try {
      const session = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' }).then(r => r.json());
      if (loginInProgress || isWorkspaceVisible()) return;
      if (session?.authenticated) {
        setToken(`cookie-session:${session.sessionEpoch}`);
        await refreshBootstrap();
        return;
      }
    } catch { /* fall through to token check */ }

    if (loginInProgress || isWorkspaceVisible()) return;
    if (getToken()) {
      refreshBootstrap().catch(() => showLogin());
    } else {
      showLogin();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Calm visibility-aware polling
  setInterval(() => {
    if (getToken() && isWorkspaceVisible() && document.visibilityState === 'visible') {
      if (currentRoute.view === 'home') {
        refreshBootstrap().catch(error => toast(error.message));
      } else if (currentRoute.view === 'home-network') {
        homeView.refresh();
      }
    }
  }, 30_000);
})();

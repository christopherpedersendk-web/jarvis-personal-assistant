// JARVIS v6.0.0 Streamlined GUI Hub
// Surfaces live Transit, DK2 Spot Prices + DMI Weather, Home & Network traffic lights,
// HandleMCP multi-store shopping (Nemlig, BilkaToGo, REMA 1000), Price Watches, Gifts,
// Receipt Vault, and OpenClaw per-skill toggles without duplicating legacy forms.
(() => {
  const STATUS_LABELS = { green: 'Grøn · OK', yellow: 'Gul · Advarsel', red: 'Rød · Kritisk', unknown: 'Ikke forbundet' };
  const qs = id => document.getElementById(id);

  async function safeApi(path, options = {}) {
    if (typeof window.api === 'function') return window.api(path, options);
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function isSignedIn() {
    const ws = qs('workspace');
    return Boolean(ws && !ws.classList.contains('hidden'));
  }

  function pill(level, label) {
    const span = document.createElement('span');
    span.className = `v6-pill v6-pill-${level || 'unknown'}`;
    span.textContent = label || STATUS_LABELS[level] || 'Ukendt';
    return span;
  }

  function makeCard(title, badge = null) {
    const card = document.createElement('article');
    card.className = 'v6-card';
    const head = document.createElement('div');
    head.className = 'v6-card-head';
    const h = document.createElement('span');
    h.textContent = title;
    head.append(h);
    if (badge) head.append(badge);
    card.append(head);
    return card;
  }

  // 1. Today Command Bar & 4-Card Live Glance Strip
  function mountTodayHub() {
    const host = qs('v6-today-hub');
    if (!host || host.dataset.mounted) return;
    host.dataset.mounted = '1';

    const form = document.createElement('form');
    form.className = 'v6-command-bar';
    form.setAttribute('aria-label', 'Hurtig besked til JARVIS');
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 600;
    input.placeholder = 'Spørg JARVIS om afgange, madplan, priser, hjemmet eller kodeopgaver … (samme som Discord)';
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'primary';
    submit.textContent = 'Send';
    form.append(input, submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      qs('global-chat-open')?.click();
      const chatInput = qs('message-input');
      if (chatInput) {
        chatInput.value = text;
        qs('message-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
    });

    const grid = document.createElement('div');
    grid.className = 'v6-glance-grid';
    grid.id = 'v6-glance-grid';
    host.append(form, grid);
  }

  async function refreshTodayHub() {
    const grid = qs('v6-glance-grid');
    if (!grid || !isSignedIn()) return;

    const [transitRes, energyRes, healthRes, receiptsRes] = await Promise.allSettled([
      safeApi('/api/transit/departures?limit=3'),
      safeApi('/api/energy-weather'),
      safeApi('/api/home-network-health'),
      safeApi('/api/receipts?expiringDays=30'),
    ]);

    grid.replaceChildren();

    // Card 1: Rejseplanen Transit
    const transitCard = makeCard('Næste afgange', pill('unknown', 'Rejseplanen 2.0'));
    if (transitRes.status === 'fulfilled' && transitRes.value.departures?.length) {
      const stop = transitRes.value.stops?.[0]?.name || 'Emdrup St.';
      const meta = document.createElement('p');
      meta.className = 'v6-card-meta';
      meta.textContent = stop;
      const ul = document.createElement('ul');
      ul.className = 'v6-list';
      for (const dep of transitRes.value.departures.slice(0, 3)) {
        const li = document.createElement('li');
        li.className = 'v6-list-item';
        const left = document.createElement('span');
        left.textContent = `${dep.line} → ${dep.direction}`;
        const right = document.createElement('strong');
        const delay = dep.cancelled ? ' AFLYST' : dep.delayMinutes > 0 ? ` (+${dep.delayMinutes}m)` : '';
        right.textContent = `${dep.effectiveTime}${delay}`;
        li.append(left, right);
        ul.append(li);
      }
      transitCard.append(meta, ul);
    } else {
      const meta = document.createElement('p');
      meta.className = 'v6-card-meta';
      meta.textContent = 'Tilføj REJSEPLANEN_API_KEY i .env for live afgange fra Emdrup St.';
      transitCard.append(meta);
    }
    grid.append(transitCard);

    // Card 2: DK2 Spot Prices + DMI Weather
    const ew = energyRes.status === 'fulfilled' ? energyRes.value : null;
    const spotLevel = ew?.spotPrices?.level || 'unknown';
    const ewCard = makeCard(
      'Vejr & Elpris DK2',
      pill(spotLevel, ew?.spotPrices?.available ? `${ew.spotPrices.current.priceDkkPerKwh} kr/kWh` : 'Henter …')
    );
    const ewP1 = document.createElement('p');
    ewP1.className = 'v6-card-meta';
    ewP1.textContent = ew?.weather?.available
      ? `${ew.weather.current.temperatureC} °C · ${ew.weather.current.condition}. ${ew.weather.commuteAdvice}`
      : 'Vejrdata (DMI HARMONIE) utilgængelig lige nu.';
    const ewP2 = document.createElement('p');
    ewP2.className = 'v6-card-meta';
    ewP2.textContent = ew?.spotPrices?.cheapestWindow
      ? `Billigste 3t: kl. ${ew.spotPrices.cheapestWindow.startHourDK.slice(11, 16)} (${ew.spotPrices.cheapestWindow.avgDkkPerKwh} kr/kWh)`
      : '';
    ewCard.append(ewP1, ewP2);
    grid.append(ewCard);

    // Card 3: Home & Network Traffic Light
    const health = healthRes.status === 'fulfilled' ? healthRes.value : null;
    const overall = health?.overall || 'unknown';
    const healthCard = makeCard('Hjem & Netværk', pill(overall));
    const healthMeta = document.createElement('p');
    healthMeta.className = 'v6-card-meta';
    healthMeta.textContent = health?.configured
      ? `Grøn: ${health.counts?.green || 0} · Gul: ${health.counts?.yellow || 0} · Rød: ${health.counts?.red || 0}`
      : 'Raspberry Pi LAN-agent ikke forbundet endnu.';
    const openHomeBtn = document.createElement('button');
    openHomeBtn.type = 'button';
    openHomeBtn.className = 'secondary';
    openHomeBtn.textContent = 'Åbn trafiklys-overblik';
    openHomeBtn.addEventListener('click', () => document.querySelector('[data-tab="smart-home"]')?.click());
    healthCard.append(healthMeta, openHomeBtn);
    grid.append(healthCard);

    // Card 4: Expiring Warranties & Receipts
    const exp = receiptsRes.status === 'fulfilled' ? (receiptsRes.value.receipts || []) : [];
    const recCard = makeCard(
      'Kvitteringer & Garanti',
      pill(exp.length ? 'yellow' : 'green', exp.length ? `${exp.length} udløber snart` : 'Alt OK')
    );
    const recMeta = document.createElement('p');
    recMeta.className = 'v6-card-meta';
    recMeta.textContent = exp.length
      ? exp.slice(0, 2).map(r => `${r.itemTitle} (${r.merchant})`).join(' · ')
      : 'Send !kvittering med foto i Discord for 2-års reklamationsret.';
    recCard.append(recMeta);
    grid.append(recCard);
  }

  // 2. Promote Home & Network Traffic Lights to Hjem tab
  function mountHomeHealthHub() {
    const host = qs('v6-home-health-hub');
    if (!host || host.dataset.mounted) return;
    host.dataset.mounted = '1';

    const head = document.createElement('div');
    head.className = 'section-heading';
    const h2 = document.createElement('h2');
    h2.textContent = 'Hjem & Netværk · Trafiklys';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary';
    btn.textContent = 'Opdater';
    head.append(h2, btn);

    const summary = document.createElement('p');
    summary.className = 'muted small-text';
    summary.id = 'v6-home-health-summary';

    const grid = document.createElement('div');
    grid.className = 'home-network-health-grid';
    grid.id = 'v6-home-health-grid';

    host.append(head, summary, grid);
    btn.addEventListener('click', refreshHomeHealthHub);
  }

  async function refreshHomeHealthHub() {
    const summary = qs('v6-home-health-summary');
    const grid = qs('v6-home-health-grid');
    if (!summary || !grid || !isSignedIn()) return;
    try {
      const report = await safeApi('/api/home-network-health');
      summary.textContent = `Samlet: ${STATUS_LABELS[report.overall] || 'Ukendt'} · Grøn: ${report.counts.green} · Gul: ${report.counts.yellow} · Rød: ${report.counts.red}`;
      grid.replaceChildren();
      for (const item of [...(report.network?.indicators || []), ...(report.home?.indicators || [])]) {
        const card = makeCard(item.label || item.id, pill(item.status));
        const val = document.createElement('strong');
        val.textContent = item.value || '';
        const det = document.createElement('p');
        det.className = 'v6-card-meta';
        det.textContent = item.detail || '';
        card.append(val, det);
        grid.append(card);
      }
    } catch (error) {
      summary.textContent = error.message || 'Kunne ikke hente status.';
    }
  }

  // 3. Multi-Store Food & Shopping Hub (HandleMCP + Price Watches + Gifts + Receipts)
  function mountShoppingHub() {
    const host = qs('v6-shopping-hub');
    if (!host || host.dataset.mounted) return;
    host.dataset.mounted = '1';

    const head = document.createElement('div');
    head.className = 'section-heading';
    const h2 = document.createElement('h2');
    h2.textContent = 'Indkøb på tværs af butikker';
    const tag = document.createElement('span');
    tag.className = 'tiny-label';
    tag.textContent = 'Nemlig · BilkaToGo · REMA 1000 · Betaling sker altid manuelt';
    head.append(h2, tag);

    const tabs = document.createElement('div');
    tabs.className = 'v6-subtabs';
    const views = [
      { id: 'grocery', label: 'Dagligvarer (HandleMCP)' },
      { id: 'watches', label: 'Prisovervågning & Gaver' },
      { id: 'receipts', label: 'Kvitteringer & Garanti' },
    ];
    const panels = {};
    const buttons = {};
    for (const v of views) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `secondary v6-subtab${v.id === 'grocery' ? ' active' : ''}`;
      b.textContent = v.label;
      b.addEventListener('click', () => {
        for (const key of Object.keys(panels)) {
          panels[key].classList.toggle('hidden', key !== v.id);
          buttons[key].classList.toggle('active', key === v.id);
        }
        refreshShoppingHub();
      });
      buttons[v.id] = b;
      tabs.append(b);

      const p = document.createElement('div');
      p.id = `v6-shop-panel-${v.id}`;
      if (v.id !== 'grocery') p.classList.add('hidden');
      panels[v.id] = p;
    }

    // Grocery panel: Compare form + results + proposals
    const cmpForm = document.createElement('form');
    cmpForm.className = 'v6-inline-form';
    const cmpInput = document.createElement('input');
    cmpInput.type = 'text';
    cmpInput.placeholder = 'Sammenlign varer (komma-separeret, fx sødmælk, kylling, rugbrød)';
    const cmpBtn = document.createElement('button');
    cmpBtn.type = 'submit';
    cmpBtn.className = 'primary';
    cmpBtn.textContent = 'Sammenlign 3 butikker';
    const cmpPlanBtn = document.createElement('button');
    cmpPlanBtn.type = 'button';
    cmpPlanBtn.className = 'secondary';
    cmpPlanBtn.textContent = 'Sammenlign aktuel madplan';
    cmpForm.append(cmpInput, cmpBtn, cmpPlanBtn);

    const cmpOut = document.createElement('div');
    cmpOut.id = 'v6-grocery-compare-out';
    const propOut = document.createElement('div');
    propOut.id = 'v6-grocery-proposals-out';

    const renderStoreComparison = res => {
      cmpOut.replaceChildren();
      for (const store of res.stores || []) {
        const row = document.createElement('div');
        row.className = `v6-store-row${store.store === res.cheapestStore ? ' cheapest' : ''}`;
        const name = document.createElement('strong');
        name.textContent = `${store.label}${store.store === res.cheapestStore ? ' (Billigst)' : ''}`;
        const price = document.createElement('span');
        price.textContent = `${store.totalDkk} kr. (inkl. ${store.deliveryDkk} kr. lev.)`;
        const link = document.createElement('a');
        link.href = store.cartUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Åbn butik';
        row.append(name, price, link);
        cmpOut.append(row);
      }
    };

    cmpPlanBtn.addEventListener('click', async () => {
      cmpOut.textContent = 'Sammenligner madplanens indkøbsliste hos Nemlig, BilkaToGo og REMA 1000 …';
      try {
        renderStoreComparison(await safeApi('/api/grocery/compare-meal-plan', { method: 'POST', body: '{}' }));
      } catch (error) {
        cmpOut.textContent = error.message || 'Kunne ikke sammenligne madplanen.';
      }
    });

    cmpForm.addEventListener('submit', async event => {
      event.preventDefault();
      const names = cmpInput.value.split(',').map(s => s.trim()).filter(Boolean);
      if (!names.length) return;
      cmpOut.textContent = 'Sammenligner priser hos Nemlig, BilkaToGo og REMA 1000 …';
      try {
        renderStoreComparison(await safeApi('/api/grocery/compare', {
          method: 'POST',
          body: JSON.stringify({ items: names.map(name => ({ name, quantity: 1 })) }),
        }));
      } catch (error) {
        cmpOut.textContent = error.message || 'HandleMCP er ikke konfigureret endnu.';
      }
    });
    panels.grocery.append(cmpForm, cmpOut, propOut);

    // Watches & Gifts panel
    const watchesOut = document.createElement('div');
    watchesOut.id = 'v6-watches-gifts-out';
    panels.watches.append(watchesOut);

    // Receipts panel
    const recSearch = document.createElement('form');
    recSearch.className = 'v6-inline-form';
    const recInput = document.createElement('input');
    recInput.type = 'search';
    recInput.placeholder = 'Søg i kvitteringer og garantier (fx Elgiganten, Sonos)';
    const recBtn = document.createElement('button');
    recBtn.type = 'submit';
    recBtn.className = 'secondary';
    recBtn.textContent = 'Søg';
    recSearch.append(recInput, recBtn);
    const recOut = document.createElement('div');
    recOut.id = 'v6-receipts-out';
    recSearch.addEventListener('submit', async event => {
      event.preventDefault();
      await loadReceiptsList(recInput.value.trim());
    });
    panels.receipts.append(recSearch, recOut);

    host.append(head, tabs, panels.grocery, panels.watches, panels.receipts);
  }

  async function loadReceiptsList(query = '') {
    const recOut = qs('v6-receipts-out');
    if (!recOut || !isSignedIn()) return;
    try {
      const data = await safeApi(`/api/receipts${query ? `?q=${encodeURIComponent(query)}` : ''}`);
      recOut.replaceChildren();
      const items = data.receipts || [];
      if (!items.length) {
        const p = document.createElement('p');
        p.className = 'v6-card-meta';
        p.textContent = 'Ingen gemte kvitteringer endnu. Send !kvittering med foto i Discord.';
        recOut.append(p);
        return;
      }
      const ul = document.createElement('ul');
      ul.className = 'v6-list';
      for (const r of items.slice(0, 20)) {
        const li = document.createElement('li');
        li.className = 'v6-list-item';
        const info = document.createElement('span');
        const amt = r.amountDkk ? ` · ${r.amountDkk} kr.` : '';
        info.textContent = `${r.itemTitle} (${r.merchant}${amt}) · Garanti til ${r.warrantyExpiresAt}`;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'secondary';
        del.textContent = 'Fjern';
        del.addEventListener('click', async () => {
          await safeApi(`/api/receipts/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
          loadReceiptsList(query);
        });
        li.append(info, del);
        ul.append(li);
      }
      recOut.append(ul);
    } catch (error) {
      recOut.textContent = error.message;
    }
  }

  async function refreshShoppingHub() {
    if (!isSignedIn()) return;
    // Grocery proposals
    const propOut = qs('v6-grocery-proposals-out');
    if (propOut) {
      try {
        const st = await safeApi('/api/grocery/status');
        propOut.replaceChildren();
        const pending = (st.proposals || []).filter(p => p.status === 'pending');
        if (pending.length) {
          const ul = document.createElement('ul');
          ul.className = 'v6-list';
          for (const p of pending) {
            const li = document.createElement('li');
            li.className = 'v6-list-item';
            const label = document.createElement('span');
            label.textContent = `${p.storeLabel}: ${p.additions.length} varer afventer godkendelse`;
            const approveBtn = document.createElement('button');
            approveBtn.type = 'button';
            approveBtn.className = 'primary';
            approveBtn.textContent = 'Fyld kurv (uden betaling)';
            approveBtn.addEventListener('click', async () => {
              await safeApi(`/api/grocery/proposals/${encodeURIComponent(p.id)}/approve`, {
                method: 'POST',
                body: JSON.stringify({ approvedByOwner: true, expectedRevision: p.revision }),
              });
              refreshShoppingHub();
            });
            li.append(label, approveBtn);
            ul.append(li);
          }
          propOut.append(ul);
        }
      } catch { /* ignore */ }
    }

    // Watches & Gifts
    const wgOut = qs('v6-watches-gifts-out');
    if (wgOut) {
      try {
        const [wData, gData] = await Promise.all([safeApi('/api/price-watches'), safeApi('/api/gifts/plan')]);
        wgOut.replaceChildren();
        const watches = wData.watches || [];
        const gifts = gData.upcomingOccasions || [];
        const p1 = document.createElement('p');
        p1.className = 'v6-card-meta';
        p1.textContent = `Aktive prisovervågninger: ${watches.length} · Kommende mærkedage (60d): ${gifts.length}`;
        wgOut.append(p1);
        if (watches.length) {
          const ul = document.createElement('ul');
          ul.className = 'v6-list';
          for (const w of watches.slice(0, 10)) {
            const li = document.createElement('li');
            li.className = 'v6-list-item';
            const txt = document.createElement('span');
            txt.textContent = `${w.title} (${w.store}) · Seneste: ${w.lastPriceDkk ?? '–'} kr. / Mål: ${w.targetPriceDkk ?? '–'} kr.`;
            const rm = document.createElement('button');
            rm.type = 'button';
            rm.className = 'secondary';
            rm.textContent = 'Fjern';
            rm.addEventListener('click', async () => {
              await safeApi(`/api/price-watches/${encodeURIComponent(w.id)}`, { method: 'DELETE' });
              refreshShoppingHub();
            });
            li.append(txt, rm);
            ul.append(li);
          }
          wgOut.append(ul);
        }
      } catch { /* ignore */ }
    }

    await loadReceiptsList();
  }

  // 4. OpenClaw Per-Skill Toggles in Settings -> Skills
  function mountOpenClawSkillsHub() {
    const host = qs('v6-openclaw-skills-hub');
    if (!host || host.dataset.mounted) return;
    host.dataset.mounted = '1';
    const head = document.createElement('div');
    head.className = 'section-heading';
    const h2 = document.createElement('h2');
    h2.textContent = 'OpenClaw delegation-skills';
    const tag = document.createElement('span');
    tag.className = 'tiny-label';
    tag.textContent = 'Read-only · Timebegrænset';
    head.append(h2, tag);
    const list = document.createElement('div');
    list.id = 'v6-openclaw-skills-list';
    list.className = 'v6-list';
    host.append(head, list);
  }

  async function refreshOpenClawSkillsHub() {
    const list = qs('v6-openclaw-skills-list');
    if (!list || !isSignedIn()) return;
    try {
      const data = await safeApi('/api/openclaw/skills');
      list.replaceChildren();
      for (const skill of data.skills || []) {
        const row = document.createElement('div');
        row.className = 'v6-skill-row';
        const info = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = `${skill.skillId} (${skill.callsLastHour}/${skill.maxCallsPerHour} t)`;
        const desc = document.createElement('p');
        desc.className = 'v6-card-meta';
        desc.textContent = skill.description;
        info.append(title, desc);
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = skill.enabled ? 'primary' : 'secondary';
        toggle.textContent = skill.enabled ? 'Aktiv' : 'Deaktiveret';
        toggle.addEventListener('click', async () => {
          await safeApi(`/api/openclaw/skills/${encodeURIComponent(skill.skillId)}`, {
            method: 'POST',
            body: JSON.stringify({ enabled: !skill.enabled }),
          });
          refreshOpenClawSkillsHub();
        });
        row.append(info, toggle);
        list.append(row);
      }
    } catch { /* ignore */ }
  }

  function refreshAll() {
    if (!isSignedIn()) return;
    mountTodayHub();
    mountHomeHealthHub();
    mountShoppingHub();
    mountOpenClawSkillsHub();
    refreshTodayHub();
    refreshHomeHealthHub();
    refreshShoppingHub();
    refreshOpenClawSkillsHub();
  }

  document.addEventListener('DOMContentLoaded', () => {
    mountTodayHub();
    mountHomeHealthHub();
    mountShoppingHub();
    mountOpenClawSkillsHub();

    const ws = qs('workspace');
    if (ws) {
      new MutationObserver(() => {
        if (isSignedIn()) refreshAll();
      }).observe(ws, { attributes: true, attributeFilter: ['class'] });
    }
    document.addEventListener('click', event => {
      const tab = event.target?.closest?.('[data-tab], [data-plan-tab], [data-settings-tab]');
      if (tab && isSignedIn()) {
        setTimeout(() => {
          if (tab.dataset.tab === 'home') refreshTodayHub();
          if (tab.dataset.tab === 'smart-home') refreshHomeHealthHub();
          if (tab.dataset.planTab === 'meals') refreshShoppingHub();
          if (tab.dataset.settingsTab === 'skills') refreshOpenClawSkillsHub();
        }, 50);
      }
    });
    if (isSignedIn()) refreshAll();
  });
})();

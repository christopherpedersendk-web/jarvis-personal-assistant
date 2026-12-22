// View 2: Food & Shopping (Mad & Indkøb)
// Exports window.JarvisWatches (pure freshness/DST/URL safety helpers) and window.JarvisFoodView.
(() => {
  const active = new Set(['scheduled', 'queued', 'running']);
  const paused = new Set(['paused', 'interrupted']);
  const currencies = new Set(['DKK', 'EUR', 'NOK', 'SEK', 'USD', 'GBP']);
  const instant = value => typeof value === 'string' && value.trim() && Number.isFinite(Date.parse(value))
    ? Date.parse(value)
    : null;

  function sourceUrl(value) {
    if (typeof value !== 'string' || /[\u0000-\u001F\u007F]/.test(value) || !/^https:\/\/[^\s/?#]+(?:[/?#][^\s]*)?$/i.test(value)) return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
    } catch {
      return null;
    }
  }

  function knownObservation(run) {
    const item = run?.observation;
    return Boolean(item && !run.errorKind && run.status !== 'failed' && sourceUrl(item.source)
      && typeof item.subject === 'string' && item.subject.trim()
      && ((typeof item.value === 'number' && Number.isFinite(item.value))
        || (typeof item.value === 'string' && item.value.trim())));
  }

  function formatTime(value, timeZone = 'Europe/Copenhagen') {
    if (instant(value) === null) return 'Tidspunkt ukendt';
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

  const localParts = (formatter, date) => Object.fromEntries(
    formatter.formatToParts(date).map(part => [part.type, part.value]),
  );

  function nextDailyCheck(after, clock, timeZone) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock || '')) return null;
    try {
      const formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      });
      const p = localParts(formatter, new Date(after));
      const [hour, minute] = clock.split(':').map(Number);
      for (let day = 1; day <= 3; day++) {
        const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) + day, hour, minute);
        const wanted = new Date(wall);
        const candidates = new Set();
        for (let hours = -24; hours <= 24; hours += 6) {
          const probe = wall + hours * 3600000;
          const part = localParts(formatter, new Date(probe));
          const offset = Date.UTC(Number(part.year), Number(part.month) - 1, Number(part.day), Number(part.hour), Number(part.minute)) - probe;
          const candidate = wall - offset;
          const actual = localParts(formatter, new Date(candidate));
          if (Number(actual.year) === wanted.getUTCFullYear()
            && Number(actual.month) === wanted.getUTCMonth() + 1
            && Number(actual.day) === wanted.getUTCDate()
            && Number(actual.hour) === hour
            && Number(actual.minute) === minute
            && candidate > after) {
            candidates.add(candidate);
          }
        }
        if (candidates.size) return Math.min(...candidates);
      }
    } catch { /* An unknown schedule cannot establish freshness. */ }
    return null;
  }

  const parameterKey = value => JSON.stringify(Object.entries(value || {}).sort(([a], [b]) => a.localeCompare(b)));

  function presentation(task, now = Date.now()) {
    const runs = Array.isArray(task.runs) ? task.runs : [];
    const latest = runs[0] || null;
    const known = runs.find(knownObservation) || null;
    const observation = known?.observation || null;
    const group = active.has(task.status) ? 'active' : paused.has(task.status) ? 'paused' : 'other';
    const operationLabel = ({
      scheduled: 'Aktiv', queued: 'Aktiv · venter i kø', running: 'Aktiv · kontrollerer',
      paused: 'Pauset', interrupted: 'Afbrudt · kræver gennemgang',
      completed: 'Afsluttet', failed: 'Stoppet efter fejl', archived: 'Arkiveret',
    })[task.status] || 'Tilstand ukendt';

    let check = 'untried';
    let checkLabel = 'Endnu ikke kontrolleret';
    if (latest?.errorKind || latest?.status === 'failed' || (!latest && task.lastRunStatus === 'failed')) {
      check = latest?.errorKind === 'unknown' ? 'unknown' : 'failed';
      checkLabel = check === 'unknown' ? 'Kontrollens udfald er uafklaret' : 'Kontrol mislykkedes';
    } else if (latest) {
      check = knownObservation(latest) ? 'success' : 'unknown';
      checkLabel = check === 'success'
        ? (latest.observation.status === 'unknown' ? 'Kontrol gennemført · ændring endnu ikke afgjort' : 'Kontrol gennemført')
        : 'Ingen brugbar observation fra seneste kontrol';
    } else if (task.lastRunStatus) {
      check = 'unknown';
      checkLabel = 'Kontrolhistorik ikke tilgængelig';
    }

    const observedAt = instant(observation?.observedAt) === null ? null : observation.observedAt;
    const lastSuccessAt = instant(known?.at) === null ? null : known.at;
    const attempted = (task.status === 'running' && task.activeRun?.startedAt) || latest?.startedAt || latest?.at;
    const lastAttemptAt = instant(attempted) === null ? null : attempted;
    const timeZone = task.timeZone || 'Europe/Copenhagen';
    const changedCriteria = Boolean(known?.binding && (
      (typeof known.binding.prompt === 'string' && known.binding.prompt !== task.prompt)
      || (known.binding.parameters && parameterKey(known.binding.parameters) !== parameterKey(task.parameters))
    ));
    const measured = instant(observedAt);
    const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.parse(now);
    let expires = null;
    let freshness = 'unknown';
    let freshnessLabel = 'Aktualitet ukendt';
    if (measured !== null && measured <= nowMs && !changedCriteria) {
      if (task.dailyTime) expires = nextDailyCheck(measured, task.dailyTime, timeZone);
      else if (Number.isFinite(Number(task.intervalMinutes)) && Number(task.intervalMinutes) > 0) {
        expires = measured + Number(task.intervalMinutes) * 60000;
      }
      if (expires !== null) {
        freshness = nowMs >= expires ? 'stale' : (known === latest && check === 'success' ? 'fresh' : 'unknown');
        freshnessLabel = freshness === 'stale'
          ? 'Forældet i forhold til kontrolplanen'
          : freshness === 'fresh'
            ? 'Inden for kontrolplanens interval'
            : 'Aktualitet ukendt efter seneste kontrol';
      }
    }
    if (changedCriteria) freshnessLabel = 'Aktualitet ukendt · kriterierne er ændret siden målingen';
    const unit = typeof observation?.unit === 'string' ? observation.unit : '';
    const price = currencies.has(unit.toUpperCase());
    let value = observation ? String(observation.value) : null;
    if (observation && typeof observation.value === 'number') {
      value = price
        ? new Intl.NumberFormat('da-DK', { style: 'currency', currency: unit.toUpperCase() }).format(observation.value)
        : new Intl.NumberFormat('da-DK').format(observation.value) + (unit ? ` ${unit}` : '');
    } else if (observation && unit) {
      value += ` ${unit}`;
    }
    const nextRunAt = group === 'active' && task.status !== 'running' && instant(task.nextRunAt) !== null ? task.nextRunAt : null;
    return {
      group, operation: task.status, operationLabel, check, checkLabel, freshness, freshnessLabel,
      criteria: String(task.prompt || ''), changedCriteria, observation, value,
      valueLabel: price ? 'Senest kendte pris' : 'Senest kendte måling',
      source: sourceUrl(observation?.source), observedAt, lastAttemptAt, lastSuccessAt, nextRunAt,
      nextRunLabel: instant(nextRunAt) !== null && instant(nextRunAt) > nowMs ? 'Næste kontrol' : 'Planlagt kontrol',
      timeZone,
      schedule: task.dailyTime ? `Dagligt kl. ${task.dailyTime}` : task.intervalMinutes ? `Hver ${task.intervalMinutes} minutter` : 'En enkelt kontrol',
    };
  }

  globalThis.JarvisWatches = Object.freeze({ presentation, formatTime, sourceUrl });

  const INVENTORY_UNITS = Object.freeze(['g', 'kg', 'ml', 'l', 'dl', 'cl', 'stk', 'fed', 'tsk', 'spsk', 'pakke']);
  const INVENTORY_UNIT_SET = new Set(INVENTORY_UNITS);
  const INVENTORY_ALIASES = new Map([
    ['rice', 'ris'], ['ris', 'ris'],
    ['tomato', 'tomat'], ['tomatoes', 'tomat'], ['tomat', 'tomat'], ['tomater', 'tomat'],
    ['egg', 'æg'], ['eggs', 'æg'], ['æg', 'æg'],
    ['potato', 'kartoffel'], ['potatoes', 'kartoffel'], ['kartofler', 'kartoffel'], ['kartoffel', 'kartoffel'],
    ['onion', 'løg'], ['onions', 'løg'], ['løg', 'løg'],
  ]);
  const INVENTORY_CONVERSIONS = { kg: ['g', 1000], l: ['ml', 1000], dl: ['ml', 100], cl: ['ml', 10] };

  function roundQty(value) {
    return Math.round((value + Number.EPSILON) * 1000) / 1000;
  }

  function formatQty(quantity, unit = '') {
    const num = Number(quantity);
    const formatted = Number.isFinite(num)
      ? new Intl.NumberFormat('da-DK', { maximumFractionDigits: 3 }).format(num)
      : '0';
    return unit ? `${formatted} ${unit}` : formatted;
  }

  function localTodayIso(now = new Date()) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen' }).format(now);
    } catch {
      return now.toISOString().slice(0, 10);
    }
  }

  function validIsoDate(value) {
    if (value == null || value === '') return null;
    const str = String(value).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
    const [y, m, d] = str.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() + 1 !== m || date.getUTCDate() !== d) return false;
    return str;
  }

  function isExpiredDate(expiresAt, todayIso = localTodayIso()) {
    return Boolean(typeof expiresAt === 'string' && expiresAt && expiresAt < todayIso);
  }

  function canonicalInventoryAmount(item) {
    const rawUnit = String(item?.unit || '').trim().toLowerCase();
    const [unit, factor] = INVENTORY_CONVERSIONS[rawUnit] || [rawUnit, 1];
    const name = String(item?.name || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('da-DK');
    const qty = Number(item?.quantity);
    return {
      name,
      unit,
      quantity: Number.isFinite(qty) ? roundQty(qty * factor) : NaN,
    };
  }

  function inventoryKey(item) {
    const normalized = canonicalInventoryAmount(item);
    const words = normalized.name.match(/[\p{L}\p{N}]+/gu) || [];
    const identity = words.length === 1 ? (INVENTORY_ALIASES.get(words[0]) || words[0]) : words.join(' ');
    return `${identity}|${normalized.unit}`;
  }

  function validateDraftItem(item, index) {
    const name = String(item?.name || '').trim().replace(/\s+/g, ' ');
    const unit = String(item?.unit || '').trim().toLowerCase();
    const rawQty = item?.quantity === '' || item?.quantity == null ? NaN : Number(item.quantity);
    const expiryCheck = validIsoDate(item?.expiresAt);
    const label = name || `Række ${index + 1}`;
    if (!name || name.length > 100) return { error: `${label}: Angiv et varenavn (1–100 tegn).` };
    if (!Number.isFinite(rawQty) || rawQty < 0 || rawQty > 1_000_000) {
      return { error: `${label}: Antal skal være et tal mellem 0 og 1.000.000.` };
    }
    if (!INVENTORY_UNIT_SET.has(unit)) {
      return { error: `${label}: Brug en understøttet enhed (${INVENTORY_UNITS.join(', ')}).` };
    }
    if (expiryCheck === false) {
      return { error: `${label}: Udløbsdato skal være en gyldig dato (ÅÅÅÅ-MM-DD).` };
    }
    const canonical = canonicalInventoryAmount({ name, quantity: rawQty, unit });
    return {
      error: null,
      item: {
        name: canonical.name,
        quantity: canonical.quantity,
        unit: canonical.unit,
        expiresAt: expiryCheck,
        displayName: name,
        rawQuantity: roundQty(rawQty),
        rawUnit: unit,
        key: inventoryKey({ name, quantity: rawQty, unit }),
      },
    };
  }

  function computeDiff(serverInventory, draftItems, { configureEmpty = false } = {}) {
    const configured = Boolean(serverInventory?.configured);
    const serverItems = Array.isArray(serverInventory?.items) ? serverInventory.items : [];
    const draft = Array.isArray(draftItems) ? draftItems : [];
    const validationErrors = [];

    if (draft.length > 100) {
      validationErrors.push('Lageret må have højst 100 varer.');
    }

    const serverByKey = new Map();
    for (const item of serverItems) {
      const canonical = canonicalInventoryAmount(item);
      serverByKey.set(inventoryKey(item), {
        ...item,
        canonicalName: canonical.name,
        canonicalQuantity: canonical.quantity,
        canonicalUnit: canonical.unit,
        expiresAt: item.expiresAt ?? null,
      });
    }

    const seenKeys = new Map();
    const parsedDraft = [];
    for (let i = 0; i < draft.length; i += 1) {
      const res = validateDraftItem(draft[i], i);
      if (res.error) {
        validationErrors.push(res.error);
        continue;
      }
      if (seenKeys.has(res.item.key)) {
        validationErrors.push(`Dublet i kladden: "${res.item.displayName}" (${res.item.unit}) findes allerede på listen.`);
        continue;
      }
      seenKeys.set(res.item.key, res.item);
      parsedDraft.push({ parsed: res.item, raw: draft[i] });
    }

    const added = [];
    const updated = [];
    const removed = [];
    const payloadItems = [];

    for (const { parsed, raw } of parsedDraft) {
      const prev = serverByKey.get(parsed.key);
      if (!prev) {
        added.push({
          name: parsed.name,
          quantity: parsed.quantity,
          unit: parsed.unit,
          expiresAt: parsed.expiresAt,
        });
        payloadItems.push({
          name: parsed.name,
          quantity: parsed.quantity,
          unit: parsed.unit,
          expiresAt: parsed.expiresAt,
        });
      } else {
        const same = prev.canonicalName === parsed.name
          && prev.canonicalQuantity === parsed.quantity
          && prev.canonicalUnit === parsed.unit
          && (prev.expiresAt ?? null) === (parsed.expiresAt ?? null);
        if (!same) {
          updated.push({
            name: parsed.name,
            before: { quantity: prev.canonicalQuantity, unit: prev.canonicalUnit, expiresAt: prev.expiresAt ?? null },
            after: { quantity: parsed.quantity, unit: parsed.unit, expiresAt: parsed.expiresAt ?? null },
          });
        }
        payloadItems.push({
          name: parsed.name,
          quantity: parsed.quantity,
          unit: parsed.unit,
          expiresAt: parsed.expiresAt,
          ...(same && (raw.lastConfirmedAt || prev.lastConfirmedAt) ? { lastConfirmedAt: raw.lastConfirmedAt || prev.lastConfirmedAt } : {}),
        });
      }
    }

    for (const [key, prev] of serverByKey.entries()) {
      if (!seenKeys.has(key)) {
        removed.push({
          name: prev.name,
          quantity: prev.quantity,
          unit: prev.unit,
          expiresAt: prev.expiresAt ?? null,
        });
      }
    }

    const configuresEmpty = !configured && draft.length === 0 && Boolean(configureEmpty);
    const hasChanges = added.length > 0 || updated.length > 0 || removed.length > 0 || configuresEmpty;

    return {
      configured,
      added,
      updated,
      removed,
      configuresEmpty,
      hasChanges,
      validationErrors,
      payloadItems,
    };
  }

  function reconcileAfterSave(savedInventory, currentDraft, { savedDraftVersion, currentDraftVersion }) {
    const editedDuringSave = currentDraftVersion !== savedDraftVersion;
    if (!editedDuringSave) {
      return {
        preservedDraft: false,
        nextDraft: null,
      };
    }
    const serverItems = Array.isArray(savedInventory?.items) ? savedInventory.items : [];
    const serverByKey = new Map(serverItems.map(item => [inventoryKey(item), item]));
    const nextDraft = (Array.isArray(currentDraft) ? currentDraft : []).map(row => {
      const check = validateDraftItem(row, 0);
      const matched = check.error ? null : serverByKey.get(check.item.key) || null;
      if (!matched) return row;
      return {
        ...row,
        lastConfirmedAt: matched.lastConfirmedAt || row.lastConfirmedAt || null,
        reservedQuantity: Number(matched.reservedQuantity) || 0,
        availableQuantity: Number(matched.availableQuantity) || 0,
        expired: Boolean(matched.expired),
        serverUnit: String(matched.unit || row.serverUnit || row.unit || 'stk'),
      };
    });
    return {
      preservedDraft: true,
      nextDraft,
    };
  }

  globalThis.JarvisInventory = Object.freeze({
    UNITS: INVENTORY_UNITS,
    formatQty,
    localTodayIso,
    validIsoDate,
    isExpiredDate,
    canonicalInventoryAmount,
    inventoryKey,
    validateDraftItem,
    computeDiff,
    reconcileAfterSave,
  });

  if (typeof document === 'undefined') return;

  function mount({ navigate, onAskChat }) {
    const { api, toast, el, pill, safeUrl, getToken } = globalThis.JarvisApi;
    const byId = id => document.getElementById(id);

    let activeTab = 'meals';
    let receiptFilter = 'all';
    let receiptQuery = '';

    function setTab(tab, { silent = false } = {}) {
      activeTab = ['meals', 'watches', 'receipts'].includes(tab) ? tab : 'meals';
      for (const btn of document.querySelectorAll('[data-food-tab]')) {
        const selected = btn.dataset.foodTab === activeTab;
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-selected', String(selected));
      }
      for (const name of ['meals', 'watches', 'receipts']) {
        byId(`food-tab-${name}`)?.classList.toggle('hidden', name !== activeTab);
      }
      if (!silent) navigate('food', { tab: activeTab });
      refreshActiveTab();
    }

    for (const btn of document.querySelectorAll('[data-food-tab]')) {
      btn.addEventListener('click', () => setTab(btn.dataset.foodTab));
    }

    byId('food-ask-mealplan')?.addEventListener('click', () => {
      onAskChat('Lav en opdateret madplan for denne uge til familien.');
    });

    function renderStoreComparison(res) {
      const out = byId('grocery-compare-results');
      if (!out) return;
      out.replaceChildren();
      const stores = res?.stores || [];
      if (res?.summary) out.append(el('p', {text: res.summary}));
      for (const [id, error] of Object.entries(res?.errors || {})) out.append(el('p', {text: id + ": " + error}));
      if (!stores.length) {
        out.append(el('p', { className: 'muted small-text', text: 'Ingen butikspriser fundet.' }));
        return;
      }
      for (const store of stores) {
        const isCheapest = store.store === res.cheapestStore;
        const href = safeUrl(store.cartUrl);
        out.append(el('article', { className: `store-card${isCheapest ? ' cheapest' : ''}` },
          el('div', { className: 'card-head' },
            el('strong', { text: store.label || store.store }),
            isCheapest ? pill('green', 'Billigst') : null,
          ),
          el('span', { className: 'metric-strong', text: `${store.totalDkk} kr.` }),
          el('span', { className: 'muted small-text', text: store.unknownFee || (store.deliveryDkk == null ? 'Leveringspris ikke oplyst' : `Inkl. ${store.deliveryDkk} kr. levering`) }),
          href
            ? el('a', { href, target: '_blank', rel: 'noopener noreferrer', className: 'small-text', text: 'Åbn butik ↗' })
            : null,
        ));
      }
    }

    byId('grocery-compare-plan')?.addEventListener('click', async () => {
      const out = byId('grocery-compare-results');
      if (out) out.replaceChildren(el('p', { className: 'muted small-text', text: 'Sammenligner aktuel madplan hos Nemlig.com, BilkaToGo og REMA 1000 …' }));
      try {
        renderStoreComparison(await api('/api/grocery/compare-meal-plan', { method: 'POST', body: '{}' }));
      } catch (error) {
        if (out) out.replaceChildren(el('p', { className: 'text-error small-text', text: error.message }));
      }
    });

    byId('grocery-compare-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const input = byId('grocery-compare-input');
      const names = (input?.value || '').split(',').map(s => s.trim()).filter(Boolean);
      if (!names.length) return;
      const out = byId('grocery-compare-results');
      if (out) out.replaceChildren(el('p', { className: 'muted small-text', text: 'Sammenligner priser hos Nemlig.com, BilkaToGo og REMA 1000 …' }));
      try {
        renderStoreComparison(await api('/api/grocery/compare', {
          method: 'POST',
          body: JSON.stringify({ items: names.map(name => ({ name, quantity: 1 })) }),
        }));
      } catch (error) {
        if (out) out.replaceChildren(el('p', { className: 'text-error small-text', text: error.message }));
      }
    });

    // --- Household Inventory / Lager (GET & PUT /api/meals/inventory) ---
    let serverInventory = null;
    let draftInventoryItems = [];
    let nextInventoryRowId = 1;
    let inventoryDraftVersion = 0;
    let inventoryLoadSeq = 0;
    let configureEmptyRequested = false;
    let inventoryReviewOpen = false;
    let inventoryConflict = null;
    let inventorySaveError = null;
    let inventoryMidSaveNotice = null;
    let inventorySaving = false;

    function bumpDraftVersion() {
      inventoryDraftVersion += 1;
      inventoryMidSaveNotice = null;
      inventorySaveError = null;
    }

    function cloneServerToDraft(inv) {
      const items = Array.isArray(inv?.items) ? inv.items : [];
      return items.map(item => ({
        _id: `inv-${nextInventoryRowId++}`,
        name: String(item.name || ''),
        quantity: item.quantity ?? 0,
        unit: String(item.unit || 'stk'),
        expiresAt: item.expiresAt || '',
        lastConfirmedAt: item.lastConfirmedAt || null,
        reservedQuantity: Number(item.reservedQuantity) || 0,
        availableQuantity: Number(item.availableQuantity) || 0,
        expired: Boolean(item.expired),
        serverUnit: String(item.unit || 'stk'),
      }));
    }

    function currentInventoryDiff() {
      return computeDiff(serverInventory || { configured: false, revision: 1, items: [] }, draftInventoryItems, {
        configureEmpty: configureEmptyRequested,
      });
    }

    function isRevisionConflictError(error) {
      return Boolean(error && error.status === 409 && /ændret|genindlæs|revision/i.test(String(error.message || '')));
    }

    function renderInventoryAlerts(diff) {
      const conflictBox = byId('inventory-conflict-banner');
      if (conflictBox) {
        conflictBox.replaceChildren();
        if (inventoryConflict) {
          conflictBox.classList.remove('hidden');
          const revInfo = inventoryConflict.serverRevision != null
            ? ` (seneste revision på serveren: rev. ${inventoryConflict.serverRevision}, din kladde bygger på rev. ${serverInventory?.revision ?? '?'})`
            : '';
          conflictBox.append(
            el('strong', { text: 'Lageret blev ændret i en anden fane eller session' }),
            el('span', {
              className: 'small-text',
              text: `${inventoryConflict.message || 'Den nyere liste på serveren er ikke overskrevet.'}${revInfo}. Din kladde er bevaret, så du kan tjekke dine rettelser, før du genindlæser.`,
            }),
            el('div', { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: 'primary compact-btn',
                text: 'Genindlæs aktuelt lager',
                onClick: () => loadInventory({ forceResetDraft: true }),
              }),
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Behold kladde',
                onClick: () => {
                  inventoryConflict = null;
                  renderInventoryFooterAndReview();
                },
              }),
            ),
          );
        } else {
          conflictBox.classList.add('hidden');
        }
      }

      const errorBox = byId('inventory-error-banner');
      if (errorBox) {
        errorBox.replaceChildren();
        const messages = [];
        if (inventorySaveError) messages.push(inventorySaveError);
        for (const msg of diff.validationErrors) messages.push(msg);
        if (messages.length) {
          errorBox.classList.remove('hidden');
          errorBox.append(
            el('strong', { text: inventorySaveError ? 'Kunne ikke gemme lager (kladden er bevaret)' : 'Ret fejl i kladden før gem' }),
            ...messages.map(msg => el('span', { className: 'small-text', text: msg })),
          );
        } else {
          errorBox.classList.add('hidden');
        }
      }
    }

    let inventoryCardUpdaters = [];

    function renderInventoryHeader() {
      const statusPill = byId('inventory-status-pill');
      const metaEl = byId('inventory-meta');
      const bannerEl = byId('inventory-state-banner');
      const inv = serverInventory;
      const todayIso = localTodayIso();
      if (!inv) {
        if (statusPill) {
          statusPill.className = 'pill pill-neutral';
          statusPill.textContent = 'Henter…';
        }
        if (metaEl) metaEl.textContent = 'Henter lagerstatus …';
        if (bannerEl) bannerEl.textContent = 'Henter registreret lager …';
        return;
      }

      const serverItems = Array.isArray(inv.items) ? inv.items : [];
      const expiredCount = serverItems.filter(i => i.expired || isExpiredDate(i.expiresAt, todayIso)).length;
      const reservedCount = serverItems.filter(i => (Number(i.reservedQuantity) || 0) > 0).length;

      if (statusPill) {
        if (!inv.configured) {
          statusPill.className = 'pill pill-neutral';
          statusPill.textContent = 'Ikke opsat';
        } else if (serverItems.length === 0) {
          statusPill.className = 'pill pill-green';
          statusPill.textContent = `Tomt lager · rev. ${inv.revision}`;
        } else {
          statusPill.className = expiredCount > 0 ? 'pill pill-yellow' : 'pill pill-green';
          statusPill.textContent = `${serverItems.length} ${serverItems.length === 1 ? 'vare' : 'varer'} · rev. ${inv.revision}`;
        }
      }

      if (metaEl) {
        if (!inv.configured) {
          metaEl.textContent = `Revision ${inv.revision} · Ikke opsat endnu`;
        } else {
          const parts = [`Revision ${inv.revision}`];
          if (inv.updatedAt) parts.push(`Opdateret ${formatTime(inv.updatedAt)}`);
          if (reservedCount > 0) parts.push(`${reservedCount} reserveret til madplan`);
          if (expiredCount > 0) parts.push(`${expiredCount} udløbet`);
          metaEl.textContent = parts.join(' · ');
        }
      }

      if (bannerEl) {
        if (!inv.configured) {
          bannerEl.textContent = 'Lageret er endnu ikke opsat. ASTINUS trækker ikke beholdning fra indkøbslisten, før du tilføjer varer eller gemmer et tomt lager.';
        } else if (serverItems.length === 0) {
          bannerEl.textContent = 'Lageret er opsat, men indeholder 0 varer (tomt lager). Tilføj varer nedenfor, når du har råvarer på lager.';
        } else {
          const summaryParts = [`${serverItems.length} registrerede ${serverItems.length === 1 ? 'vare' : 'varer'}`];
          if (reservedCount > 0) summaryParts.push(`${reservedCount} med reservation fra aktiv madplan`);
          if (expiredCount > 0) summaryParts.push(`${expiredCount} udløbet (tæller som 0 tilgængelig)`);
          bannerEl.textContent = `Lageret er aktivt: ${summaryParts.join(' · ')}.`;
        }
      }
    }

    function renderInventoryFooterAndReview() {
      const diff = currentInventoryDiff();
      renderInventoryAlerts(diff);

      const summaryEl = byId('inventory-draft-summary');
      const reloadBtn = byId('inventory-reload-btn');
      const configEmptyBtn = byId('inventory-configure-empty-btn');
      const discardBtn = byId('inventory-discard-btn');
      const reviewBtn = byId('inventory-review-btn');
      const reviewPanel = byId('inventory-review-panel');
      const reviewRev = byId('inventory-review-rev');
      const reviewList = byId('inventory-review-list');
      const confirmBtn = byId('inventory-confirm-save-btn');

      if (summaryEl) {
        if (!serverInventory) {
          summaryEl.textContent = 'Henter lager …';
        } else if (!diff.hasChanges) {
          summaryEl.textContent = inventoryMidSaveNotice || 'Ingen ugemte ændringer.';
        } else if (diff.configuresEmpty) {
          summaryEl.textContent = 'Kladde: opsætter lageret som tomt (0 varer).';
        } else {
          const parts = [];
          if (diff.added.length) parts.push(`${diff.added.length} tilføjet`);
          if (diff.updated.length) parts.push(`${diff.updated.length} ændret`);
          if (diff.removed.length) parts.push(`${diff.removed.length} fjernet`);
          const baseSummary = `Ugemte ændringer: ${parts.join(' · ')}.`;
          summaryEl.textContent = inventoryMidSaveNotice ? `${inventoryMidSaveNotice} ${baseSummary}` : baseSummary;
        }
      }

      if (reloadBtn) {
        reloadBtn.disabled = inventorySaving;
      }
      if (configEmptyBtn) {
        const showEmptyBtn = Boolean(serverInventory && !serverInventory.configured && draftInventoryItems.length === 0 && !configureEmptyRequested);
        configEmptyBtn.classList.toggle('hidden', !showEmptyBtn);
        configEmptyBtn.disabled = inventorySaving;
      }
      if (discardBtn) {
        discardBtn.classList.toggle('hidden', !diff.hasChanges);
        discardBtn.disabled = inventorySaving;
      }
      if (reviewBtn) {
        reviewBtn.disabled = !serverInventory || !diff.hasChanges || diff.validationErrors.length > 0 || inventorySaving;
        reviewBtn.textContent = inventoryReviewOpen && diff.hasChanges ? 'Skjul gennemgang' : 'Gennemse ændringer';
      }

      if (reviewPanel && reviewList) {
        if (inventoryReviewOpen && diff.hasChanges && !diff.validationErrors.length && serverInventory) {
          reviewPanel.classList.remove('hidden');
          const baseRev = serverInventory.revision ?? 1;
          if (reviewRev) reviewRev.textContent = `rev. ${baseRev} → rev. ${baseRev + 1}`;
          reviewList.replaceChildren();
          if (diff.configuresEmpty) {
            reviewList.append(el('div', { className: 'inventory-diff-row' },
              pill('green', 'Opsætning'),
              el('span', { text: 'Markerer husstandens lager som opsat og tomt (0 varer).' }),
            ));
          }
          for (const item of diff.added) {
            const expText = item.expiresAt ? ` · udløber ${item.expiresAt}` : '';
            reviewList.append(el('div', { className: 'inventory-diff-row' },
              pill('green', 'Tilføjes'),
              el('span', { text: `${item.name}: ${formatQty(item.quantity, item.unit)}${expText}` }),
            ));
          }
          for (const change of diff.updated) {
            const beforeText = `${formatQty(change.before.quantity, change.before.unit)}${change.before.expiresAt ? ` (udløb ${change.before.expiresAt})` : ''}`;
            const afterText = `${formatQty(change.after.quantity, change.after.unit)}${change.after.expiresAt ? ` (udløb ${change.after.expiresAt})` : ''}`;
            reviewList.append(el('div', { className: 'inventory-diff-row' },
              pill('yellow', 'Ændres'),
              el('span', { text: `${change.name}: ${beforeText} → ${afterText}` }),
            ));
          }
          for (const item of diff.removed) {
            reviewList.append(el('div', { className: 'inventory-diff-row' },
              pill('red', 'Fjernes'),
              el('span', { text: `${item.name}: ${formatQty(item.quantity, item.unit)}` }),
            ));
          }
          if (confirmBtn) {
            confirmBtn.disabled = inventorySaving;
            confirmBtn.textContent = inventorySaving ? 'Gemmer lager …' : 'Bekræft og gem lager';
          }
        } else {
          reviewPanel.classList.add('hidden');
          if (!diff.hasChanges) inventoryReviewOpen = false;
        }
      }
    }

    function renderInventory() {
      const listEl = byId('inventory-items-list');
      if (!listEl) return;

      renderInventoryHeader();
      inventoryCardUpdaters = [];
      const inv = serverInventory;
      if (!inv) {
        listEl.replaceChildren();
        renderInventoryFooterAndReview();
        return;
      }

      const serverItems = Array.isArray(inv.items) ? inv.items : [];
      listEl.replaceChildren();
      if (!draftInventoryItems.length) {
        const emptyMsg = !inv.configured
          ? (configureEmptyRequested
            ? 'Kladden markerer lageret som opsat og tomt (0 varer). Klik "Gennemse ændringer" for at gemme.'
            : 'Ingen varer i kladden endnu. Tilføj varer ovenfor, eller vælg "Gem som tomt lager".')
          : (serverItems.length > 0
            ? 'Alle varer er fjernet i kladden. Gennemse og gem for at opdatere til et tomt lager.'
            : 'Lageret er tomt (0 varer). Tilføj en vare ovenfor for at opdatere beholdningen.');
        listEl.append(el('p', { className: 'muted small-text', text: emptyMsg }));
        renderInventoryFooterAndReview();
        return;
      }

      for (const row of draftInventoryItems) {
        const badgesHost = el('div', { className: 'row-actions' });
        const metricsHost = el('div', { className: 'inventory-metrics' });
        const card = el('article', {
          className: 'inventory-item-card',
          dataset: { inventoryItem: row.name },
        });

        const updateCardSummary = () => {
          const todayIso = localTodayIso();
          const currentServerItems = Array.isArray(serverInventory?.items) ? serverInventory.items : [];
          const curCheck = validateDraftItem(row, 0);
          const curServer = curCheck.error
            ? null
            : currentServerItems.find(item => inventoryKey(item) === curCheck.item.key) || null;
          const curNew = !curServer;
          const curEdited = Boolean(curServer && (
            canonicalInventoryAmount(curServer).quantity !== curCheck.item.quantity
            || canonicalInventoryAmount(curServer).unit !== curCheck.item.unit
            || (curServer.expiresAt ?? null) !== (curCheck.item.expiresAt ?? null)
          ));
          const curExpired = curCheck.error
            ? Boolean(row.expired)
            : isExpiredDate(curCheck.item.expiresAt, todayIso);
          const curReserved = curServer ? (Number(curServer.reservedQuantity) || 0) : 0;
          const curUnit = curServer ? curServer.unit : (curCheck.error ? row.unit : curCheck.item.unit);
          const curQty = curCheck.error ? Number(row.quantity) || 0 : curCheck.item.quantity;
          const curAvail = curServer && !curEdited
            ? (Number(curServer.availableQuantity) || 0)
            : (curExpired ? 0 : Math.max(0, roundQty(curQty - curReserved)));

          card.classList.toggle('is-expired', curExpired);
          card.classList.toggle('is-dirty', curNew || curEdited);

          badgesHost.replaceChildren(...[
            curExpired ? pill('red', 'Udløbet') : null,
            curReserved > 0 ? pill('yellow', 'Reserveret') : null,
            curNew ? pill('neutral', 'Ny i kladde') : (curEdited ? pill('neutral', 'Ændret') : null),
          ].filter(Boolean));

          const availLabel = curExpired
            ? `${formatQty(0, curUnit)} (udløbet)`
            : `${formatQty(curAvail, curUnit)}${curEdited ? ' (est.)' : ''}`;
          metricsHost.replaceChildren(
            el('span', {}, 'Beholdning: ', el('span', { className: 'inventory-metric-strong', text: formatQty(curQty, curUnit) })),
            el('span', {}, 'Reserveret: ', el('span', { className: 'inventory-metric-strong', text: formatQty(curReserved, curUnit) })),
            el('span', {}, 'Tilgængelig: ', el('span', { className: 'inventory-metric-strong', text: availLabel })),
            el('span', {}, 'Udløb: ', el('span', { className: 'inventory-metric-strong', text: row.expiresAt || 'Ingen' })),
          );
        };

        inventoryCardUpdaters.push(updateCardSummary);
        updateCardSummary();

        const qtyInput = el('input', {
          type: 'number',
          step: 'any',
          min: '0',
          max: '1000000',
          value: String(row.quantity ?? ''),
          'aria-label': `Antal for ${row.name}`,
          onInput: event => {
            row.quantity = event.target.value;
            bumpDraftVersion();
            updateCardSummary();
            renderInventoryFooterAndReview();
          },
        });
        const unitInput = el('input', {
          type: 'text',
          list: 'inventory-units-list',
          maxlength: '16',
          value: String(row.unit ?? ''),
          'aria-label': `Enhed for ${row.name}`,
          onInput: event => {
            row.unit = event.target.value;
            bumpDraftVersion();
            updateCardSummary();
            renderInventoryFooterAndReview();
          },
        });
        const expiryInput = el('input', {
          type: 'date',
          value: String(row.expiresAt || ''),
          'aria-label': `Udløbsdato for ${row.name}`,
          onChange: event => {
            row.expiresAt = event.target.value;
            bumpDraftVersion();
            updateCardSummary();
            renderInventoryFooterAndReview();
          },
        });
        const removeBtn = el('button', {
          type: 'button',
          className: 'danger compact-btn',
          text: 'Fjern',
          'aria-label': `Fjern ${row.name} fra kladde`,
          onClick: () => {
            draftInventoryItems = draftInventoryItems.filter(item => item._id !== row._id);
            bumpDraftVersion();
            renderInventory();
          },
        });

        card.append(
          el('div', { className: 'card-head' },
            el('strong', { text: row.name }),
            badgesHost,
          ),
          metricsHost,
          el('div', { className: 'inventory-item-edit' },
            el('label', { className: 'field' }, el('span', { text: 'Antal' }), qtyInput),
            el('label', { className: 'field' }, el('span', { text: 'Enhed' }), unitInput),
            el('label', { className: 'field' }, el('span', { text: 'Udløbsdato' }), expiryInput),
            removeBtn,
          ),
        );
        listEl.append(card);
      }

      renderInventoryFooterAndReview();
    }

    async function loadInventory({ forceResetDraft = false, silent = false } = {}) {
      if (!getToken()) return;
      const reqSeq = ++inventoryLoadSeq;
      const startDraftVersion = inventoryDraftVersion;
      try {
        const res = await api('/api/meals/inventory');
        if (reqSeq !== inventoryLoadSeq) return;
        if (!forceResetDraft && inventorySaving) return;
        const nextInv = res?.inventory || { configured: false, revision: 1, updatedAt: null, items: [] };
        const hasDraft = Boolean(serverInventory && currentInventoryDiff().hasChanges);
        const draftMutatedDuringLoad = inventoryDraftVersion !== startDraftVersion;
        const hasPreLoadDraft = !serverInventory && (draftInventoryItems.length > 0 || configureEmptyRequested);
        if (forceResetDraft || (!serverInventory && !hasPreLoadDraft) || (!hasDraft && !draftMutatedDuringLoad)) {
          serverInventory = nextInv;
          draftInventoryItems = cloneServerToDraft(nextInv);
          configureEmptyRequested = false;
          inventoryReviewOpen = false;
          inventoryConflict = null;
          inventorySaveError = null;
          inventoryMidSaveNotice = null;
          if (forceResetDraft) inventoryDraftVersion += 1;
          renderInventory();
        } else if (!serverInventory) {
          serverInventory = nextInv;
          renderInventoryHeader();
          for (const updater of inventoryCardUpdaters) updater();
          renderInventoryFooterAndReview();
        } else if (nextInv.revision !== serverInventory.revision) {
          inventoryConflict = {
            message: 'Lageret er ændret siden du begyndte at redigere. Den nyere liste på serveren er ikke overskrevet.',
            serverRevision: nextInv.revision,
            serverUpdatedAt: nextInv.updatedAt || null,
          };
          renderInventoryFooterAndReview();
        }
        if (forceResetDraft && !silent) toast('Aktuelt lager genindlæst.');
      } catch (error) {
        if (reqSeq !== inventoryLoadSeq) return;
        inventorySaveError = error.message || 'Kunne ikke hente lageret.';
        renderInventoryFooterAndReview();
      }
    }

    byId('inventory-reload-btn')?.addEventListener('click', async () => {
      if (!getToken() || inventorySaving) return;
      const hasDraft = Boolean(serverInventory && currentInventoryDiff().hasChanges);
      if (hasDraft) {
        try {
          const res = await api('/api/meals/inventory');
          const latest = res?.inventory;
          if (latest && latest.revision !== serverInventory.revision) {
            inventoryConflict = {
              message: 'Der findes en nyere version af lageret på serveren.',
              serverRevision: latest.revision,
              serverUpdatedAt: latest.updatedAt || null,
            };
            renderInventoryFooterAndReview();
            toast('Nyere lager fundet på serveren. Din kladde er bevaret.');
            return;
          }
        } catch (error) {
          inventorySaveError = error.message || 'Kunne ikke tjekke lagerstatus.';
          renderInventoryFooterAndReview();
          return;
        }
      }
      await loadInventory({ forceResetDraft: true });
    });

    byId('inventory-add-form')?.addEventListener('submit', event => {
      event.preventDefault();
      const nameInput = byId('inventory-add-name');
      const qtyInput = byId('inventory-add-qty');
      const unitInput = byId('inventory-add-unit');
      const expiryInput = byId('inventory-add-expiry');
      const candidate = {
        name: (nameInput?.value || '').trim(),
        quantity: qtyInput?.value,
        unit: (unitInput?.value || '').trim().toLowerCase(),
        expiresAt: (expiryInput?.value || '').trim(),
      };
      const check = validateDraftItem(candidate, draftInventoryItems.length);
      if (check.error) {
        inventorySaveError = check.error;
        renderInventoryFooterAndReview();
        return;
      }
      const existing = draftInventoryItems.find(item => {
        const rowCheck = validateDraftItem(item, 0);
        return !rowCheck.error && rowCheck.item.key === check.item.key;
      });
      if (existing) {
        inventorySaveError = `"${candidate.name}" (${check.item.unit}) findes allerede i kladden. Redigér rækken direkte i listen i stedet.`;
        renderInventoryFooterAndReview();
        return;
      }
      draftInventoryItems.push({
        _id: `inv-${nextInventoryRowId++}`,
        name: candidate.name,
        quantity: check.item.rawQuantity,
        unit: check.item.rawUnit,
        expiresAt: check.item.expiresAt || '',
        lastConfirmedAt: null,
        reservedQuantity: 0,
        availableQuantity: isExpiredDate(check.item.expiresAt) ? 0 : check.item.quantity,
        expired: isExpiredDate(check.item.expiresAt),
        serverUnit: check.item.unit,
      });
      configureEmptyRequested = false;
      bumpDraftVersion();
      if (nameInput) nameInput.value = '';
      if (qtyInput) qtyInput.value = '1';
      if (unitInput) unitInput.value = 'stk';
      if (expiryInput) expiryInput.value = '';
      nameInput?.focus();
      renderInventory();
    });

    byId('inventory-configure-empty-btn')?.addEventListener('click', () => {
      if (inventorySaving) return;
      configureEmptyRequested = true;
      inventoryReviewOpen = true;
      bumpDraftVersion();
      renderInventory();
    });

    byId('inventory-discard-btn')?.addEventListener('click', () => {
      if (!serverInventory || inventorySaving) return;
      draftInventoryItems = cloneServerToDraft(serverInventory);
      configureEmptyRequested = false;
      inventoryReviewOpen = false;
      bumpDraftVersion();
      renderInventory();
      toast('Kladden blev fortrudt.');
    });

    byId('inventory-review-btn')?.addEventListener('click', () => {
      const diff = currentInventoryDiff();
      if (!diff.hasChanges || diff.validationErrors.length) return;
      inventoryReviewOpen = !inventoryReviewOpen;
      inventorySaveError = null;
      renderInventoryFooterAndReview();
    });

    byId('inventory-cancel-review-btn')?.addEventListener('click', () => {
      inventoryReviewOpen = false;
      renderInventoryFooterAndReview();
    });

    byId('inventory-confirm-save-btn')?.addEventListener('click', async () => {
      if (!serverInventory || inventorySaving) return;
      const diff = currentInventoryDiff();
      if (!diff.hasChanges || diff.validationErrors.length) {
        renderInventoryFooterAndReview();
        return;
      }
      const savedDraftVersion = inventoryDraftVersion;
      inventorySaving = true;
      inventorySaveError = null;
      inventoryMidSaveNotice = null;
      renderInventoryFooterAndReview();
      try {
        const res = await api('/api/meals/inventory', {
          method: 'PUT',
          body: JSON.stringify({
            expectedRevision: serverInventory.revision,
            items: diff.payloadItems,
          }),
        });
        inventoryLoadSeq += 1;
        serverInventory = res?.inventory || serverInventory;
        const reconciled = reconcileAfterSave(serverInventory, draftInventoryItems, {
          savedDraftVersion,
          currentDraftVersion: inventoryDraftVersion,
        });
        inventoryReviewOpen = false;
        inventoryConflict = null;
        inventorySaveError = null;
        if (reconciled.preservedDraft) {
          configureEmptyRequested = false;
          const listEl = byId('inventory-items-list');
          const preserveFocus = Boolean(listEl && document.activeElement && listEl.contains(document.activeElement));
          if (preserveFocus) {
            const byRowId = new Map(reconciled.nextDraft.map(item => [item._id, item]));
            for (const row of draftInventoryItems) {
              const updated = byRowId.get(row._id);
              if (!updated) continue;
              row.lastConfirmedAt = updated.lastConfirmedAt;
              row.reservedQuantity = updated.reservedQuantity;
              row.availableQuantity = updated.availableQuantity;
              row.expired = updated.expired;
              row.serverUnit = updated.serverUnit;
            }
          } else {
            draftInventoryItems = reconciled.nextDraft;
          }
          const remainingDiff = currentInventoryDiff();
          if (remainingDiff.hasChanges) {
            inventoryMidSaveNotice = `Tidligere ændringer gemt (rev. ${serverInventory.revision}). Nye rettelser foretaget under gemning er bevaret i kladden.`;
            toast(inventoryMidSaveNotice);
          } else {
            inventoryMidSaveNotice = null;
            toast(`Lager gemt (rev. ${serverInventory.revision}). Genberegn indkøbslisten ved aktiv madplan.`);
          }
          if (preserveFocus) {
            renderInventoryHeader();
            for (const updater of inventoryCardUpdaters) updater();
            renderInventoryFooterAndReview();
          } else {
            renderInventory();
          }
        } else {
          draftInventoryItems = cloneServerToDraft(serverInventory);
          configureEmptyRequested = false;
          inventoryMidSaveNotice = null;
          toast(`Lager gemt (rev. ${serverInventory.revision}). Genberegn indkøbslisten ved aktiv madplan.`);
          renderInventory();
        }
        inventorySaving = false;
        refreshMealsTab();
      } catch (error) {
        let detectedServerRev = null;
        let detectedUpdatedAt = null;
        if (error?.status === 409) {
          try {
            const latestRes = await api('/api/meals/inventory');
            if (latestRes?.inventory && latestRes.inventory.revision !== serverInventory.revision) {
              detectedServerRev = latestRes.inventory.revision;
              detectedUpdatedAt = latestRes.inventory.updatedAt || null;
            }
          } catch { /* keep draft even if follow-up check fails */ }
        }
        if (detectedServerRev !== null || isRevisionConflictError(error)) {
          inventoryConflict = {
            message: error.message || 'Lageret er ændret et andet sted. Genindlæs før du gemmer.',
            serverRevision: detectedServerRev,
            serverUpdatedAt: detectedUpdatedAt,
          };
          inventoryReviewOpen = false;
        } else {
          inventorySaveError = error.message || 'Kunne ikke gemme lageret. Din kladde er bevaret.';
        }
        renderInventoryFooterAndReview();
      } finally {
        inventorySaving = false;
        renderInventoryFooterAndReview();
      }
    });

    async function refreshMealsTab() {
      if (!getToken()) return;
      refreshShoppingChecklist().catch(() => {});
      loadInventory({ silent: true }).catch(() => {});
      const [mealsRes, grocRes, recipesRes] = await Promise.allSettled([
        api('/api/meals'),
        api('/api/grocery/status'),
        api('/api/recipes'),
      ]);

      // Week's meal cards (backend stores plan entries in plan.dishes; fall back to plan.days)
      const grid = byId('meals-week-grid');
      if (grid) {
        grid.replaceChildren();
        const plans = mealsRes.status === 'fulfilled' ? (mealsRes.value.plans || []).filter(p => !p.archived) : [];
        const activePlan = plans.find(p => p.isActive) || plans[0] || null;
        const days = activePlan?.dishes || activePlan?.days || [];
        if (!days.length) {
          grid.append(el('p', { className: 'muted small-text', text: 'Ingen aktiv madplan endnu. Bed ASTINUS i Chat eller Discord om at lave og gemme ugens madplan.' }));
        } else {
          for (const day of days) {
            const isLeftover = Boolean(day.leftoverFromDate || day.leftovers);
            const metaParts = [];
            if (day.servings) metaParts.push(`${day.servings} portioner`);
            if (day.minutes) metaParts.push(`${day.minutes} min.`);
            grid.append(el('article', { className: 'card stack-sm' },
              el('div', { className: 'card-head' },
                el('strong', { text: day.date || day.day || 'Dag' }),
                isLeftover ? pill('green', 'Rester') : null,
              ),
              el('span', { text: day.title || day.dish || 'Ikke planlagt' }),
              metaParts.length ? el('span', { className: 'muted small-text', text: metaParts.join(' · ') }) : null,
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Byt ret',
                onClick: () => onAskChat(`Byt retten på ${day.date || day.day || 'denne dag'} (${day.title || day.dish || ''}) til noget andet i madplanen.`),
              }),
            ));
          }
        }
      }

      // Shopping list from active meal plan (spawns automatically from shoppingList or dish ingredients)
      const activePlanForList = (mealsRes.status === 'fulfilled' ? (mealsRes.value.plans || []).filter(p => !p.archived) : [])
        .find(p => p.isActive) || (mealsRes.status === 'fulfilled' ? (mealsRes.value.plans || []).filter(p => !p.archived)[0] : null);
      const shoppingContainer = byId('meal-shopping-list');
      const rebuildBtn = byId('meal-shopping-rebuild');
      const copyBtn = byId('meal-shopping-copy');
      const listItems = activePlanForList?.shoppingList?.length
        ? activePlanForList.shoppingList
        : (activePlanForList?.shoppingReview?.items || []);
      if (rebuildBtn) {
        rebuildBtn.disabled = !activePlanForList;
        rebuildBtn.onclick = activePlanForList ? async () => {
          rebuildBtn.disabled = true;
          try {
            await api(`/api/meals/plans/${encodeURIComponent(activePlanForList.id)}/shopping-list`, {
              method: 'POST',
              body: JSON.stringify({ expectedRevision: activePlanForList.revision }),
            });
            toast('Indkøbsliste opdateret fra madplanen.');
            refreshMealsTab();
          } catch (error) {
            toast(error.message);
          } finally {
            rebuildBtn.disabled = false;
          }
        } : null;
      }
      if (copyBtn) {
        copyBtn.disabled = !listItems.length;
        copyBtn.onclick = listItems.length ? async () => {
          const text = listItems.map(i => `${i.name}${i.quantity ? ` (${i.quantity}${i.unit ? ` ${i.unit}` : ''})` : ''}`).join('\n');
          try {
            await navigator.clipboard.writeText(text);
            toast('Indkøbsliste kopieret til udklipsholder.');
          } catch {
            toast('Kunne ikke kopiere automatisk.');
          }
        } : null;
      }
      if (shoppingContainer) {
        shoppingContainer.replaceChildren();
        if (!activePlanForList) {
          shoppingContainer.append(el('p', { className: 'muted small-text', text: 'Indkøbslisten vises automatisk her, så snart en madplan er oprettet.' }));
        } else if (!listItems.length) {
          shoppingContainer.append(el('p', { className: 'muted small-text', text: 'Madplanen har ingen beregnet indkøbsliste endnu. Tryk "Opdatér fra madplan" ovenfor.' }));
        } else {
          for (const item of listItems) {
            const qty = item.quantity ? `${item.quantity}${item.unit ? ` ${item.unit}` : ''}` : '';
            shoppingContainer.append(el('div', { className: 'list-row' },
              el('span', { text: item.name || item.item || 'Vare' }),
              qty ? el('span', { className: 'muted small-text', text: qty }) : null,
            ));
          }
        }
      }

      // HandleMCP live 3-store comparison availability
      const handleConfigured = grocRes.status === 'fulfilled' && grocRes.value?.configured === true;
      const comparePlanBtn = byId('grocery-compare-plan');
      const compareForm = byId('grocery-compare-form');
      const compareInput = byId('grocery-compare-input');
      const compareSubmit = compareForm?.querySelector('button[type="submit"]');
      const compareOut = byId('grocery-compare-results');
      if (comparePlanBtn) comparePlanBtn.disabled = !handleConfigured;
      if (compareInput) compareInput.disabled = !handleConfigured;
      if (compareSubmit) compareSubmit.disabled = !handleConfigured;
      if (!handleConfigured && compareOut && !compareOut.children.length) {
        compareOut.append(el('p', {
          className: 'muted small-text',
          text: '3-butikssammenligning (Nemlig, BilkaToGo, REMA 1000) er ikke aktiveret endnu. Sæt HANDLE_MCP_ENABLE_LIVE=yes, HANDLE_MCP_DIR og HANDLE_MCP_UV i serverens .env for live-priser.',
        }));
      }

      // Pending grocery cart proposals
      const propList = byId('grocery-proposals-list');
      if (propList) {
        propList.replaceChildren();
        const pending = grocRes.status === 'fulfilled'
          ? (grocRes.value.proposals || []).filter(p => p.status === 'pending')
          : [];
        if (!pending.length) {
          propList.append(el('p', { className: 'muted small-text', text: 'Ingen indkøbskurve afventer godkendelse.' }));
        } else {
          for (const p of pending) {
            const items = Array.isArray(p.additions) ? p.additions : [];
            const previewItems = items.slice(0, 5).map(a => {
              const qty = a.quantity && a.quantity > 1 ? `${a.quantity}× ` : '';
              const price = Number.isFinite(Number(a.priceDkk)) ? ` (${Number(a.priceDkk).toFixed(0)} kr.)` : '';
              return `${qty}${a.name || a.title || 'Vare'}${price}`;
            });
            const extraCount = items.length > 5 ? ` + ${items.length - 5} flere` : '';
            const estTotal = Number.isFinite(Number(p.estimatedTotalDkk)) ? ` · ca. ${Number(p.estimatedTotalDkk).toFixed(0)} kr.` : '';
            const approveBtn = el('button', {
              type: 'button',
              className: 'primary compact-btn',
              text: 'Fyld kurv (uden betaling)',
              onClick: async () => {
                approveBtn.disabled = true;
                declineBtn.disabled = true;
                try {
                  const result = await api(`/api/grocery/proposals/${encodeURIComponent(p.id)}/approve`, {
                    method: 'POST',
                    body: JSON.stringify({ approvedByOwner: true, expectedRevision: p.revision }),
                  });
                  toast(result?.proposal?.status === 'completed' ? 'Kurven er opdateret. Du betaler selv.' : 'Kontrollér kurven hos butikken. Opdateringen er ikke fuldt bekræftet.');
                  refreshMealsTab();
                } catch (error) {
                  toast(error.message);
                  approveBtn.disabled = false;
                  declineBtn.disabled = false;
                }
              },
            });
            const declineBtn = el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Afvis',
              onClick: async () => {
                approveBtn.disabled = true;
                declineBtn.disabled = true;
                try {
                  await api(`/api/grocery/proposals/${encodeURIComponent(p.id)}/decline`, {
                    method: 'POST',
                    body: JSON.stringify({ expectedRevision: p.revision }),
                  });
                  toast('Kurvforslag afvist.');
                  refreshMealsTab();
                } catch (error) {
                  toast(error.message);
                  approveBtn.disabled = false;
                  declineBtn.disabled = false;
                }
              },
            });
            propList.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('strong', { text: `${p.storeLabel || p.store}: ${items.length} varer${estTotal}` }),
                previewItems.length ? el('span', { className: 'small-text', text: `${previewItems.join(', ')}${extraCount}` }) : null,
                el('span', { className: 'muted small-text', text: 'Aldrig automatisk betaling · stopper før checkout' }),
              ),
              el('div', { className: 'row-actions' }, approveBtn, declineBtn),
            ));
          }
        }
      }

      // Recipe Inbox & Saved Recipes (with meal-type category tags & filters)
      const CATEGORY_LABELS = {
        all: 'Alle',
        dinner: 'Aftensmad',
        breakfast: 'Morgenmad',
        lunch: 'Frokost',
        snack: 'Snacks',
        dessert: 'Dessert',
        baking: 'Bagværk',
        drink: 'Drikke',
      };
      const recipeList = byId('recipes-inbox-list');
      const recipeCount = byId('recipes-inbox-count');
      const activeRecipes = recipesRes.status === 'fulfilled'
        ? (recipesRes.value.recipes || []).filter(r => r && !r.archived && r.status !== 'archived')
        : [];
      if (recipeCount) {
        const unconfirmed = activeRecipes.filter(r => r.status !== 'confirmed').length;
        recipeCount.textContent = unconfirmed
          ? `${unconfirmed} til review · ${activeRecipes.length} i alt`
          : `${activeRecipes.length} gemte`;
      }
      if (recipeList) {
        const renderFilteredRecipes = (selectedCat = 'all') => {
          recipeList.replaceChildren();
          const filterRow = el('div', { className: 'row-actions' });
          for (const [key, label] of Object.entries(CATEGORY_LABELS)) {
            const count = key === 'all' ? activeRecipes.length : activeRecipes.filter(r => (r.category || 'dinner') === key).length;
            if (key !== 'all' && count === 0) continue;
            filterRow.append(el('button', {
              type: 'button',
              className: `secondary compact-btn${selectedCat === key ? ' active' : ''}`,
              'aria-pressed': String(selectedCat === key),
              text: `${label} (${count})`,
              onClick: () => renderFilteredRecipes(key),
            }));
          }
          if (activeRecipes.length) recipeList.append(filterRow);

          const visible = selectedCat === 'all'
            ? activeRecipes
            : activeRecipes.filter(r => (r.category || 'dinner') === selectedCat);
          if (!visible.length) {
            recipeList.append(el('p', {
              className: 'muted small-text',
              text: 'Ingen opskrifter i denne kategori endnu. Send opskriftstekst i Chat eller "Gem opskrift:" i Discord.',
            }));
            return;
          }
          for (const r of visible.slice(0, 25)) {
            const isConfirmed = r.status === 'confirmed';
            const catLabel = CATEGORY_LABELS[r.category || 'dinner'] || 'Aftensmad';
            const meta = [
              r.servings ? `${r.servings} port.` : null,
              r.minutes ? `${r.minutes} min.` : null,
              Array.isArray(r.ingredients) && r.ingredients.length ? `${r.ingredients.length} ingr.` : null,
            ].filter(Boolean).join(' · ');
            recipeList.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('div', { className: 'row-actions' },
                  el('strong', { text: r.title || 'Uden titel' }),
                  pill('neutral', catLabel),
                  pill(isConfirmed ? 'green' : 'yellow', isConfirmed ? 'Bekræftet' : 'Ubekræftet kladde'),
                ),
                meta ? el('span', { className: 'muted small-text', text: meta }) : null,
              ),
              el('div', { className: 'row-actions' },
                !isConfirmed ? el('button', {
                  type: 'button',
                  className: 'primary compact-btn',
                  text: 'Bekræft',
                  onClick: async () => {
                    try {
                      await api(`/api/recipes/${encodeURIComponent(r.id)}`, {
                        method: 'PUT',
                        body: JSON.stringify({
                          expectedRevision: r.revision,
                          confirm: true,
                          title: r.title || 'Opskrift',
                          category: r.category || 'dinner',
                          servings: r.servings || 4,
                          minutes: r.minutes || 30,
                          diet: r.diet || 'omnivore',
                          ingredients: Array.isArray(r.ingredients) && r.ingredients.length ? r.ingredients : [{ name: r.title || 'Ingrediens', quantity: 1, unit: 'stk' }],
                        }),
                      });
                      toast(`Opskrift bekræftet: ${r.title}`);
                      refreshMealsTab();
                    } catch (error) { toast(error.message); }
                  },
                }) : null,
                el('button', {
                  type: 'button',
                  className: 'ghost compact-btn',
                  text: 'Arkivér',
                  onClick: async () => {
                    try {
                      await api(`/api/recipes/${encodeURIComponent(r.id)}/archive`, { method: 'POST', body: '{}' });
                      toast(`Opskrift arkiveret: ${r.title}`);
                      refreshMealsTab();
                    } catch (error) { toast(error.message); }
                  },
                }),
              ),
            ));
          }
        };
        renderFilteredRecipes('all');
      }
    }

    byId('price-watches-check')?.addEventListener('click', async () => {
      const btn = byId('price-watches-check');
      btn.disabled = true;
      try {
        await api('/api/price-watches/check', { method: 'POST', body: '{}' });
        toast('Prisovervågninger opdateret.');
        await refreshWatchesTab();
      } catch (error) {
        toast(error.message);
      } finally {
        btn.disabled = false;
      }
    });

    async function refreshWatchesTab() {
      if (!getToken()) return;
      const [watchesRes, giftsRes, subsRes] = await Promise.allSettled([
        api('/api/price-watches'),
        api('/api/gifts/plan?days=60'),
        api('/api/subscriptions'),
      ]);

      // Price watches
      const watchesList = byId('price-watches-list');
      if (watchesList) {
        watchesList.replaceChildren();
        const watches = watchesRes.status === 'fulfilled' ? (watchesRes.value.watches || []) : [];
        if (!watches.length) {
          watchesList.append(el('p', { className: 'muted small-text', text: 'Ingen aktive prisovervågninger. Opret nye i Chat eller Discord.' }));
        } else {
          for (const w of watches) {
            const hit = w.lastPriceDkk != null && w.targetPriceDkk != null && w.lastPriceDkk <= w.targetPriceDkk;
            watchesList.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('strong', { text: `${w.title} (${w.store || 'Butik'})` }),
                el('span', { className: 'muted small-text', text: `Seneste: ${w.lastPriceDkk ?? '–'} kr. · Mål: ${w.targetPriceDkk ?? '–'} kr.` }),
              ),
              el('div', { className: 'row-actions' },
                pill(hit ? 'green' : 'neutral', hit ? 'Under mål' : 'Overvåger'),
                el('button', {
                  type: 'button',
                  className: 'secondary compact-btn',
                  text: 'Fjern',
                  onClick: async () => {
                    try {
                      await api(`/api/price-watches/${encodeURIComponent(w.id)}`, { method: 'DELETE' });
                      toast('Prisovervågning fjernet.');
                      refreshWatchesTab();
                    } catch (error) { toast(error.message); }
                  },
                }),
              ),
            ));
          }
        }
      }

      // Upcoming birthdays & gifts
      const giftsList = byId('gifts-list');
      if (giftsList) {
        giftsList.replaceChildren();
        const occasions = giftsRes.status === 'fulfilled' ? (giftsRes.value.upcomingOccasions || []) : [];
        if (!occasions.length) {
          giftsList.append(el('p', { className: 'muted small-text', text: 'Ingen kommende mærkedage de næste 60 dage.' }));
        } else {
          for (const occ of occasions) {
            giftsList.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('strong', { text: occ.person || occ.title || 'Mærkedag' }),
                el('span', { className: 'muted small-text', text: `${occ.date || ''}${occ.ideas?.length ? ` · Idéer: ${occ.ideas.join(', ')}` : ''}` }),
              ),
              occ.daysUntil != null ? pill(occ.daysUntil <= 14 ? 'yellow' : 'neutral', `Om ${occ.daysUntil} dage`) : null,
            ));
          }
        }
      }

      // Subscriptions KPIs + list
      const kpis = byId('subscriptions-kpis');
      const subsList = byId('subscriptions-list');
      const subsData = subsRes.status === 'fulfilled' ? subsRes.value : null;
      if (kpis) {
        kpis.replaceChildren(
          el('div', { className: 'kpi-box' },
            el('span', { className: 'muted small-text', text: 'Månedligt forbrug' }),
            el('span', { className: 'kpi-value', text: `${Math.round(subsData?.totalMonthlyDkk || 0)} kr./md` }),
          ),
          el('div', { className: 'kpi-box' },
            el('span', { className: 'muted small-text', text: 'Årligt totalt' }),
            el('span', { className: 'kpi-value', text: `${Math.round(subsData?.totalYearlyDkk || 0)} kr./år` }),
          ),
          el('div', { className: 'kpi-box' },
            el('span', { className: 'muted small-text', text: 'Fornyelser (14 dage)' }),
            el('span', { className: 'kpi-value', text: String((subsData?.upcomingRenewals || []).length) }),
          ),
        );
      }
      if (subsList) {
        subsList.replaceChildren();
        const subs = subsData?.subscriptions || [];
        if (!subs.length) {
          subsList.append(el('p', { className: 'muted small-text', text: 'Ingen registrerede abonnementer endnu.' }));
        } else {
          for (const sub of subs) {
            subsList.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('strong', { text: sub.name || sub.merchant || 'Abonnement' }),
                el('span', { className: 'muted small-text', text: `${sub.amountDkk ?? 0} kr. · ${sub.cadence || 'månedlig'}${sub.nextRenewalDate ? ` · Næste: ${sub.nextRenewalDate}` : ''}` }),
              ),
              el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'Fjern',
                onClick: async () => {
                  try {
                    await api(`/api/subscriptions/${encodeURIComponent(sub.id)}`, { method: 'DELETE' });
                    toast('Abonnement fjernet.');
                    refreshWatchesTab();
                  } catch (error) { toast(error.message); }
                },
              }),
            ));
          }
        }
      }
    }

    function warrantyBadge(receipt) {
      const expiresMs = Date.parse(receipt.warrantyExpiresAt || '');
      if (!Number.isFinite(expiresMs)) return pill('neutral', 'Ukendt garanti');
      const daysLeft = Math.ceil((expiresMs - Date.now()) / 86400000);
      if (daysLeft < 0) return pill('red', 'Udløbet');
      if (daysLeft <= 90) return pill('yellow', `${daysLeft} dage tilbage`);
      return pill('green', `${daysLeft} dage tilbage`);
    }

    async function refreshReceiptsTab() {
      const list = byId('receipts-list');
      if (!list || !getToken()) return;
      const params = new URLSearchParams();
      if (receiptQuery) params.set('q', receiptQuery);
      if (receiptFilter === 'expiring') params.set('expiringDays', '30');
      const queryStr = params.toString() ? `?${params.toString()}` : '';
      try {
        const data = await api(`/api/receipts${queryStr}`);
        const items = data.receipts || [];
        list.replaceChildren();
        if (!items.length) {
          list.append(el('p', { className: 'muted small-text', text: 'Ingen kvitteringer fundet. Send !kvittering med foto i Discord for 2-års reklamationsret.' }));
          return;
        }
        const lightbox = byId('receipt-lightbox');
        const lightboxImg = byId('receipt-lightbox-img');
        const lightboxTitle = byId('receipt-lightbox-title');
        const lightboxOpen = byId('receipt-lightbox-open');
        const closeLightbox = () => {
          if (!lightbox) return;
          lightbox.classList.add('hidden');
          if (lightboxImg) lightboxImg.removeAttribute('src');
        };
        if (lightbox && lightbox.dataset && !lightbox.dataset.bound) {
          lightbox.dataset.bound = '1';
          byId('receipt-lightbox-close')?.addEventListener?.('click', closeLightbox);
          lightbox.addEventListener?.('click', event => { if (event.target === lightbox) closeLightbox(); });
          document.addEventListener?.('keydown', event => { if (event.key === 'Escape' && !lightbox.classList.contains('hidden')) closeLightbox(); });
        }
        for (const r of items) {
          const amt = r.amountDkk ? ` · ${r.amountDkk} kr.` : '';
          const mediaLinks = (Array.isArray(r.media) ? r.media : []).map((m, idx) => {
            const mediaUrl = `/api/receipts/${encodeURIComponent(r.id)}/media/${encodeURIComponent(m.id)}`;
            return el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: r.media.length > 1 ? `Billede ${idx + 1}` : 'Vis kvittering',
              onClick: () => {
                if (lightbox && lightboxImg) {
                  if (lightboxTitle) lightboxTitle.textContent = `${r.itemTitle || 'Kvittering'} (${r.merchant || 'Gemt foto'})`;
                  if (lightboxOpen) lightboxOpen.href = mediaUrl;
                  lightboxImg.src = mediaUrl;
                  lightbox.classList.remove('hidden');
                } else {
                  window.open(mediaUrl, '_blank', 'noopener,noreferrer');
                }
              },
            });
          });
          list.append(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('strong', { text: `${r.itemTitle} (${r.merchant || 'Ukendt butik'})` }),
              el('span', { className: 'muted small-text', text: `Købt: ${r.purchaseDate || r.purchasedAt || 'ukendt'}${amt} · Garanti til ${r.warrantyExpiresAt || 'ukendt'}` }),
            ),
            el('div', { className: 'row-actions' },
              warrantyBadge(r),
              ...mediaLinks,
              el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'Fjern',
                onClick: async () => {
                  if (typeof window.confirm === 'function' && !window.confirm(`Fjern kvitteringen "${r.itemTitle}" permanent? Dette kan ikke fortrydes.`)) return;
                  try {
                    await api(`/api/receipts/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
                    toast('Kvittering fjernet.');
                    refreshReceiptsTab();
                  } catch (error) { toast(error.message); }
                },
              }),
            ),
          ));
        }
      } catch (error) {
        list.replaceChildren(el('p', { className: 'text-error small-text', text: error.message }));
      }
    }

    byId('receipts-search-form')?.addEventListener('submit', event => {
      event.preventDefault();
      receiptQuery = (byId('receipts-search-input')?.value || '').trim();
      refreshReceiptsTab();
    });

    byId('receipt-upload-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const titleInput = byId('receipt-upload-title');
      const merchantInput = byId('receipt-upload-merchant');
      const amountInput = byId('receipt-upload-amount');
      const ocrInput = byId('receipt-upload-ocr');
      const fileInput = byId('receipt-upload-file');
      const submitBtn = byId('receipt-upload-submit');
      const file = fileInput?.files?.[0];
      if (!file) { toast('Vælg et billede (JPEG, PNG eller WebP).'); return; }
      if (submitBtn) submitBtn.disabled = true;
      try {
        const dataBase64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Kunne ikke læse billedfilen.'));
          reader.readAsDataURL(file);
        });
        const amountRaw = (amountInput?.value || '').trim();
        await api('/api/receipts/upload', {
          method: 'POST',
          body: JSON.stringify({
            itemTitle: (titleInput?.value || '').trim(),
            merchant: (merchantInput?.value || '').trim(),
            amountDkk: amountRaw ? Number(amountRaw) : null,
            useAiOcr: Boolean(ocrInput?.checked),
            fileName: file.name,
            contentType: file.type || 'image/jpeg',
            dataBase64,
          }),
        });
        if (titleInput) titleInput.value = '';
        if (merchantInput) merchantInput.value = '';
        if (amountInput) amountInput.value = '';
        if (fileInput) fileInput.value = '';
        toast('Kvittering og foto er gemt privat.');
        refreshReceiptsTab();
      } catch (error) {
        toast(error.message || 'Upload fejlede.');
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    let activeOffersStore = 'bilkatogo';
    async function loadGroceryOffers() {
      const container = byId('grocery-offers-list');
      const loadBtn = byId('grocery-offers-load');
      if (!container || !getToken()) return;
      if (loadBtn) loadBtn.disabled = true;
      container.replaceChildren(el('span', { className: 'muted small-text', text: 'Henter ugens tilbud via HandleMCP …' }));
      try {
        const res = await api(`/api/grocery/offers?store=${encodeURIComponent(activeOffersStore)}&limit=12`);
        const offers = res?.offers || res?.items || res?.results || [];
        if (!offers.length) {
          container.replaceChildren(el('span', { className: 'muted small-text', text: 'Ingen tilbud fundet for den valgte butik lige nu.' }));
          return;
        }
        const rows = offers.slice(0, 12).map(offer => {
          const name = offer.name || offer.title || 'Tilbudsvare';
          const price = offer.priceDkk ?? offer.price ?? null;
          const priceLabel = Number.isFinite(Number(price)) ? `${Number(price).toFixed(2).replace('.', ',')} kr.` : (offer.priceText || '');
          const addBtn = el('button', {
            type: 'button',
            className: 'secondary compact-btn',
            text: '+ Indkøbsliste',
            onClick: async () => {
              addBtn.disabled = true;
              try {
                const resAdd = await api('/api/meals/shopping-list/append', {
                  method: 'POST',
                  body: JSON.stringify({
                    name,
                    quantity: 1,
                    unit: 'stk',
                    note: [activeOffersStore, priceLabel].filter(Boolean).join(' · '),
                  }),
                });
                toast(resAdd?.target === 'meal_plan'
                  ? `Tilføjet "${name}" til madplanens indkøbsliste.`
                  : `Tilføjet "${name}" til din indkøbsliste.`);
                refreshMealsTab();
              } catch (error) {
                toast(error.message || 'Kunne ikke tilføje varen.');
              } finally {
                addBtn.disabled = false;
              }
            },
          });
          return el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('strong', { text: name }),
              el('span', { className: 'muted small-text mono-data', text: [priceLabel, offer.unit || offer.description || ''].filter(Boolean).join(' · ') }),
            ),
            el('div', { className: 'row-actions' }, addBtn),
          );
        });
        container.replaceChildren(...rows);
      } catch (error) {
        container.replaceChildren(el('span', { className: 'text-error small-text', text: error.message || 'Kunne ikke hente tilbud.' }));
      } finally {
        if (loadBtn) loadBtn.disabled = false;
      }
    }

    for (const btn of document.querySelectorAll('[data-offers-store]')) {
      btn.addEventListener('click', () => {
        activeOffersStore = btn.dataset.offersStore || 'bilkatogo';
        for (const other of document.querySelectorAll('[data-offers-store]')) {
          const isActive = other === btn;
          other.classList.toggle('active', isActive);
          other.setAttribute('aria-pressed', String(isActive));
        }
        loadGroceryOffers();
      });
    }
    byId('grocery-offers-load')?.addEventListener('click', loadGroceryOffers);

    for (const btn of document.querySelectorAll('[data-receipt-filter]')) {
      btn.addEventListener('click', () => {
        receiptFilter = btn.dataset.receiptFilter;
        for (const other of document.querySelectorAll('[data-receipt-filter]')) {
          const activeBtn = other.dataset.receiptFilter === receiptFilter;
          other.classList.toggle('active', activeBtn);
          other.setAttribute('aria-pressed', String(activeBtn));
        }
        refreshReceiptsTab();
      });
    }

    let hideDoneChecklist = false;
    let cachedChecklistCollection = null;

    function renderShoppingChecklist() {
      const host = byId('shopping-checklist-list');
      const progressEl = byId('shopping-checklist-progress');
      if (!host) return;
      host.replaceChildren();
      const col = cachedChecklistCollection;
      const items = Array.isArray(col?.items) ? col.items : [];
      const doneCount = items.filter(i => i.done).length;
      if (progressEl) progressEl.textContent = `${doneCount} / ${items.length} i kurven`;

      const visible = hideDoneChecklist ? items.filter(i => !i.done) : items;
      if (!visible.length) {
        host.append(el('p', {
          className: 'muted small-text',
          text: items.length ? 'Alle varer er krydset af i kurven.' : 'Ingen varer på indkøbslisten endnu.',
        }));
        return;
      }

      for (const item of visible) {
        const checkbox = el('input', { type: 'checkbox' });
        checkbox.checked = Boolean(item.done);
        checkbox.addEventListener('change', async () => {
          checkbox.disabled = true;
          try {
            await api(`/api/organizer/${encodeURIComponent(col.id)}/items/${encodeURIComponent(item.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ done: checkbox.checked }),
            });
            item.done = checkbox.checked;
            renderShoppingChecklist();
          } catch (error) {
            checkbox.checked = !checkbox.checked;
            toast(error.message);
          } finally {
            checkbox.disabled = false;
          }
        });
        host.append(el('label', { className: 'list-row' },
          el('div', { className: 'row-actions' },
            checkbox,
            el('div', { className: 'stack-sm' },
              el('strong', { text: item.text }),
              item.notes ? el('span', { className: 'muted small-text', text: item.notes }) : null,
            ),
          ),
          item.done ? pill('green', 'I kurv') : pill('neutral', 'Mangler'),
        ));
      }
    }

    async function refreshShoppingChecklist() {
      if (!getToken()) return;
      const res = await api('/api/organizer');
      const collections = Array.isArray(res?.collections) ? res.collections : [];
      const summary = collections.find(c => c.type === 'shopping' && /indkøb/i.test(c.title))
        || collections.find(c => c.type === 'shopping')
        || null;
      if (!summary) {
        cachedChecklistCollection = null;
        renderShoppingChecklist();
        return;
      }
      const detail = await api(`/api/organizer/${encodeURIComponent(summary.id)}`);
      cachedChecklistCollection = detail?.collection || null;
      renderShoppingChecklist();
    }

    byId('checklist-hide-done')?.addEventListener('click', () => {
      hideDoneChecklist = !hideDoneChecklist;
      const btn = byId('checklist-hide-done');
      if (btn) {
        btn.setAttribute('aria-pressed', String(hideDoneChecklist));
        btn.textContent = hideDoneChecklist ? 'Vis alle' : 'Skjul afkrydsede';
      }
      renderShoppingChecklist();
    });

    byId('checklist-add-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const input = byId('checklist-add-input');
      const btn = byId('checklist-add-submit');
      const name = (input?.value || '').trim();
      if (!name) return;
      if (btn) btn.disabled = true;
      try {
        await api('/api/meals/shopping-list/append', {
          method: 'POST',
          body: JSON.stringify({ name, quantity: 1, unit: 'stk' }),
        });
        if (input) input.value = '';
        await refreshShoppingChecklist();
        toast(`Tilføjet: ${name}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // --- Module 2: Økonomi- & Abonnements-radar (v8.18.0) ---
    function renderFinanceRadarReport(report) {
      const out = byId('finance-radar-output');
      const pill = byId('finance-radar-pill');
      if (!out) return;
      out.replaceChildren();
      if (!report) return;
      if (pill) {
        pill.textContent = `${report.transactionCount || 0} posteringer`;
        pill.className = report.priceHikes?.length ? 'pill pill-warn' : 'pill pill-ok';
      }
      const gb = report.groceryBudget || {};
      out.append(el('div', { className: 'list-row' },
        el('div', { className: 'stack-sm' },
          el('strong', { text: `Samlet forbrug: ${report.totalSpendDkk ?? 0} kr.` }),
          el('span', {
            className: 'muted small-text',
            text: `Dagligvarer: ${gb.spentDkk ?? 0} kr. af ${gb.budgetDkk ?? 0} kr. budget (${gb.overBudget ? `overskredet med ${Math.abs(gb.remainingDkk ?? 0)} kr.` : `${gb.remainingDkk ?? 0} kr. tilbage`})`,
          }),
        ),
        el('span', { className: `pill ${gb.overBudget ? 'pill-danger' : 'pill-ok'}`, text: gb.overBudget ? 'Over budget' : 'Inden for budget' }),
      ));
      const catEntries = Object.entries(report.byCategory || {}).sort((a, b) => b[1] - a[1]);
      if (catEntries.length) {
        out.append(el('span', {
          className: 'muted small-text',
          text: `Kategorier: ${catEntries.map(([k, v]) => `${k}: ${v} kr.`).join(' · ')}`,
        }));
      }
      if (Array.isArray(report.priceHikes) && report.priceHikes.length) {
        out.append(el('strong', { className: 'small-text', text: `Skjulte prisstigninger (${report.priceHikes.length})` }));
        for (const hike of report.priceHikes) {
          out.append(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('strong', { text: hike.label || hike.merchant }),
              el('span', { className: 'muted small-text', text: `${hike.previousDkk} kr. → ${hike.latestDkk} kr. (+${hike.increaseDkk} kr. / +${hike.increasePct}%)` }),
            ),
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Opret opsigelsesudkast',
              onClick: async () => {
                try {
                  const res = await api('/api/finance/cancel-draft', {
                    method: 'POST',
                    body: JSON.stringify({ merchant: hike.label || hike.merchant }),
                  });
                  const draft = res?.draft;
                  if (draft?.body && navigator?.clipboard?.writeText) {
                    await navigator.clipboard.writeText(`${draft.subject}\n\n${draft.body}`).catch(() => {});
                  }
                  out.append(el('pre', { className: 'small-text', text: `${draft?.subject || ''}\n\n${draft?.body || ''}` }));
                  toast('Opsigelsesudkast oprettet (kopieret til udklipsholder).');
                } catch (err) { toast(err.message); }
              },
            }),
          ));
        }
      }
      if (Array.isArray(report.recurringDetected) && report.recurringDetected.length) {
        out.append(el('strong', { className: 'small-text', text: `Faste abonnementer fundet (${report.recurringDetected.length})` }));
        for (const rec of report.recurringDetected.slice(0, 8)) {
          out.append(el('div', { className: 'list-row' },
            el('span', { text: `${rec.label || rec.merchant} (${rec.occurrences}×)` }),
            el('span', { className: 'muted small-text', text: `Senest: ${rec.latestDkk} kr. · Gns.: ${rec.averageDkk} kr.` }),
          ));
        }
      }
    }

    byId('finance-csv-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const fileInput = byId('finance-csv-file');
      const budgetInput = byId('finance-grocery-budget');
      const btn = byId('finance-csv-submit');
      const file = fileInput?.files?.[0];
      if (!file) { toast('Vælg en bank-CSV fil først.'); return; }
      if (btn) btn.disabled = true;
      try {
        const csv = await file.text();
        const res = await api('/api/finance/csv-analyze', {
          method: 'POST',
          body: JSON.stringify({
            csv,
            monthlyGroceryBudgetDkk: Number(budgetInput?.value) || 5500,
          }),
        });
        renderFinanceRadarReport(res?.report);
        toast('Bank-CSV analyseret lokalt.');
      } catch (error) {
        toast(error.message || 'Kunne ikke analysere CSV.');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // --- Module 3: Dansk Frist- & Dokumentskanner (v8.18.0) ---
    function renderDeadlinesList(deadlines) {
      const list = byId('deadlines-list');
      const pill = byId('deadlines-pill');
      if (!list) return;
      const open = (Array.isArray(deadlines) ? deadlines : []).filter(d => d.status !== 'completed');
      if (pill) {
        pill.textContent = `${open.length} åbne`;
        pill.className = open.some(d => d.urgency === 'critical')
          ? 'pill pill-danger'
          : open.some(d => d.urgency === 'warning')
            ? 'pill pill-warn'
            : 'pill pill-neutral';
      }
      list.replaceChildren();
      if (!open.length) {
        list.append(el('span', { className: 'muted small-text', text: 'Ingen åbne frister endnu. Indsæt tekst fra e-Boks eller en kontrakt ovenfor.' }));
        return;
      }
      for (const d of open) {
        const badgeClass = d.urgency === 'critical' ? 'pill-danger' : d.urgency === 'warning' ? 'pill-warn' : 'pill-neutral';
        const noticeText = d.noticePeriod ? ` · Varsel: ${d.noticePeriod}` : '';
        list.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: `${d.title} (${d.categoryLabel || d.category})` }),
            el('span', { className: 'muted small-text', text: `Frist: ${d.dueDate} (${d.daysRemaining} dage)${noticeText}` }),
          ),
          el('div', { className: 'row-actions' },
            el('span', { className: `pill ${badgeClass}`, text: d.urgency === 'critical' ? 'Kritisk' : d.urgency === 'warning' ? 'Snart' : 'Kommende' }),
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Marker udført',
              onClick: async () => {
                try {
                  const res = await api(`/api/deadlines/${encodeURIComponent(d.id)}/complete`, { method: 'POST' });
                  renderDeadlinesList(res?.deadlines || []);
                  toast('Frist markeret som udført.');
                } catch (err) { toast(err.message); }
              },
            }),
          ),
        ));
      }
    }

    async function refreshDeadlinesList() {
      if (!getToken()) return;
      try {
        const res = await api('/api/deadlines');
        renderDeadlinesList(res?.deadlines || []);
      } catch { /* ignore if unavailable */ }
    }

    byId('deadlines-scan-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const titleInput = byId('deadlines-title');
      const textInput = byId('deadlines-text');
      const btn = byId('deadlines-scan-submit');
      const text = (textInput?.value || '').trim();
      if (!text) { toast('Indsæt dokumenttekst med mindst én dato.'); return; }
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/deadlines/scan', {
          method: 'POST',
          body: JSON.stringify({ title: (titleInput?.value || '').trim(), text, source: 'manual' }),
        });
        renderDeadlinesList(res?.allDeadlines || []);
        const found = res?.deadlines?.length || 0;
        if (found) {
          if (titleInput) titleInput.value = '';
          if (textInput) textInput.value = '';
          toast(`Fandt og gemte ${found} frist${found === 1 ? '' : 'er'}.`);
        } else {
          toast('Ingen kommende datoer fundet i teksten.');
        }
      } catch (error) {
        toast(error.message || 'Kunne ikke skanne tekst.');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    function refreshActiveTab() {
      if (activeTab === 'meals') return refreshMealsTab();
      if (activeTab === 'watches') return refreshWatchesTab();
      refreshDeadlinesList();
      return refreshReceiptsTab();
    }

    return Object.freeze({
      setTab,
      refresh: refreshActiveTab,
    });
  }

  globalThis.JarvisFoodView = Object.freeze({ mount });
})();

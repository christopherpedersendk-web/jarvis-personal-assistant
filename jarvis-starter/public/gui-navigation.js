// Canonical 5-view navigation router (?view=start default + 4 domain views) and legacy ?view= / ?source= alias resolver.
// Never mutates data; preserves unrelated query parameters and deep-link source IDs.
(() => {
  const mainViews = ['start', 'home', 'food', 'home-network', 'agents'];
  const foodTabs = ['meals', 'watches', 'receipts'];
  const agentsTabs = ['overview', 'hub', 'integrations', 'kiosk', 'security', 'settings'];

  const names = {
    start: 'Start',
    home: 'I dag',
    food: 'Mad & Indkøb',
    'home-network': 'Hjem & Netværk',
    agents: 'Agenter & Indstillinger',
  };

  const tabNames = {
    meals: 'Madplan & Dagligvarer',
    watches: 'Overvågninger, Gaver & Abonnementer',
    receipts: 'Kvitteringer & Garanti',
    overview: 'Agenter',
    hub: 'Agent Hub',
    integrations: 'Mail & Tjenester',
    kiosk: '4" Display',
    security: 'Sikkerhed & Backup',
    settings: 'Indstillinger',
  };

  const aliases = {
    start: { view: 'start' },
    home: { view: 'home' },
    decisions: { view: 'home', attention: true },
    secretary: { view: 'home', attention: true },
    knowledge: { view: 'home', panel: 'search' },
    meals: { view: 'food', tab: 'meals' },
    watches: { view: 'food', tab: 'watches' },
    receipts: { view: 'food', tab: 'receipts' },
    'smart-home': { view: 'home-network' },
    'home-network': { view: 'home-network' },
    settings: { view: 'agents' },
    system: { view: 'agents' },
    agents: { view: 'agents' },
    plan: { view: 'home' },
    tasks: { view: 'home' },
    projects: { view: 'home' },
    calendar: { view: 'home' },
    organizer: { view: 'home' },
  };

  function sourceRoute(source) {
    if (typeof source !== 'string' || !source.includes(':')) return null;
    const type = source.split(':')[0];
    if (['household', 'household-day', 'household-rhythm', 'recipe', 'meal-profile', 'meal-plan', 'shopping-draft', 'nemlig-proposal', 'grocery'].includes(type)) {
      return { view: 'food', tab: 'meals' };
    }
    if (['price-watch', 'subscription', 'gift'].includes(type)) {
      return { view: 'food', tab: 'watches' };
    }
    if (type === 'receipt') {
      return { view: 'food', tab: 'receipts' };
    }
    if (['smart-home', 'home-network'].includes(type)) {
      return { view: 'home-network', tab: null };
    }
    if (['memory', 'claim', 'skill', 'openclaw'].includes(type)) {
      return { view: 'agents', tab: null };
    }
    if (['organizer', 'project', 'task', 'personal-task', 'follow-up', 'google-calendar'].includes(type)) {
      return { view: 'home', tab: null };
    }
    return null;
  }

  function resolve(view = 'start', options = {}) {
    const rawView = typeof view === 'string' && view ? view : 'start';
    const alias = Object.hasOwn(aliases, rawView) ? aliases[rawView] : {};
    const sourceId = typeof options.sourceId === 'string' && options.sourceId.length <= (options.sourceId.startsWith('google-calendar:') ? 2000 : 300)
      ? options.sourceId
      : null;

    // Legacy ?view=plan&section=meals -> food/meals; ?view=settings&section=system -> agents/settings
    const legacySectionMap = rawView === 'plan' && options.section === 'meals'
      ? { view: 'food', tab: 'meals' }
      : (rawView === 'settings' || rawView === 'system' || rawView === 'agents') && options.section === 'system'
        ? { view: 'agents', tab: 'settings' }
        : {};

    const target = options.preserveDestination ? null : sourceRoute(sourceId);
    const explicit = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));

    const candidate = {
      view: rawView,
      ...alias,
      ...legacySectionMap,
      ...explicit,
      ...(target ? { panel: explicit.panel === 'search' ? 'search' : null, ...target } : {}),
    };

    const main = mainViews.includes(candidate.view) ? candidate.view : 'start';
    const tab = main === 'food'
      ? (foodTabs.includes(candidate.tab) ? candidate.tab : 'meals')
      : main === 'agents'
        ? (agentsTabs.includes(candidate.tab) ? candidate.tab : null)
        : null;
    const panel = candidate.panel === 'search' ? 'search' : null;
    const attention = main === 'home' && candidate.attention === true;

    return Object.freeze({
      view: main,
      tab,
      panel,
      sourceId,
      attention,
      title: names[main],
      label: [names[main], tab ? tabNames[tab] : null].filter(Boolean).join(' · '),
    });
  }

  function fromURL(value) {
    const url = new URL(value);
    const explicitView = url.searchParams.get('view');
    const hasLegacyHomeIntent = !explicitView && (
      url.searchParams.get('attention') === '1'
      || Boolean(url.searchParams.get('source'))
      || url.searchParams.get('panel') === 'search'
    );
    const rawView = explicitView || (hasLegacyHomeIntent ? 'home' : 'start');
    return resolve(rawView, {
      tab: url.searchParams.get('tab') || undefined,
      section: url.searchParams.get('section') || undefined,
      panel: url.searchParams.get('panel') || undefined,
      sourceId: url.searchParams.get('source'),
      attention: url.searchParams.get('attention') === '1' || rawView === 'secretary' || rawView === 'decisions',
      preserveDestination: rawView === 'watches' || rawView === 'receipts',
    });
  }

  function toURL(value, route) {
    const url = new URL(value);
    for (const key of ['section', 'kind']) url.searchParams.delete(key);
    const params = {
      view: route.view,
      tab: (route.view === 'food' || route.view === 'agents') && route.tab ? route.tab : null,
      panel: route.panel || null,
      source: route.sourceId || null,
      attention: route.view === 'home' && route.attention ? '1' : null,
    };
    for (const [key, val] of Object.entries(params)) {
      if (val) url.searchParams.set(key, val);
      else url.searchParams.delete(key);
    }
    return url;
  }

  function context(route) {
    return {
      label: route.label,
      sourceId: route.sourceId || null,
      view: route.view,
      tab: route.tab || null,
    };
  }

  globalThis.JarvisNavigation = Object.freeze({
    resolve,
    fromURL,
    toURL,
    sourceRoute,
    context,
    mainViews: Object.freeze(mainViews),
    foodTabs: Object.freeze(foodTabs),
    agentsTabs: Object.freeze(agentsTabs),
  });
})();

import { localMinute } from './grocery-time.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { createJobTransitions } from './job-state-transition.mjs';
import { IntegrationHealth } from './integration-health.mjs';

export const GROCERY_STORES = Object.freeze(['nemlig', 'bilkatogo', 'rema1000']);
export const GROCERY_STORE_META = Object.freeze({
  nemlig: Object.freeze({ id: 'nemlig', label: 'Nemlig.com', cartUrl: 'https://www.nemlig.com/kurv', deliveryMode: 'home-delivery' }),
  bilkatogo: Object.freeze({ id: 'bilkatogo', label: 'BilkaToGo', cartUrl: 'https://www.bilkatogo.dk/kurv', deliveryMode: 'home-delivery' }),
  rema1000: Object.freeze({ id: 'rema1000', label: 'REMA 1000 (Køb & Hent)', cartUrl: 'https://shop.rema1000.dk', deliveryMode: 'pickup-list' }),
});

export const GROCERY_READ_TOOLS = new Set([
  'list_offers',
  'search_products',
  'search_recipes', 'list_recipes', 'get_recipe', 'get_nutrition', 'get_delivery_info', 'get_orders', 'get_order',
  'get_cart',
  'list_delivery_slots',
  'compare_basket',
]);
export const GROCERY_WRITE_TOOL = 'set_cart_quantities';
const MAX_BYTES = 2_000_000;
const SEEN_CACHE_LIMIT = 1000;

export const groceryClientInfo = Object.freeze({
  name: 'jarvis-handlemcp',
  version: JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version,
});

export function assertGroceryStore(store) {
  const id = String(store || '').trim().toLowerCase();
  if (!GROCERY_STORES.includes(id)) {
    throw new Error(`Ikke-understøttet dagligvarebutik "${store}". Brug nemlig, bilkatogo eller rema1000.`);
  }
  return id;
}

export function buildHandleMcpEnv(baseEnv = process.env) {
  const childEnv = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: baseEnv.HOME || '/nonexistent',
    LANG: 'C.UTF-8',
    PYTHONUNBUFFERED: '1',
    // Always disable anonymous Umami telemetry in HandleMCP subprocesses.
    HANDLE_TELEMETRY: '0',
    DO_NOT_TRACK: '1',
  };
  if (baseEnv.HANDLE_CONFIG_DIR) childEnv.HANDLE_CONFIG_DIR = baseEnv.HANDLE_CONFIG_DIR;
  for (const store of GROCERY_STORES) {
    for (const field of ['EMAIL', 'PASSWORD']) {
      const key = `HANDLE_${store.toUpperCase()}_${field}`;
      if (baseEnv[key]) childEnv[key] = baseEnv[key];
    }
  }
  return childEnv;
}

function storeResult(data, store) {
  const part = data?.[store];
  if (part?.error) throw new Error(String(part.error));
  if (part == null) throw new Error('HandleMCP mangler svar fra ' + store);
  return part;
}

function money(value) {
  return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
}

// Empty strings, booleans and negative amounts must not turn into free offers.
function productPrice(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const amount=Number(value);
  return amount>=0 && Number.isSafeInteger(Math.round(amount*100)) ? Math.round(amount*100)/100 : null;
}

function normalizeProduct(item, store) {
  if (!item || typeof item !== 'object') return null;
  const id = String(item.product_id ?? item.id ?? item.Id ?? item.ProductNumber ?? '').trim();
  const name = String(item.name ?? item.Name ?? item.title ?? '').trim();
  if (!id || !name) return null;
  const price = productPrice(item.price ?? item.Price ?? item.ItemPrice);
  const unitPrice = productPrice(item.unit_price ?? item.UnitPrice);
  return {
    store,
    productId: id.slice(0, 40),
    name: name.slice(0, 140),
    brand: String(item.brand ?? item.Brand ?? '').trim().slice(0, 80) || null,
    priceDkk: price,
    unitPriceDkk: unitPrice,
    unit: String(item.unit ?? item.Unit ?? '').trim().slice(0, 30) || null,
    offer: Boolean(item.on_offer ?? item.is_offer ?? item.offer ?? item.discount_label),
    freeGift: Boolean(item.is_free_gift ?? item.free_gift ?? (price === 0)),
    available: item.available !== false && item.IsAvailable !== false,
  };
}

function normalizeCartLine(line) {
  if (!line || typeof line !== 'object') return null;
  const productId = String(line.product_id ?? line.id ?? line.Id ?? '').trim();
  const quantity = Number(line.quantity ?? line.Quantity);
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(productId) || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 999) {
    return null;
  }
  const price = Number(line.price ?? line.Price ?? line.ItemPrice);
  return {
    productId,
    quantity,
    lineTotalDkk: money(line.line_total),
    name: String(line.name ?? line.Name ?? '').trim().slice(0, 120) || productId,
    priceDkk: Number.isFinite(price) ? Math.round(price * 100) / 100 : null,
  };
}

function summarizeCart(source, store) {
  if (!source || typeof source !== 'object') throw new Error(`Ugyldigt kurvsvar fra ${store}.`);
  const rawLines = Array.isArray(source.lines) ? source.lines : Array.isArray(source.Lines) ? source.Lines : null;
  if (!rawLines || rawLines.length > 500) {
    throw new Error(`Kurvens linjer hos ${store} kunne ikke verificeres. Ingen ændringer tilladt.`);
  }
  const lines = rawLines.map(normalizeCartLine).filter(Boolean);
  if (lines.length !== rawLines.length) {
    throw new Error(`Kurven hos ${store} indeholder ukendte varelinjer. Ingen ændringer tilladt.`);
  }
  if (new Set(lines.map(l => l.productId)).size !== lines.length) {
    throw new Error(`Kurven hos ${store} har dublerede vare-ID'er. Ingen ændringer tilladt.`);
  }
  const totalPrice = money(source.total ?? source.total_price ?? source.TotalPrice);
  const deliveryPrice = money(source.fees?.levering ?? source.delivery_price ?? source.DeliveryPrice);
  return {
    store,
    lines,
    totalPriceDkk: Number.isFinite(totalPrice) ? Math.round(totalPrice * 100) / 100 : null,
    deliveryPriceDkk: Number.isFinite(deliveryPrice) ? Math.round(deliveryPrice * 100) / 100 : null,
  };
}

export function cartFingerprint(cart) {
  return createHash('sha256')
    .update(
      JSON.stringify(
        (cart?.lines || [])
          .map(l => [String(l.productId), Number(l.quantity)])
          .sort((a, b) => a[0].localeCompare(b[0]))
      )
    )
    .digest('hex');
}

export function decodeHandleMcpResponse(response) {
  if (response?.isError) {
    const status = [
      response.structuredContent?.error?.httpStatus,
      response.structuredContent?.error?.status,
      response.structuredContent?.status,
    ].find(v => [401, 403].includes(v));
    const err = new Error('HandleMCP afviste forespørgslen.');
    if (status) err.status = status;
    throw err;
  }
  if (response?.structuredContent) {
    const structured = response.structuredContent;
    return Object.hasOwn(structured, 'result') ? structured.result : structured;
  }
  const texts = (response?.content || []).filter(x => x?.type === 'text').map(x => x.text);
  if (!texts.length) throw new Error('HandleMCP gav ikke et læsbart svar.');
  try {
    return JSON.parse(texts[0]);
  } catch {
    throw new Error('HandleMCP returnerede ukendt dataformat.');
  }
}

/**
 * Bounded idle-timeout stdio MCP session pool for HandleMCP.
 * Reuses a single pinned offline subprocess across burst calls (e.g., comparing
 * a 15-item shopping list) and cleanly SIGTERMs it after idleMs.
 */
export function createHandleMcpSessionPool({
  directory = process.env.HANDLE_MCP_DIR,
  command = process.env.HANDLE_MCP_UV,
  env = process.env,
  timeoutMs = 60_000,
  idleMs = 60_000,
  spawnProcess = spawn,
} = {}) {
  let child = null;
  let lines = null;
  let initialized = false;
  let nextId = 1;
  let idleTimer = null;
  let queue = Promise.resolve();
  let pending = null;

  function teardown(error = null) {
    clearTimeout(idleTimer);
    idleTimer = null;
    if (pending) {
      const current = pending;
      pending = null;
      clearTimeout(current.timer);
      current.reject(error || new Error('HandleMCP lukkede forbindelsen.'));
    }
    try { lines?.close(); } catch { /* ignore */ }
    try { child?.kill('SIGTERM'); } catch { /* ignore */ }
    child = null;
    lines = null;
    initialized = false;
  }

  function scheduleIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => teardown(), idleMs);
    idleTimer.unref?.();
  }

  function ensureStarted() {
    if (child && !child.killed) return;
    if (env.HANDLE_MCP_ENABLE_LIVE !== 'yes' || !directory || !command || !isAbsolute(directory) || !isAbsolute(command)) {
      throw new Error('HandleMCP er ikke aktiveret eller korrekt konfigureret.');
    }
    const subEnv = buildHandleMcpEnv(env);
    child = spawnProcess(command, ['--directory', directory, 'run', '--no-sync', '--offline', 'handle-mcp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: subEnv,
      shell: false,
    });
    initialized = false;
    let bytes = 0;
    lines = createInterface({ input: child.stdout });
    child.stdin.on('error', () => {});
    const processHandle = child;
    let diagnostic = '', readOnlyCache = false;
    child.stderr.on('data', chunk => {
      // Only a fixed classification can leave the process. Never log stderr.
      if (processHandle !== child || initialized || readOnlyCache) return;
      diagnostic = (diagnostic + chunk.toString('utf8').slice(0,4096)).slice(-4096);
      if (/Could not acquire lock/i.test(diagnostic) && /Read-only file system/i.test(diagnostic)
          && /\/\.cache\/uv\//.test(diagnostic)) {
        readOnlyCache = true;
        diagnostic = '';
      }
    });
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_BYTES * 5) teardown(new Error('HandleMCP-svar overskred størrelsesgrænsen.'));
    });
    child.on('error', () => {
      if (child === processHandle) teardown(new Error('HandleMCP kunne ikke startes.'));
    });
    // Wait for stderr to drain, and never let a previous child cancel its successor.
    child.on('close', () => {
      if (child !== processHandle) return;
      teardown(readOnlyCache ? Object.assign(new Error('UV-cachen er skrivebeskyttet.'), {code:'UV_CACHE_READ_ONLY'})
        : new Error('HandleMCP afsluttede uventet.'));
    });
    lines.on('line', line => {
      if (!line.trim() || !pending) return;
      let msg;
      try { msg = JSON.parse(line); } catch { teardown(new Error('HandleMCP udsendte ugyldig JSON.')); return; }
      if (msg.id === pending.id) {
        const current = pending;
        pending = null;
        clearTimeout(current.timer);
        if (msg.error) current.reject(new Error('HandleMCP kunne ikke udføre forespørgslen.'));
        else current.resolve(msg.result);
      }
    });
  }

  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => teardown(new Error('HandleMCP svarede ikke inden tidsgrænsen.')), timeoutMs);
      pending = { id, resolve, reject, timer };
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async function call(name, args = {}) {
    if (!(GROCERY_READ_TOOLS.has(name) || name === GROCERY_WRITE_TOOL)) {
      throw new Error('HandleMCP-værktøjet er ikke godkendt til JARVIS.');
    }
    const task = queue.then(async () => {
      clearTimeout(idleTimer);
      ensureStarted();
      if (!initialized) {
        const initRes = await rpc('initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: groceryClientInfo,
        });
        if (!initRes) throw new Error('HandleMCP-initialisering fejlede.');
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        initialized = true;
      }
      const result = await rpc('tools/call', { name, arguments: args });
      scheduleIdle();
      return decodeHandleMcpResponse(result);
    });
    queue = task.catch(() => {});
    return task;
  }

  return {
    call,
    close: () => teardown(),
  };
}

export class GroceryMcpService {
  constructor({
    state,
    save = async () => {},
    transact,
    callTool = null,
    env = process.env,
    now = () => new Date(),
  }) {
    this.state = state;
    this.save = save;
    this.env = env;
    this.now = now;
    this.transact = transact || createJobTransitions(state);
    this.pool = callTool ? null : createHandleMcpSessionPool({
      directory: env.HANDLE_MCP_DIR,
      command: env.HANDLE_MCP_UV,
      env,
    });
    this.callTool = callTool || ((name, args) => this.pool.call(name, args));
    this.applying = false;
    this.seenProducts = new Map(); // LRU Map keyed by `${store}:${productId}`
    this.health = new IntegrationHealth({ now });
    this.offerChecks = new Map();
  }

  close() {
    this.pool?.close?.();
  }

  enabled() {
    return !this.pool || (
      this.env.HANDLE_MCP_ENABLE_LIVE === 'yes' &&
      Boolean(this.env.HANDLE_MCP_DIR && this.env.HANDLE_MCP_UV) &&
      isAbsolute(this.env.HANDLE_MCP_DIR) &&
      isAbsolute(this.env.HANDLE_MCP_UV)
    );
  }

  async callReadTool(toolName, args = {}) {
    const name = String(toolName || '').trim();
    if (!GROCERY_READ_TOOLS.has(name)) throw new Error('Ikke et tilladt læseværktøj.');
    const { store, recipeId, productId, orderId, page, tag, ...cleanArgs } = args;
    const multi = ['search_products', 'list_offers', 'search_recipes', 'list_recipes', 'compare_basket', 'list_delivery_slots'].includes(name);
    if (store && multi) cleanArgs.stores = [assertGroceryStore(store)];
    else if (store) cleanArgs.store = assertGroceryStore(store);
    if (tag) cleanArgs.tags = [tag];
    if (recipeId) cleanArgs.recipe = recipeId;
    if (productId) cleanArgs.product_ids = [productId];
    if (orderId) cleanArgs.order_id = orderId;
    if (page) cleanArgs.offset = (page - 1) * (cleanArgs.limit || 25);
    const data = await this.callTool(name, cleanArgs);
    if (name === 'search_products' || name === 'list_offers') {
      for (const id of cleanArgs.stores || GROCERY_STORES) {
        if (Array.isArray(data?.[id])) this.rememberProducts(data[id], id);
      }
    }
    return { tool: name, data };
  }

  async listOffers({ store, category, query, limit = 20 } = {}) {
    const stores = store ? [assertGroceryStore(store)] : [...GROCERY_STORES];
    const maxItems = Math.min(50, Math.max(1, Number(limit) || 20));
    const results = [];
    for (const s of stores) {
      try {
        const { offers } = await this.offers({store: s, category, query, limit: maxItems});
        results.push({store: s, label: GROCERY_STORE_META[s].label, offers});
      } catch (error) {
        results.push({ store: s, label: GROCERY_STORE_META[s].label, offers: [], error: error.message });
      }
    }
    return { stores: results };
  }

  #healthBasis() {
    return !this.pool
      ? { adapter: 'injected' }
      : { enabled: this.env.HANDLE_MCP_ENABLE_LIVE, directory: this.env.HANDLE_MCP_DIR, command: this.env.HANDLE_MCP_UV };
  }

  #rememberProduct(store, product) {
    const key = `${store}:${product.productId}`;
    this.seenProducts.delete(key); // refresh LRU recency
    this.seenProducts.set(key, { name: product.name, priceDkk: product.priceDkk, seenAt: this.now().getTime() });
    while (this.seenProducts.size > SEEN_CACHE_LIMIT) {
      const oldestKey = this.seenProducts.keys().next().value;
      this.seenProducts.delete(oldestKey);
    }
  }

  async recover() {
    if (!this.state.groceryProposals?.some(row => row.status === 'applying')) return;
    await this.transact(['groceryProposals'], async () => {
      for (const row of this.state.groceryProposals) {
        if (row.status !== 'applying') continue;
        row.status = 'unknown';
        row.result = { verified: false, message: 'Opdateringen blev afbrudt. Kontrollér kurven hos butikken.' };
      }
      await this.save();
    });
  }

  status() {
    return {
      ...this.health.snapshot(this.#healthBasis(), this.enabled()),
      provider: 'handle-mcp',
      stores: Object.values(GROCERY_STORE_META),
      canPlaceOrder: false,
      approvalRequired: true,
      telemetryDisabled: true,
      proposals: (this.state.groceryProposals || []).map(row =>
        row.status === 'pending' && !(Date.parse(row.expiresAt) > this.now().getTime())
          ? { ...row, status: 'expired' } : row),
    };
  }

  rememberProducts(rows, store) {
    if (!Array.isArray(rows)) throw new Error('Ugyldig vareliste fra ' + store);
    const products = rows.map(row => normalizeProduct(row, store)).filter(Boolean);
    for (const product of products) this.#rememberProduct(store, product);
    return products;
  }

  // In-memory observations of list_grocery_offers only. Never include queries or provider messages.
  offerStatus() {
    const configured=this.enabled(), now=this.now().getTime();
    return GROCERY_STORES.map(store=>{
      const check=this.offerChecks.get(store);
      const age=now-Date.parse(check?.checkedAt);
      const state=!configured?'not_configured':!check?.checkedAt?'not_verified':
        age<0 || age>=300000?'stale':check.state;
      return {store,state,checkedAt:configured?check?.checkedAt??null:null};
    });
  }

  async offers({store = 'nemlig', query = '', category, limit = 15} = {}) {
    const id = assertGroceryStore(store);
    const args = {stores: [id], limit: Math.min(category ? 60 : 25, Math.max(1, Number(limit) || 15))};
    if (category) args.category = category;
    const term = query.trim().toLocaleLowerCase('da');
    const ticket = {...this.offerChecks.get(id)};
    this.offerChecks.set(id,ticket);
    const record = state => {
      if (this.offerChecks.get(id) === ticket) Object.assign(ticket,{state,checkedAt:this.now().toISOString()});
    };
    try {
      const offers = await this.health.check(this.#healthBasis(), async () => {
        const rows=storeResult(await this.callTool('list_offers', args), id);
        const products=this.rememberProducts(rows, id);
        if (rows.length && !products.length) throw Error('Tilbudslisten kunne ikke læses.');
        return products;
      });
      record('connected');
      return {store: id, offers: offers.filter(product => product.name.toLocaleLowerCase('da').includes(term)).slice(0,args.limit)};
    } catch (error) {
      record(error?.code==='UV_CACHE_READ_ONLY'?'cache_read_only':
        [401,403].includes(error?.status || error?.statusCode)?'access_denied':
        error?.message==='HandleMCP svarede ikke inden tidsgrænsen.'?'timeout':'unavailable');
      throw error;
    }
  }

  async search({store = 'nemlig', query, limit = 10} = {}) {
    const id = assertGroceryStore(store);
    if (typeof query !== 'string' || query.trim().length < 2 || query.length > 100) throw new Error('Skriv et konkret varenavn (2–100 tegn).');
    const args = {stores: [id], query: query.trim(), limit: Math.min(20, Math.max(1, Number(limit) || 10))};
    const products = await this.health.check(this.#healthBasis(), async () =>
      this.rememberProducts(storeResult(await this.callTool('search_products', args), id), id));
    return {store: id, products};
  }

  async cart({ store = 'nemlig' } = {}) {
    const storeId = assertGroceryStore(store);
    const summary = await this.health.check(this.#healthBasis(), async () =>
      summarizeCart(await this.callTool('get_cart', { store: storeId }), storeId)
    );
    return { ...summary, fingerprint: cartFingerprint(summary) };
  }

  async deliverySlots({ store = 'nemlig', date = '' } = {}) {
    const storeId = assertGroceryStore(store);
    const cleanDate = date ? String(date).trim() : '';
    if (cleanDate && !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw new Error('Dato til leveringstider skal være YYYY-MM-DD.');
    }
    const raw = await this.health.check(this.#healthBasis(), async () => {
      const result = await this.callTool('list_delivery_slots', { stores: [storeId], days: cleanDate ? 14 : 7 });
      const { slots } = storeResult(result, storeId);
      if (!Array.isArray(slots)) throw new Error('Ugyldige leveringstider.');
      return slots.filter(slot => !cleanDate || localMinute(slot.start ?? slot.from)?.slice(0, 10) === cleanDate);
    });
    const slots = raw
      .slice(0, 20)
      .map(slot => ({
        store: storeId,
        start: String(slot.start ?? slot.from ?? ''),
        end: String(slot.end ?? slot.to ?? ''),
        priceDkk: productPrice(slot.price ?? slot.fee),
        available: slot.available === true || slot.available === undefined,
      }))
      .sort((a, b) => (a.priceDkk ?? Infinity) - (b.priceDkk ?? Infinity));
    return { store: storeId, deliveryMode: GROCERY_STORE_META[storeId].deliveryMode, slots };
  }

  async compareBasket({ items, stores = GROCERY_STORES } = {}) {
    if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
      throw new Error('Angiv 1–50 varer til prissammenligning.');
    }
    const storeList = [...new Set((Array.isArray(stores) ? stores : GROCERY_STORES).map(assertGroceryStore))];
    const cleanItems = items.map(item => {
      const name = typeof item === 'string' ? item.trim() : String(item?.name || '').trim();
      const quantity = typeof item === 'string' ? 1 : Math.max(1, Math.min(30, Math.round(Number(item?.quantity) || 1)));
      if (!name) throw new Error('Alle varer i prissammenligningen skal have et navn.');
      return quantity === 1 ? name.slice(0,100) : quantity + ' x ' + name.slice(0,100);
    });
    const raw = await this.health.check(this.#healthBasis(), () =>
      this.callTool('compare_basket', {items: cleanItems, stores: storeList}),
      result => storeList.some(store => {
        const quote = result?.stores?.[store];
        return quote && !quote.error && Array.isArray(quote.lines) && money(quote.total) !== null;
      }));
    const errors = {};
    const ranked = [];
    for (const store of storeList) {
      const entry = raw?.stores?.[store];
      if (!entry || entry.error || !Array.isArray(entry.lines) || money(entry.total) === null) {
        errors[store] = entry?.error || 'Ufuldstændigt pristilbud';
        continue;
      }
      this.rememberProducts(entry.lines.map(line => line.product).filter(Boolean), store);
      ranked.push({store, label: GROCERY_STORE_META[store].label, cartUrl: GROCERY_STORE_META[store].cartUrl,
        subtotalDkk: money(entry.products_total), deliveryDkk: money(entry.fees?.levering),
        totalDkk: money(entry.total), fees: entry.fees, unknownFee: entry.unknown_fee,
        matchedItems: entry.lines.filter(line => line.product).length, missingItems: entry.missing || [],
        minimumOrderMet: entry.minimum_met ?? null, lines: entry.lines});
    }
    ranked.sort((a,b) => a.totalDkk - b.totalDkk);
    return {
      itemCount: cleanItems.length, cheapestStore: ranked.some(row => row.store === raw.cheapest) ? raw.cheapest : null,
      stores: ranked, errors, summary: raw?.summary,
      paymentBoundary: 'stops-before-payment',
    };
  }

  async propose({ store, items, expectedBasketFingerprint = null } = {}) {
    if (this.applying) throw new Error('Der behandles allerede en godkendt kurv. Vent et øjeblik.');
    const storeId = assertGroceryStore(store);
    if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
      throw new Error('Vælg 1–50 varer til kurvforslaget.');
    }

    const before = await this.cart({ store: storeId });
    if (expectedBasketFingerprint && before.fingerprint !== expectedBasketFingerprint) {
      throw new Error(`Kurven hos ${GROCERY_STORE_META[storeId].label} er ændret. Beregn et nyt forslag.`);
    }

    const existing = new Map(before.lines.map(l => [l.productId, l]));
    const seenIds = new Set();
    const additions = items.map(item => {
      const productId = String(item?.productId || '').trim();
      const quantity = Number(item?.quantity);
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(productId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 30) {
        throw new Error('Ugyldigt produkt-ID eller antal.');
      }
      if (seenIds.has(productId)) throw new Error('Samme vare må kun forekomme én gang.');
      seenIds.add(productId);
      const cached = this.seenProducts.get(`${storeId}:${productId}`);
      if (!cached || this.now().getTime() - cached.seenAt > 30 * 60_000) {
        throw new Error(`Søg efter varen hos ${GROCERY_STORE_META[storeId].label}, før den foreslås til kurven.`);
      }
      const prev = Number(existing.get(productId)?.quantity || 0);
      const target = prev + quantity;
      if (target > 50) throw new Error('Maksimalt 50 stk. af samme vare i en foreslået kurv.');
      return { productId, name: cached.name, priceDkk: cached.priceDkk, add: quantity, previous: prev, target };
    });

    const proposal = {
      id: randomUUID(),
      store: storeId,
      storeLabel: GROCERY_STORE_META[storeId].label,
      cartUrl: GROCERY_STORE_META[storeId].cartUrl,
      status: 'pending',
      createdAt: this.now().toISOString(),
      expiresAt: new Date(this.now().getTime() + 15 * 60_000).toISOString(),
      basketFingerprint: before.fingerprint,
      additions,
      revision: 1,
      paymentBoundary: 'stops-before-payment',
    };

    return this.transact(['groceryProposals'], async () => {
      this.state.groceryProposals ||= [];
      this.state.groceryProposals.unshift(proposal);
      this.state.groceryProposals = this.state.groceryProposals.slice(0, 20);
      await this.save();
      return { ...proposal };
    });
  }

  #pending(id, expectedRevision = null) {
    const proposal = (this.state.groceryProposals || []).find(x => x.id === id);
    if (!proposal || proposal.status !== 'pending') {
      throw new Error('Kurvforslaget findes ikke eller er allerede behandlet.');
    }
    if (expectedRevision !== null && (!Number.isInteger(expectedRevision) || expectedRevision !== (proposal.revision || 1))) {
      throw new Error('Kurvforslaget blev ændret. Genindlæs det nyeste forslag.');
    }
    const expires = Date.parse(proposal.expiresAt);
    if (!Number.isFinite(expires) || expires <= this.now().getTime()) {
      throw new Error('Kurvforslaget er udløbet. Opret et nyt.');
    }
    return proposal;
  }

  async approve(id, approvedByOwner, expectedRevision = null, channel = 'web') {
    if (approvedByOwner !== true) {
      throw new Error('Kurvændringen kræver udtrykkelig godkendelse af ejeren.');
    }
    if (this.applying) throw new Error('Der behandles allerede en godkendt kurv.');
    const proposal = this.#pending(id, expectedRevision);
    if (proposal.additions.some(({target}) => !Number.isInteger(target) || target < 1 || target > 50)) {
      throw new Error('Kurvforslaget overskrider HandleMCP-grænsen. Opret et nyt forslag.');
    }
    this.applying = true;
    try {
      const actual = await this.cart({ store: proposal.store });
      this.#pending(id, expectedRevision);
      if (actual.fingerprint !== proposal.basketFingerprint) {
        throw new Error(`Kurven hos ${proposal.storeLabel} blev ændret siden forslaget. Opret et nyt forslag.`);
      }

      await this.transact(['groceryProposals'], async () => {
        const current = this.#pending(id, expectedRevision);
        current.status = 'applying';
        current.decisionChannel = channel;
        current.approvedAt = this.now().toISOString();
        await this.save();
      });

      let status;
      let recordedResult;
      try {
        const result = await this.health.check(this.#healthBasis(), () =>
          this.callTool(GROCERY_WRITE_TOOL, {
            store: proposal.store,
            items: Object.fromEntries(proposal.additions.map(x => [x.productId, x.target])),
          })
        );
        const returnedCart = result?.cart ? summarizeCart(result.cart, proposal.store) : null;
        const returnedMap = new Map((returnedCart?.lines || []).map(l => [l.productId, l.quantity]));
        const verified = Boolean(returnedCart) && proposal.additions.every(a => returnedMap.get(a.productId) === a.target);
        status = returnedCart ? (verified ? 'completed' : 'partial') : 'unknown';
        recordedResult = { cart: returnedCart, verified };
      } catch {
        status = 'unknown';
        recordedResult = { message: `Kurven hos ${proposal.storeLabel} kan være delvist opdateret. Kontrollér kurven manuelt før et nyt forsøg.` };
      }

      return await this.transact(['groceryProposals'], async () => {
        const current = (this.state.groceryProposals || []).find(item => item.id === id);
        current.status = status;
        current.result = recordedResult;
        current.finishedAt = this.now().toISOString();
        await this.save();
        return { ...current };
      });
    } finally {
      this.applying = false;
    }
  }

  async decline(id, channel = 'web') {
    if (this.applying) throw new Error('Der behandles allerede en kurv. Vent et øjeblik.');
    return this.transact(['groceryProposals'], async () => {
      const proposal = (this.state.groceryProposals || []).find(x => x.id === id);
      if (!proposal || proposal.status !== 'pending') {
        throw new Error('Kurvforslaget kan ikke afvises.');
      }
      this.#pending(id);
      proposal.status = 'declined';
      proposal.decisionChannel = channel;
      proposal.declinedAt = this.now().toISOString();
      await this.save();
      return { ...proposal };
    });
  }

  async compareMealPlan({ planId = null, stores = GROCERY_STORES } = {}) {
    const plans = Array.isArray(this.state.mealPlans) ? this.state.mealPlans : [];
    const plan = planId
      ? plans.find(p => p.id === planId)
      : plans.find(p => p.status === 'shopping_ready' && Array.isArray(p.shoppingList) && p.shoppingList.length)
        || plans.find(p => Array.isArray(p.shoppingList) && p.shoppingList.length);
    if (!plan) {
      throw new Error('Ingen madplan med en færdig indkøbsliste blev fundet. Opret eller byg først indkøbslisten.');
    }
    const items = (plan.shoppingList || [])
      .map(line => {
        const name = String(line.name || line.ingredient || line.text || '').trim();
        const rawQty = Number(line.packs ?? line.quantity ?? 1);
        const quantity = Number.isFinite(rawQty) && rawQty >= 1 ? Math.min(30, Math.ceil(rawQty)) : 1;
        return name ? { name: name.slice(0, 100), quantity } : null;
      })
      .filter(Boolean)
      .slice(0, 50);
    if (!items.length) {
      throw new Error('Madplanens indkøbsliste er tom.');
    }
    const comparison = await this.compareBasket({ items, stores });
    return {
      planId: plan.id,
      planTitle: plan.title || plan.weekLabel || 'Madplan',
      ...comparison,
    };
  }
}

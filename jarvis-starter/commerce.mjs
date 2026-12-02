import { randomUUID, createHash } from 'node:crypto';
import { masterDataFingerprint, shareProfile } from './master-data.mjs';
import {
  proshopProduct,
  proshopAddForm,
  proshopBasket,
  assertProshopBasket,
  proshopSearchLinks,
  proshopDetails,
  proshopCheckout,
} from './proshop.mjs';
import { ProshopGuestCheckout } from './proshop-guest-checkout.mjs';
import { rejectSecrets } from './privacy.mjs';
import {
  DEFAULT_STORES,
  createStoreRegistry,
  validateStoreDefinition,
} from './commerce-stores.mjs';

export const STORES = DEFAULT_STORES;

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function closed(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) {
    throw new Error('Ugyldige ordreoplysninger.');
  }
}

function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/u.test(value)) {
    throw new Error('En vareoplysning mangler.');
  }
  rejectSecrets(value);
  return value.trim();
}

function integer(value, max) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new Error('Angiv kendte beløb i mindste valutaenhed og et gyldigt antal.');
  }
  return value;
}

export function storeUrl(value, store, stores = STORES) {
  const parsed = new URL(value);
  const definition = stores[store];
  if (!definition || parsed.origin !== definition.origin || parsed.username || parsed.password || parsed.hash || value.length > 2048) {
    throw new Error('Brug en offentlig HTTPS-adresse hos den valgte butik.');
  }
  for (const [key] of parsed.searchParams) {
    if (/token|secret|session|auth|email|phone|address|payment/i.test(key)) {
      throw new Error('Links med persondata eller sessionsoplysninger må ikke gemmes.');
    }
  }
  return parsed.href;
}

export function validateOrder(input, stores = STORES) {
  closed(input, [
    'store',
    'profileId',
    'profileRevision',
    'currency',
    'shippingMinor',
    'items',
    'paymentMethod',
    'observedAt',
    'billingChoice',
  ]);
  if (input.billingChoice !== undefined && !['same-as-delivery', 'profile-billing'].includes(input.billingChoice)) {
    throw new Error('Vælg faktureringsadresse eksplicit.');
  }
  const store = stores[input.store];
  if (!store || !store.methods.includes(input.paymentMethod)) {
    throw new Error('Betalingsmetoden er ikke dokumenteret for denne butik. Vælg manuel checkout.');
  }
  const allowedCurrencies = Array.isArray(store.currencies) && store.currencies.length ? store.currencies : ['DKK', 'EUR'];
  if (!allowedCurrencies.includes(input.currency)) {
    throw new Error(`Vælg en understøttet valuta for ${store.label || input.store} (${allowedCurrencies.join(', ')}) uden automatisk valutaomregning.`);
  }
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 20) {
    throw new Error('Ordren skal indeholde 1–20 varelinjer.');
  }
  const items = input.items.map(item => {
    closed(item, ['url', 'title', 'variant', 'seller', 'quantity', 'unitPriceMinor']);
    const quantity = integer(item.quantity, 30);
    if (!quantity) throw new Error('Antal skal være mindst én.');
    return {
      url: storeUrl(item.url, input.store, stores),
      title: text(item.title, 160),
      variant: text(item.variant, 160),
      seller: text(item.seller, 160),
      quantity,
      unitPriceMinor: integer(item.unitPriceMinor, 10_000_000),
    };
  });
  const shippingMinor = input.shippingMinor === null ? null : integer(input.shippingMinor, 1_000_000);
  const subtotalMinor = items.reduce((sum, item) => sum + item.quantity * item.unitPriceMinor, 0);
  const totalMinor = shippingMinor === null ? null : subtotalMinor + shippingMinor;
  if (subtotalMinor > 100_000_000 || (totalMinor !== null && totalMinor > 100_000_000)) {
    throw new Error('Ordren overstiger klargøringsgrænsen.');
  }
  if (typeof input.observedAt !== 'string' || !Number.isFinite(Date.parse(input.observedAt))) {
    throw new Error('Pristidspunkt mangler.');
  }
  return { ...input, items, subtotalMinor, shippingMinor, totalMinor };
}

function createProshopAdapter(proshopSessionFactory) {
  return {
    id: 'proshop',
    supportsCart: Boolean(proshopSessionFactory),
    async research(input, { signal }) {
      const session = proshopSessionFactory('research');
      if (input.query !== undefined) {
        if (input.urls !== undefined || typeof input.query !== 'string' || !input.query.trim() || input.query.length > 200) {
          throw new Error('Angiv én søgning på højst 200 tegn.');
        }
        rejectSecrets(input.query);
        return { candidates: proshopSearchLinks((await session.search(input.query, { signal })).html) };
      }
      if (!Array.isArray(input.urls) || !input.urls.length || input.urls.length > 3) {
        throw new Error('Vælg 1–3 Proshop-produkter til sammenligning.');
      }
      const products = [];
      for (const url of input.urls) {
        const page = await session.product(url, { signal });
        products.push(proshopProduct(page.html, url));
      }
      return { products };
    },
    async prepareCart({ id, row, signal, consume, check }) {
      if (
        row.currency !== 'DKK' ||
        row.paymentMethod !== 'manual' ||
        row.items.length !== 1 ||
        row.items[0].quantity !== 1 ||
        !row.billingChoice
      ) {
        throw new Error('Proshop-kurveklargøring kræver én vare, antal 1, DKK, manuel betaling og eksplicit faktureringsvalg.');
      }
      const session = proshopSessionFactory(id);
      const basket = proshopBasket((await session.basket({ signal })).html);
      if (basket.lines.length) {
        throw new Error('Testkurven er ikke tom. Der ændres ikke i eksisterende varer.');
      }
      const item = row.items[0];
      const page = await session.product(item.url, { signal });
      const product = proshopProduct(page.html, item.url);
      if (
        !product.productId ||
        product.seller !== item.seller ||
        product.title !== item.title ||
        product.unitPriceMinor !== item.unitPriceMinor
      ) {
        throw new Error('Vare, sælger eller pris afviger fra den observerede Proshop-kontrakt. Gennemgå et nyt forslag.');
      }
      const form = proshopAddForm(page.html, product.productId);
      await consume();
      check();
      await session.add({ ...form, signal });
      check();
      const actual = proshopBasket((await session.basket({ signal })).html);
      check();
      assertProshopBasket(actual, row);
      const details = proshopDetails((await session.details({ signal })).html);
      check();
      assertProshopBasket(details, row);
      const checkout = await session.checkout({ signal });
      check();
      const checkoutContract = checkout.status === 200
        ? proshopCheckout(checkout.html)
        : { stage: 'unconfirmed', guestSupported: false };
      return {
        cart: {
          lines: actual.lines,
          sourceHash: actual.sourceHash,
          checkoutStage: checkoutContract.stage,
          guestCheckoutSupported: checkoutContract.guestSupported,
          shippingMinor: null,
          deliveryToPostalCode: null,
          paymentMethods: [],
          handoffReady: false,
          shareUrl: details.shareUrl,
        },
        notice:
          'Den faktiske testkurv er verificeret. Åbn butikkens delte kurv og vælg selv at lægge varerne i din egen kurv. Kontrollér eksisterende varer og priser dér. Checkout afventer brugerens login eller kontakt-/adressevalg. Fragt og levering til postnummeret er ukendt. Ingen adresse, betaling eller ordre er sendt. Delingslinket overfører kun varevalg, ikke cookies eller kontaktoplysninger.',
      };
    },
  };
}

export class Commerce {
  constructor({
    state,
    save,
    transact,
    control,
    masterData,
    enabled = false,
    proshopSession = null,
    guestEnabled = false,
    stores = {},
    adapters = {},
    now = () => Date.now(),
  }) {
    Object.assign(this, {
      state,
      save,
      transact,
      control,
      masterData,
      enabled,
      proshopSession,
      guestEnabled,
      now,
    });
    this.stores = createStoreRegistry({ ...(state?.customStores || {}), ...stores });
    this.adapters = new Map();
    if (proshopSession) {
      this.adapters.set('proshop', createProshopAdapter(proshopSession));
    }
    if (adapters && typeof adapters === 'object') {
      for (const [storeId, adapter] of Object.entries(adapters)) {
        this.registerAdapter(storeId, adapter);
      }
    }
    this.guest = new ProshopGuestCheckout(this);
  }

  registerStore(id, definition) {
    const validated = validateStoreDefinition(id, definition);
    this.stores[id] = validated;
    return validated;
  }

  async addStore(id, definition) {
    this.control.assertAllowed();
    const validated = validateStoreDefinition(id, definition);
    if (Object.hasOwn(DEFAULT_STORES, id)) {
      throw new Error(`Standardbutikken "${id}" kan ikke overskrives.`);
    }
    return this.transact(['customStores'], async () => {
      this.control.assertAllowed();
      const existing = { ...(this.state.customStores || {}) };
      if (!Object.hasOwn(existing, id) && Object.keys(existing).length >= 25) {
        throw new Error('Højst 25 brugerdefinerede butikker kan registreres.');
      }
      existing[id] = {
        label: validated.label,
        origin: validated.origin,
        currencies: [...validated.currencies],
        methods: [...validated.methods],
        ...(validated.terms ? { terms: validated.terms } : {}),
      };
      this.state.customStores = existing;
      await this.save();
      this.stores[id] = validated;
      return validated;
    });
  }

  async removeStore(id) {
    this.control.assertAllowed();
    if (Object.hasOwn(DEFAULT_STORES, id)) {
      throw new Error(`Standardbutikken "${id}" kan ikke fjernes.`);
    }
    return this.transact(['customStores'], async () => {
      this.control.assertAllowed();
      const existing = { ...(this.state.customStores || {}) };
      if (!Object.hasOwn(existing, id)) {
        throw new Error(`Butikken "${id}" findes ikke som brugerdefineret butik.`);
      }
      delete existing[id];
      this.state.customStores = existing;
      await this.save();
      delete this.stores[id];
      this.adapters.delete(id);
      return { removed: id };
    });
  }

  registerAdapter(storeId, adapter) {
    if (!this.stores[storeId]) {
      throw new Error(`Butikken "${storeId}" skal registreres før en adapter kan tilknyttes.`);
    }
    if (!adapter || typeof adapter !== 'object') {
      throw new Error('Ugyldig butiksadapter.');
    }
    this.adapters.set(storeId, adapter);
    return adapter;
  }

  listStores() {
    return Object.values(this.stores).map(store => {
      const adapter = this.adapters.get(store.id);
      return {
        ...store,
        builtin: Object.hasOwn(DEFAULT_STORES, store.id),
        researchSupported: Boolean(adapter?.research),
        cartPreparationSupported: Boolean(adapter?.prepareCart),
        guestContactSupported: store.id === 'proshop' && this.guestEnabled === true,
      };
    });
  }

  rows() {
    return this.state.commerceOrders || [];
  }

  async recover() {
    await this.transact(['commerceOrders'], async () => {
      for (const row of this.rows()) {
        delete row.guestReview;
        if (['preparing', 'guest_sending'].includes(row.status)) {
          row.status = 'unknown';
        } else if (['draft', 'reviewed'].includes(row.status)) {
          row.status = 'stopped';
        }
      }
      await this.save();
    });
  }

  status() {
    return {
      enabled: this.enabled,
      stores: this.listStores(),
      browserWritesEnabled: false,
      proshopCartEnabled: Boolean(this.adapters.get('proshop')?.prepareCart),
      guestContactEnabled: this.guestEnabled === true,
      checkoutHandoffEnabled: false,
      sharedBasketHandoffEnabled: Boolean(this.adapters.get('proshop')?.prepareCart),
      paymentInitiationEnabled: false,
      note: 'Ordrekladde og manuel butiksoverdragelse på tværs af understøttede butikker. Ingen betaling eller bestilling sendes af Jarvis.',
    };
  }

  list() {
    return structuredClone(this.rows());
  }

  assert() {
    this.control.assertAllowed();
    if (!this.enabled) {
      throw new Error('Indkøbsklargøring er deaktiveret.');
    }
  }

  validate(input) {
    const order = validateOrder(input, this.stores);
    const data = this.masterData();
    shareProfile(data, {
      profileId: input.profileId,
      expectedRevision: input.profileRevision,
      origin: this.stores[input.store].origin,
      allowedOrigins: Object.values(this.stores).map(store => store.origin),
    });
    if (Date.parse(order.observedAt) > this.now() + 60_000 || this.now() - Date.parse(order.observedAt) > 900_000) {
      throw new Error('Priserne skal være kontrolleret inden for 15 minutter.');
    }
    return { order, data };
  }

  async revise(id, input) {
    closed(input, ['expectedRevision', 'order']);
    return this.transact(['commerceOrders'], async () => {
      this.assert();
      const row = this.rows().find(item => item.id === id);
      if (!row || row.status !== 'draft' || row.revision !== input.expectedRevision) {
        throw new Error('Ordrekladden er ændret eller afsluttet. Bevar dine rettelser og hent den aktuelle status.');
      }
      this.control.assertAllowed(row.scope);
      const { order, data } = this.validate(input.order);
      const next = {
        ...order,
        id: row.id,
        revision: row.revision + 1,
        status: 'draft',
        profileFingerprint: masterDataFingerprint(data),
        scope: this.control.current(),
        expires: this.now() + 120_000,
        createdAt: row.createdAt,
        updatedAt: new Date(this.now()).toISOString(),
        paymentStatus: 'not_initiated',
        orderStatus: 'not_submitted',
      };
      next.reviewHash = hash(next);
      this.state.commerceOrders = this.rows().map(item => (item.id === id ? next : item));
      await this.save();
      return structuredClone(next);
    });
  }

  async cancel(id, input) {
    closed(input, ['expectedRevision']);
    return this.transact(['commerceOrders'], async () => {
      const row = this.rows().find(item => item.id === id);
      if (!row || row.status !== 'draft' || row.revision !== input.expectedRevision) {
        throw new Error('Ordrekladden er ændret eller afsluttet.');
      }
      row.status = 'cancelled';
      row.revision++;
      await this.save();
      return structuredClone(row);
    });
  }

  async propose(input) {
    this.assert();
    return this.transact(['commerceOrders'], async () => {
      this.assert();
      const { order, data } = this.validate(input);
      if (this.rows().length >= 100) {
        throw new Error('Gennemgå ordrearkivet før flere kladder.');
      }
      const row = {
        ...order,
        id: randomUUID(),
        revision: 1,
        status: 'draft',
        profileFingerprint: masterDataFingerprint(data),
        scope: this.control.current(),
        expires: this.now() + 120_000,
        createdAt: new Date(this.now()).toISOString(),
        paymentStatus: 'not_initiated',
        orderStatus: 'not_submitted',
      };
      row.reviewHash = hash(row);
      this.state.commerceOrders = [...this.rows(), row];
      await this.save();
      return structuredClone(row);
    });
  }

  review(row, input) {
    this.assert();
    this.control.assertAllowed(row.scope);
    if (
      row.status !== 'draft' ||
      row.revision !== input.expectedRevision ||
      row.reviewHash !== input.reviewHash ||
      this.now() >= row.expires ||
      masterDataFingerprint(this.masterData()) !== row.profileFingerprint
    ) {
      throw new Error('Ordre, pris, adresse eller review er ændret/udløbet. Opret et nyt gennemgået forslag.');
    }
    const { reviewHash, ...basis } = row;
    if (hash(basis) !== reviewHash) {
      throw new Error('Ordregrundlaget er ændret.');
    }
  }

  async handoff(id, input) {
    closed(input, ['expectedRevision', 'reviewHash']);
    return this.transact(['commerceOrders'], async () => {
      const row = this.rows().find(item => item.id === id);
      if (!row) throw new Error('Ordrekladde findes ikke.');
      this.review(row, input);
      row.status = 'handed_off';
      row.revision++;
      row.handoffAt = new Date(this.now()).toISOString();
      await this.save();
      return {
        order: structuredClone(row),
        links: row.items.map(item => item.url),
        notice:
          'Åbn varerne i din egen browser og gennemgå kurv, pris, levering, sælger og betaling hos butikken. Jarvis har ikke oprettet en ordre, startet en betaling eller sendt dine adresser. En efterfølgende betaling/ordre har ukendt udfald for Jarvis, indtil den er verificeret særskilt.',
      };
    });
  }

  async researchStore(storeId, input) {
    closed(input, ['query', 'urls']);
    this.assert();
    const adapter = this.adapters.get(storeId);
    if (!adapter?.research) {
      throw new Error(`Butiksadapteren til "${storeId}" understøtter ikke automatisk opslag i dette miljø.`);
    }
    if (this.researching) {
      throw new Error('En butikssøgning behandles allerede.');
    }
    this.researching = true;
    try {
      return await this.control.controlled(signal => adapter.research(input, { signal }));
    } finally {
      this.researching = false;
    }
  }

  async researchProshop(input) {
    return this.researchStore('proshop', input);
  }

  async prepareStoreCart(id, input) {
    closed(input, ['expectedRevision', 'reviewHash']);
    if (this.rows().some(item => item.status === 'unknown')) {
      throw new Error('Et tidligere handelsudfald er ukendt. Inspicér session og journal før nye kurveændringer.');
    }
    if (this.preparing) {
      throw new Error('En kurveopgave er allerede aktiv. Hent status før et nyt forsøg.');
    }
    this.preparing = true;
    let consumed = false;
    let writeStarted = false;
    let row;
    try {
      row = this.rows().find(item => item.id === id);
      if (!row) throw new Error('Ordrekladden findes ikke.');
      this.review(row, input);
      const adapter = this.adapters.get(row.store);
      if (!adapter?.prepareCart) {
        throw new Error(`Kurveadapteren til "${row.store}" er ikke konfigureret i dette testmiljø.`);
      }
      const profile = this.masterData().profiles.find(item => item.id === row.profileId);
      if (row.billingChoice === 'profile-billing' && !profile?.billing) {
        throw new Error('Den valgte særskilte faktureringsadresse mangler.');
      }
      const scope = row.scope;
      return await this.control.controlled(async signal => {
        const consume = async () => {
          row = await this.transact(['commerceOrders'], async () => {
            const current = this.rows().find(item => item.id === id);
            this.review(current, input);
            current.status = 'preparing';
            current.revision++;
            await this.save();
            return structuredClone(current);
          });
          consumed = true;
          writeStarted = true;
        };
        const check = () => {
          this.assert();
          this.control.assertAllowed(scope);
          if (
            this.rows().find(item => item.id === id)?.status !== 'preparing' ||
            masterDataFingerprint(this.masterData()) !== row.profileFingerprint
          ) {
            throw new Error('Ordre, adresse eller stoptilstand er ændret.');
          }
        };
        const prepared = await adapter.prepareCart({ id, row, profile, signal, consume, check });
        return this.transact(['commerceOrders'], async () => {
          check();
          const current = this.rows().find(item => item.id === id);
          current.status = 'cart_verified';
          current.cart = {
            ...prepared.cart,
            verifiedAt: new Date(this.now()).toISOString(),
          };
          await this.save();
          return { order: structuredClone(current), notice: prepared.notice };
        });
      }, scope);
    } catch (error) {
      if (consumed) {
        await this.transact(['commerceOrders'], async () => {
          const current = this.rows().find(item => item.id === id);
          if (current) current.status = writeStarted ? 'unknown' : 'stopped';
          await this.save();
        }).catch(() => {});
      }
      throw new Error(
        consumed
          ? 'Butiksudfaldet kræver manuel inspektion. Ingen automatisk gentagelse; hent status.'
          : error.message
      );
    } finally {
      this.preparing = false;
    }
  }

  async prepareProshop(id, input) {
    return this.prepareStoreCart(id, input);
  }

  async previewProshopGuest(id, input) {
    return this.guest.preview(id, input);
  }

  async submitProshopGuest(id, input) {
    return this.guest.submit(id, input);
  }

  async cancelProshopGuest(id, input) {
    return this.guest.cancel(id, input);
  }

  async stop() {
    await this.transact(['commerceOrders'], async () => {
      for (const row of this.rows()) {
        delete row.guestReview;
        if (row.status === 'draft') {
          row.status = 'stopped';
        } else if (['preparing', 'guest_sending'].includes(row.status)) {
          row.status = 'unknown';
        }
      }
      await this.save();
    });
  }
}

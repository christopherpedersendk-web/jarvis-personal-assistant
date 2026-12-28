export function createCommerceRoutes({
  json,
  bodyJson,
  commerce,
  commerceBrowser,
  getCommerceBrowser = () => commerceBrowser,
  STORES,
  getMasterData,
  saveMasterData,
  openJarvis,
  browserWorkspace,
  giftShopper,
  receiptVault,
  extractReceiptFromImage = null,
}) {
  return async function handleCommerceRoutes(req, res, path) {
    if (req.method === 'GET' && path === '/api/receipts') {
      const params = new URL(req.url, 'http://localhost').searchParams;
      const query = params.get('q') || '';
      const expiringWithinDays = params.has('expiringDays') ? Number(params.get('expiringDays')) : null;
      json(res, 200, { receipts: receiptVault ? receiptVault.list({ query, expiringWithinDays }) : [] });
      return true;
    }
    if (req.method === 'POST' && path === '/api/receipts') {
      try {
        json(res, 201, { receipt: await receiptVault.add(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/receipts/upload') {
      try {
        const input = await bodyJson(req, 12_000_000);
        const ocrExtractor = input?.useAiOcr === true && typeof extractReceiptFromImage === 'function'
          ? extractReceiptFromImage
          : null;
        json(res, 201, { receipt: await receiptVault.addFromUpload({ ...(input || {}), ocrExtractor }) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const receiptMedia = req.method === 'GET' && path.match(/^\/api\/receipts\/([0-9a-f-]{36})\/media\/([0-9a-f-]{36})$/);
    if (receiptMedia) {
      try {
        const media = await receiptVault.media(receiptMedia[1], receiptMedia[2]);
        const safeName = String(media.fileName || 'receipt').replace(/[^a-zA-Z0-9._-]/g, '_');
        res.writeHead(200, {
          'Content-Type': media.contentType,
          'Content-Disposition': `inline; filename="${safeName}"`,
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(media.bytes);
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }
    const deleteReceipt = req.method === 'DELETE' && path.match(/^\/api\/receipts\/([^/]+)$/);
    if (deleteReceipt) {
      try {
        json(res, 200, await receiptVault.remove(decodeURIComponent(deleteReceipt[1])));
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }
    if (req.method === 'GET' && path === '/api/gifts/plan') {
      const params = new URL(req.url, 'http://localhost').searchParams;
      const days = params.has('days') ? Number(params.get('days')) : 60;
      json(res, 200, giftShopper ? giftShopper.plan({ days }) : { upcomingOccasions: [], giftIdeas: [], activeWatches: [], paymentBoundary: 'stops-before-payment' });
      return true;
    }
    if (req.method === 'POST' && path === '/api/gifts/prepare') {
      try {
        json(res, 200, await giftShopper.preparePurchase(await bodyJson(req)));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    // Owner UI only. These capabilities are deliberately absent from every
    // model catalog and cannot submit forms or promote web content to memory.
    if (req.method === 'GET' && path === '/api/openjarvis') {
      json(res, 200, openJarvis.status());
      return true;
    }
    if (req.method === 'GET' && path === '/api/browser') {
      json(res, 200, browserWorkspace.snapshot());
      return true;
    }
    if (req.method === 'POST' && path.startsWith('/api/browser/')) {
      const actions = {
        sites: 'configure',
        preview: 'preview',
        read: 'read',
        cancel: 'cancel',
        draft: 'draft',
        'delete-draft': 'deleteDraft',
      };
      const key = path.slice('/api/browser/'.length);
      if (!Object.hasOwn(actions, key)) {
        json(res, 404, { error: 'Ukendt webhandling.' });
        return true;
      }
      try {
        json(res, 200, await browserWorkspace[actions[key]](await bodyJson(req)));
      } catch (error) {
        json(res, 409, { error: error.message, code: error.code || 'BROWSER_FAILED' });
      }
      return true;
    }

    if (path === '/api/commerce/stores' && req.method === 'GET') {
      json(res, 200, { stores: commerce.listStores() });
      return true;
    }
    if (path === '/api/commerce/stores' && req.method === 'POST') {
      try {
        const input = await bodyJson(req);
        const store = await commerce.addStore(input.id, {
          label: input.label,
          origin: input.origin,
          currencies: input.currencies,
          methods: input.methods,
          terms: input.terms,
        });
        json(res, 201, { store, stores: commerce.listStores() });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const customStoreItem = path.match(/^\/api\/commerce\/stores\/([a-z0-9][a-z0-9_-]{1,39})$/);
    if (customStoreItem && req.method === 'DELETE') {
      try {
        const result = await commerce.removeStore(customStoreItem[1]);
        json(res, 200, { ...result, stores: commerce.listStores() });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (path === '/api/commerce' && req.method === 'GET') {
      json(res, 200, {
        status: commerce.status(),
        stores: commerce.stores || STORES,
        orders: commerce.list(),
        browser: getCommerceBrowser()?.status() || { enabled: false },
      });
      return true;
    }
    if (path === '/api/commerce' && req.method === 'POST') {
      try {
        json(res, 201, { order: await commerce.propose(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    const commerceDraft = path.match(/^\/api\/commerce\/([0-9a-f-]{36})\/(revise|cancel)$/);
    if (commerceDraft && req.method === 'POST') {
      try {
        json(res, 200, { order: await commerce[commerceDraft[2]](commerceDraft[1], await bodyJson(req)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    const commerceHandoff = path.match(/^\/api\/commerce\/([0-9a-f-]{36})\/handoff$/);
    if (commerceHandoff && req.method === 'POST') {
      try {
        json(res, 200, await commerce.handoff(commerceHandoff[1], await bodyJson(req)));
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    if (path === '/api/commerce/proshop/research' && req.method === 'POST') {
      try {
        json(res, 200, await commerce.researchProshop(await bodyJson(req)));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    const storeResearch = path.match(/^\/api\/commerce\/stores\/([a-z0-9][a-z0-9_-]{1,39})\/research$/);
    if (storeResearch && req.method === 'POST') {
      try {
        json(res, 200, await commerce.researchStore(storeResearch[1], await bodyJson(req)));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    const storeCart = path.match(/^\/api\/commerce\/([0-9a-f-]{36})\/(proshop-cart|cart)$/);
    if (storeCart && req.method === 'POST') {
      try {
        const result = storeCart[2] === 'proshop-cart'
          ? await commerce.prepareProshop(storeCart[1], await bodyJson(req))
          : await commerce.prepareStoreCart(storeCart[1], await bodyJson(req));
        json(res, 200, result);
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    const proshopGuest = path.match(/^\/api\/commerce\/([0-9a-f-]{36})\/proshop-guest\/(preview|submit|cancel)$/);
    if (proshopGuest && req.method === 'POST') {
      try {
        const actions = {
          preview: 'previewProshopGuest',
          submit: 'submitProshopGuest',
          cancel: 'cancelProshopGuest',
        };
        json(res, 200, await commerce[actions[proshopGuest[2]]](proshopGuest[1], await bodyJson(req)));
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    if (path === '/api/commerce/read' && req.method === 'POST') {
      try {
        const reader = getCommerceBrowser();
        if (!reader) {
          throw new Error(
            'Den særskilte isolerede OpenClaw-browser er ikke konfigureret. Offentlig research er fortsat tilgængelig gennem eksisterende funktioner.'
          );
        }
        const input = await bodyJson(req);
        json(res, 200, await reader.read(input.url, input.store));
      } catch {
        json(res, 400, {
          error: 'Produktlæsningen kunne ikke udføres sikkert. Ingen fallback, bestilling eller betaling er udført.',
        });
      }
      return true;
    }

    if (path === '/api/master-data') {
      if (req.method === 'GET') {
        json(res, 200, { masterData: getMasterData() });
        return true;
      }
      if (req.method === 'POST') {
        try {
          json(res, 200, { masterData: await saveMasterData(await bodyJson(req)) });
        } catch (error) {
          json(res, error.status || 400, { error: error.message });
        }
        return true;
      }
    }

    return false;
  };
}

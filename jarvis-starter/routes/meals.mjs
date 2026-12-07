import { createHash, randomUUID } from 'node:crypto';

export function createMealsRoutes({
  json,
  bodyJson,
  bodyText,
  meals,
  createMealPlan,
  shopping,
  recipes,
  planningTools,
  handlePlanningTool,
  invokeToolWithJournal,
  googleCalendar,
  nemlig,
  nemligClickIntents,
  groceryMcp,
  organizer = null,
  providerControl,
  tokenDigest,
}) {
  return async function handleMealsRoutes(req, res, path) {
    if (groceryMcp && path.startsWith('/api/grocery/')) {
      const params = new URL(req.url, 'http://localhost').searchParams;
      if (req.method === 'GET' && path === '/api/grocery/status') {
        json(res, 200, groceryMcp.status());
        return true;
      }
      if (req.method === 'GET' && path === '/api/grocery/offers') {
        try {
          json(res, 200, await groceryMcp.offers({
            store: params.get('store') || 'nemlig',
            query: params.get('q') || '',
            limit: params.has('limit') ? Number(params.get('limit')) : 15,
          }));
        } catch (error) {
          json(res, 400, { error: error.message });
        }
        return true;
      }
      if (req.method === 'GET' && path === '/api/grocery/search') {
        try {
          json(res, 200, await groceryMcp.search({
            store: params.get('store') || 'nemlig',
            query: params.get('q') || '',
            limit: params.has('limit') ? Number(params.get('limit')) : 10,
          }));
        } catch (error) {
          json(res, 400, { error: error.message });
        }
        return true;
      }
      if (req.method === 'GET' && path === '/api/grocery/slots') {
        try {
          json(res, 200, await groceryMcp.deliverySlots({
            store: params.get('store') || 'nemlig',
            date: params.get('date') || '',
          }));
        } catch (error) {
          json(res, 400, { error: error.message });
        }
        return true;
      }
      if (req.method === 'POST' && path === '/api/grocery/compare') {
        try {
          json(res, 200, await groceryMcp.compareBasket(await bodyJson(req)));
        } catch (error) {
          json(res, 400, { error: error.message });
        }
        return true;
      }
      if (req.method === 'POST' && path === '/api/grocery/compare-meal-plan') {
        try {
          json(res, 200, await groceryMcp.compareMealPlan(await bodyJson(req).catch(() => ({}))));
        } catch (error) {
          json(res, 400, { error: error.message });
        }
        return true;
      }
      if (req.method === 'POST' && path === '/api/grocery/propose') {
        try {
          json(res, 201, { proposal: await groceryMcp.propose(await bodyJson(req)) });
        } catch (error) {
          json(res, 400, { error: error.message });
        }
        return true;
      }
      const approveMatch = req.method === 'POST' && path.match(/^\/api\/grocery\/proposals\/([0-9a-f-]{36})\/approve$/);
      if (approveMatch) {
        try {
          const input = await bodyJson(req);
          json(res, 200, { proposal: await groceryMcp.approve(approveMatch[1], input.approvedByOwner === true, input.expectedRevision ?? null) });
        } catch (error) {
          json(res, 409, { error: error.message });
        }
        return true;
      }
      const declineMatch = req.method === 'POST' && path.match(/^\/api\/grocery\/proposals\/([0-9a-f-]{36})\/decline$/);
      if (declineMatch) {
        try {
          json(res, 200, { proposal: await groceryMcp.decline(declineMatch[1]) });
        } catch (error) {
          json(res, 409, { error: error.message });
        }
        return true;
      }
    }
    if (req.method === 'GET' && path === '/api/meals') {
      json(res, 200, {
        profile: meals.profile(),
        plans: meals.plans(),
        household: meals.household(),
        recipes: meals.recipes(),
        inventory: meals.inventory(),
      });
      return true;
    }
    if (req.method === 'GET' && path === '/api/meals/inventory') {
      json(res, 200, { inventory: meals.inventory() });
      return true;
    }
    if (req.method === 'PUT' && path === '/api/meals/inventory') {
      try {
        json(res, 200, { inventory: await meals.setInventory(await bodyJson(req)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }
    if (req.method === 'PUT' && path === '/api/meals/profile') {
      try {
        json(res, 200, { profile: await meals.setProfile(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'DELETE' && path === '/api/meals/profile') {
      json(res, 200, { profile: await meals.resetProfile() });
      return true;
    }
    if (req.method === 'POST' && path === '/api/meals/plans') {
      try {
        json(res, 201, { plan: await createMealPlan(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'PUT' && path === '/api/meals/household') {
      try {
        json(res, 200, { household: await meals.setHousehold(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    const householdDay = path.match(/^\/api\/meals\/household\/days\/(\d{4}-\d{2}-\d{2})$/);
    if (householdDay && ['PUT', 'DELETE'].includes(req.method)) {
      try {
        const household = req.method === 'PUT'
          ? await meals.setDay(householdDay[1], await bodyJson(req))
          : await meals.removeDay(householdDay[1], JSON.parse((await bodyText(req)) || '{}'));
        json(res, 200, { household });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    const mealPlan = path.match(/^\/api\/meals\/plans\/([0-9a-f-]{36})$/);
    if (mealPlan && ['GET', 'PUT'].includes(req.method)) {
      try {
        const plan = req.method === 'GET'
          ? meals.getPlan(mealPlan[1])
          : await meals.updatePlan(mealPlan[1], await bodyJson(req, 128_000));
        json(res, 200, { plan });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    const mealOutcome = path.match(/^\/api\/meals\/plans\/([0-9a-f-]{36})\/outcome$/);
    if (mealOutcome && req.method === 'POST') {
      try {
        json(res, 200, { plan: await meals.recordOutcome(mealOutcome[1], await bodyJson(req)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    const regeneratePlan = path.match(/^\/api\/meals\/plans\/([0-9a-f-]{36})\/regenerate$/);
    if (regeneratePlan && req.method === 'POST') {
      try {
        json(res, 200, { plan: await meals.regenerateUnlocked(regeneratePlan[1], await bodyJson(req)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    const leftoverPlan = path.match(/^\/api\/meals\/plans\/([0-9a-f-]{36})\/leftovers$/);
    if (leftoverPlan && req.method === 'POST') {
      try {
        json(res, 200, { plan: await meals.setPlannedLeftovers(leftoverPlan[1], await bodyJson(req)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    const swapPlan = path.match(/^\/api\/meals\/plans\/([0-9a-f-]{36})\/swap$/);
    if (swapPlan && req.method === 'POST') {
      try {
        json(res, 200, { plan: await meals.swapDishes(swapPlan[1], await bodyJson(req)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    const planList = path.match(/^\/api\/meals\/plans\/([0-9a-f-]{36})\/shopping-list$/);
    if (planList && ['POST', 'PUT'].includes(req.method)) {
      try {
        const input = await bodyJson(req, 64_000);
        const plan = req.method === 'POST'
          ? await meals.buildShoppingList(planList[1], input)
          : await meals.editShoppingList(planList[1], input);
        json(res, 200, { plan });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/meals/shopping-list/append') {
      try {
        const input = await bodyJson(req, 16_000);
        const name = String(input?.name || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120);
        if (!name) { json(res, 400, { error: 'Angiv et varenavn.' }); return true; }
        const quantity = Math.max(1, Math.min(99, Number(input?.quantity) || 1));
        const unit = String(input?.unit || 'stk').trim().slice(0, 24) || 'stk';
        const note = String(input?.note || '').trim().slice(0, 160);
        const allPlans = (meals.listPlans?.() || []).filter(p => !p.archived);
        const readyPlan = allPlans.find(p => p.isActive && p.status === 'shopping_ready' && p.shoppingGeneratedAt && !p.householdStale && !p.profileStale && !p.recipeStale)
          || allPlans.find(p => p.status === 'shopping_ready' && p.shoppingGeneratedAt && !p.householdStale && !p.profileStale && !p.recipeStale);
        if (readyPlan) {
          const existing = (readyPlan.shoppingList || []).find(i => String(i.name || '').toLowerCase() === name.toLowerCase() && String(i.unit || 'stk').toLowerCase() === unit.toLowerCase());
          const nextQty = (Number(existing?.quantity) || 0) + quantity;
          const updatedPlan = await meals.editShoppingList(readyPlan.id, {
            expectedRevision: readyPlan.revision,
            items: [{ name, quantity: nextQty, unit }],
          });
          json(res, 200, { ok: true, target: 'meal_plan', itemName: name, plan: updatedPlan });
          return true;
        }
        if (organizer) {
          let list = organizer.list().find(c => c.type === 'shopping');
          if (!list) list = await organizer.create({ title: 'Indkøbsliste', type: 'shopping' });
          const text = quantity > 1 ? `${name} (${quantity} ${unit})` : name;
          const item = await organizer.addItem(list.id, { text, notes: note });
          json(res, 200, { ok: true, target: 'organizer', itemName: name, collectionId: list.id, item });
          return true;
        }
        json(res, 409, { error: 'Ingen aktiv indkøbsliste tilgængelig.' });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    const planDraft = path.match(/^\/api\/meals\/plans\/([0-9a-f-]{36})\/nemlig-draft$/);
    if (planDraft && req.method === 'POST') {
      try {
        json(res, 201, { draft: await shopping.create(planDraft[1]) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    if (path === '/api/shopping-drafts' && req.method === 'GET') {
      json(res, 200, { drafts: shopping.list() });
      return true;
    }
    const shoppingDraft = path.match(/^\/api\/shopping-drafts\/([0-9a-f-]{36})$/);
    if (shoppingDraft && req.method === 'PUT') {
      try {
        json(res, 200, {
          draft: await shopping.update(shoppingDraft[1], await bodyJson(req, 64_000), { reviewedByOwner: true }),
        });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }
    const proposeDraft = path.match(/^\/api\/shopping-drafts\/([0-9a-f-]{36})\/propose$/);
    if (proposeDraft && req.method === 'POST') {
      try {
        json(res, 201, { proposal: await shopping.propose(proposeDraft[1], await bodyJson(req)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    if (path === '/api/recipes' && req.method === 'GET') {
      json(res, 200, { recipes: recipes.list() });
      return true;
    }
    if (path === '/api/recipes' && req.method === 'POST') {
      try {
        const input = await bodyJson(req, 32_000);
        json(res, 201, {
          recipe: await recipes.capture({ text: input.text, urls: input.urls, source: { channel: 'web' } }),
        });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const recipeItem = path.match(/^\/api\/recipes\/([0-9a-f-]{36})$/);
    if (recipeItem && req.method === 'GET') {
      try {
        const recipe = recipes.list().find(item => item.id === recipeItem[1]);
        if (!recipe) throw new Error('Opskriften findes ikke.');
        json(res, 200, { recipe });
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }
    const recipeInstructions = path.match(/^\/api\/recipes\/([0-9a-f-]{36})\/instructions$/);
    if (recipeInstructions && req.method === 'GET') {
      try {
        json(res, 200, { instructions: recipes.instructions(recipeInstructions[1]) });
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }
    if (recipeItem && req.method === 'PUT') {
      try {
        json(res, 200, { recipe: await recipes.update(recipeItem[1], await bodyJson(req, 64_000)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }
    const recipeArchive = path.match(/^\/api\/recipes\/([0-9a-f-]{36})\/archive$/);
    if (recipeArchive && req.method === 'POST') {
      try {
        json(res, 200, { recipe: await recipes.archive(recipeArchive[1]) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }
    const recipeResume = path.match(/^\/api\/recipes\/([0-9a-f-]{36})\/resume$/);
    if (recipeResume && req.method === 'POST') {
      try {
        json(res, 200, { recipe: await recipes.resume(recipeResume[1], await bodyJson(req)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }
    const recipeMedia = path.match(/^\/api\/recipes\/([0-9a-f-]{36})\/media\/([0-9a-f-]{36})$/);
    if (recipeMedia && req.method === 'GET') {
      try {
        const media = await recipes.media(recipeMedia[1], recipeMedia[2]);
        json(res, 200, {
          dataUrl: `data:${media.contentType};base64,${media.buffer.toString('base64')}`,
          filename: media.filename,
        });
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }

    if (path === '/api/planning/tool' && req.method === 'POST') {
      try {
        const input = await bodyJson(req, 128_000);
        if (!planningTools.some(tool => tool.name === input.name)) {
          throw new Error('Planlægningsværktøjet er ikke tilladt.');
        }
        json(
          res,
          200,
          await invokeToolWithJournal({ name: input.name, call_id: randomUUID() }, input.args || {}, handlePlanningTool, 'voice')
        );
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/google/calendar/status') {
      json(res, 200, googleCalendar.status());
      return true;
    }
    if (req.method === 'GET' && path === '/api/google/calendar/cache') {
      try {
        const query = new URL(req.url, 'http://localhost').searchParams;
        const input = Object.fromEntries(
          ['start', 'end', 'startDate'].filter(key => query.has(key)).map(key => [key, query.get(key)])
        );
        if (query.has('days')) input.days = Number(query.get('days'));
        json(res, 200, googleCalendar.cached(input));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/google/calendar/select') {
      try {
        const input = await bodyJson(req);
        json(res, 200, await googleCalendar.selectCalendar(input.calendarId));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/google/calendar/connect') {
      try {
        json(res, 200, { url: googleCalendar.begin() });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }
    if (req.method === 'GET' && path === '/api/google/calendar/events') {
      try {
        const days = Number(new URL(req.url, 'http://localhost').searchParams.get('days') || 7);
        json(res, 200, { events: await googleCalendar.upcoming(days) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/google/calendar/disconnect') {
      json(res, 200, await googleCalendar.disconnect());
      return true;
    }

    if (req.method === 'GET' && path === '/api/nemlig/status') {
      json(res, 200, nemlig.status());
      return true;
    }
    if (req.method === 'POST' && path === '/api/nemlig/search') {
      try {
        const input = await bodyJson(req);
        json(res, 200, { products: await nemlig.search(input.query, input.limit) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'GET' && path === '/api/nemlig/basket') {
      try {
        json(res, 200, { basket: await nemlig.basket() });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/nemlig/proposals') {
      try {
        const input = await bodyJson(req);
        json(res, 201, { proposal: await nemlig.propose(input.items) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const basketRevision = path.match(/^\/api\/nemlig\/proposals\/([0-9a-f-]{36})$/);
    if (basketRevision && req.method === 'PUT') {
      try {
        json(res, 200, { proposal: await nemlig.revise(basketRevision[1], await bodyJson(req)) });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }
    const basketIntent = path.match(/^\/api\/nemlig\/proposals\/([0-9a-f-]{36})\/transfer-intent$/);
    if (basketIntent && req.method === 'POST') {
      try {
        const input = await bodyJson(req);
        providerControl.assertAllowed();
        const proposal = nemlig.pending(basketIntent[1], input.expectedRevision);
        // Bound retained only in process memory; restart invalidates it.
        const intentToken = randomUUID();
        nemligClickIntents.set(intentToken, {
          owner: tokenDigest.toString('hex'),
          scope: providerControl.current(),
          action: 'nemlig-transfer',
          id: proposal.id,
          revision: proposal.revision || 1,
          contentHash: createHash('sha256').update(JSON.stringify(proposal.additions)).digest('hex'),
          expires: Date.now() + 60_000,
        });
        if (nemligClickIntents.size > 100) nemligClickIntents.clear();
        json(res, 200, { intentToken, proposalId: proposal.id, revision: proposal.revision || 1 });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }
    const basketApproval = path.match(/^\/api\/nemlig\/proposals\/([0-9a-f-]{36})\/(approve|decline)$/);
    if (req.method === 'POST' && basketApproval) {
      try {
        const input = basketApproval[2] === 'approve' ? await bodyJson(req) : {};
        if (basketApproval[2] === 'approve') {
          const intent = nemligClickIntents.get(input.intentToken);
          nemligClickIntents.delete(input.intentToken); // Consume even if validation/write fails.
          if (intent) providerControl.assertAllowed(intent.scope);
          const proposal = nemlig.pending(basketApproval[1], input.expectedRevision);
          const actualHash = createHash('sha256').update(JSON.stringify(proposal.additions)).digest('hex');
          if (
            !intent ||
            intent.owner !== tokenDigest.toString('hex') ||
            intent.action !== 'nemlig-transfer' ||
            intent.id !== proposal.id ||
            intent.revision !== (proposal.revision || 1) ||
            intent.contentHash !== actualHash ||
            intent.expires <= Date.now() ||
            input.approved !== true
          ) {
            throw new Error('Overførsel kræver et aktuelt ejerklik på netop dette gennemgåede kurvforslag.');
          }
        }
        const result = basketApproval[2] === 'approve'
          ? await nemlig.approve(basketApproval[1], true, input.expectedRevision)
          : await nemlig.decline(basketApproval[1]);
        json(res, 200, { proposal: result });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    return false;
  };
}

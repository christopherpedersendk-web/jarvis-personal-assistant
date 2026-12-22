import { createHash } from 'node:crypto';

export function conflict() {
  return Object.assign(new Error('Planen er stoppet eller ændret. Hent et nyt forslag.'), { status: 409 });
}

// Read only. Use the same reservations, expiry and manual choices as the list editor.
export function previewMealReview(meals, control, planId) {
  if (typeof planId !== 'string' || !planId || planId.length > 100) {
    throw Object.assign(new Error('Vælg en gemt madplan.'), { status: 400 });
  }
  if (control.isStopped()) throw conflict();
  const generation = control.current().generation;
  if (generation !== control.settings().generation) throw conflict();
  let plan;
  try { plan = meals.getPlan(planId); }
  catch { throw conflict(); }
  if (plan.householdStale || plan.profileStale || plan.recipeStale) throw conflict();
  try {
    meals.assertRecipeSources(plan.dishes);
    meals.assertShoppingReviewed(plan);
  } catch { throw conflict(); }
  const dishes = plan.dishes.filter(d => !d.skip).map(({ date, title, servings }) => ({ date, title, servings }));
  if (!dishes.length) throw conflict();
  const { configured, revision } = meals.inventory();
  const requirements = meals.shoppingRequirements(plan);
  const items = rows => rows.map(({ name, quantity, unit }) => ({ name, quantity, unit }));
  const preview = {
    planId, planRevision: plan.revision, generation, dishes,
    inventory: { source: configured ? 'inventory' : 'profile', revision, requirements },
    missing: items(requirements.filter(item => item.quantity > 0)),
    shoppingList: items(meals.shoppingProjection(plan).shoppingList),
  };
  return { ...preview, basis: createHash('sha256').update(JSON.stringify(preview)).digest('hex') };
}

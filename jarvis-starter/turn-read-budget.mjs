// Canonical keys are turn-local only. They are never persisted or logged.
const boundedReads = new Set([
  'get_home_network_health', 'get_next_departures', 'get_energy_and_weather',
  'get_elspot_windows', 'list_grocery_offers', 'get_delivery_slots',
  'get_household_calendar', 'list_google_calendar_events', 'search_web',
]);
const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort()
    .map(key => [key, canonical(value[key])])) : value;

export function createTurnReadBudget({limit=12}={}) {
  const seen = new Set();
  let attempts = 0;
  return {admit(name,args) {
    if (!boundedReads.has(name)) return;
    if (attempts >= limit) throw Object.assign(new Error('Grænsen for opslag i denne besked er nået.'), {noActionTaken:true});
    const key = name + ':' + JSON.stringify(canonical(args));
    if (seen.has(key)) throw Object.assign(new Error('Samme opslag er allerede forsøgt. Brug resultatet, eller forklar hvad der mangler.'), {noActionTaken:true});
    seen.add(key);
    attempts++;
  }};
}

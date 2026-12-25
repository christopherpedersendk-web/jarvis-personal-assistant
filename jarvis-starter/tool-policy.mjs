// Shared server policy. Capability grants cannot be supplied by a model or website.
const deferred = new Set(['list_hue_devices','set_hue_light','activate_hue_scene','sonos_control','develop_code_project']);
export function assertToolPolicy(name) {
  if(deferred.has(name)) throw Object.assign(new Error(name === 'develop_code_project'
    ? 'Kodeændringer kræver særskilt gennemgang i Projekter. Ingen ændring udført.'
    : 'Smart Home afventer den lokale netværksagent. Ingen enhed er kontaktet.'),
    {code:'CAPABILITY_DEFERRED',noActionTaken:true});
}
export function availableAssistantTools(tools) { return tools.filter(tool=>!deferred.has(tool.name)); }
export function deferredHomeRoute(path) {
 return /^\/api\/smart-home\/(?:hue\/(?:pair|resources|control|scene)|sonos\/(?:connect|groups|action))$/.test(path);
}

// A strict mailbox must stay isolated even when the owner enables cloud web chat.
// Review new sources before adding them. Mail, archives, combined knowledge,
// arbitrary MCP/agent dispatch and mail-derived reviews never enter this set.
const mailIsolatedTools = new Set([
  'list_openclaw_skills', 'run_openclaw_skill', 'search_web', 'propose_browser_read',
  'discover_capabilities', 'get_next_departures', 'get_energy_and_weather', 'get_elspot_windows',
  'get_maps_link', 'get_home_network_health', 'control_home_device',
  'list_grocery_offers', 'query_handle_mcp', 'compare_grocery_basket', 'get_delivery_slots',
  'compare_meal_plan_groceries', 'propose_grocery_cart', 'watch_product_price',
  'list_price_watches', 'remove_price_watch', 'search_nemlig_products',
  'get_nemlig_product_details', 'get_nemlig_basket', 'propose_nemlig_basket',
  'get_household_day', 'get_household_calendar', 'update_household_defaults', 'update_household_day',
  'get_meal_profile', 'update_meal_profile', 'list_meal_plans', 'create_meal_plan',
  'list_recipes', 'get_recipe', 'get_recipe_instructions', 'save_recipe', 'get_meal_plan',
  'edit_meal_plan', 'record_meal_outcome', 'build_meal_shopping_list', 'edit_meal_shopping_list',
  'list_shopping_drafts', 'get_shopping_draft', 'create_shopping_draft', 'edit_shopping_draft',
  'propose_shopping_draft', 'list_google_calendar_events', 'propose_calendar_event',
  'list_collections', 'get_collection', 'search_collection_items', 'create_collection',
  'add_collection_item', 'update_collection_item', 'remove_collection_item',
  'list_personal_tasks', 'create_personal_task', 'update_personal_task', 'complete_personal_task',
  'list_briefing_topics', 'subscribe_briefing_topic', 'remove_briefing_topic',
  'get_morning_briefing_status', 'configure_morning_briefing', 'quick_capture_notes',
  'get_gift_plan', 'prepare_gift_purchase', 'get_security_posture',
]);
export function allowedWithLocalMail(name) {
  return mailIsolatedTools.has(name) && !deferred.has(name);
}

// Extracted tool dispatch helpers for ASTINUS server.mjs (v9.0.0 modularization).
// Zero runtime npm dependencies.

export function createOrganizerToolHandler({ knowledge, organizer, reminders, logError }) {
  return async function handleOrganizerTool(name, args) {
    switch (name) {
      case 'search_personal_knowledge': return await knowledge.retrieve(args.query, { limit: 8 });
      case 'get_household_day': return { recorded: knowledge.householdDay(args.date), effective: knowledge.effectiveHouseholdDay(args.date) };
      case 'list_collections': return { collections: organizer.summary() };
      case 'get_collection': return { collection: organizer.findCollection(args.collectionId) };
      case 'search_collection_items': return { matches: organizer.search(args.query) };
      case 'create_collection': return { collection: await organizer.create(args) };
      case 'add_collection_item': {
        const item = await organizer.addItem(args.collectionId, args);
        reminders.tick().catch(error => logError('Påmindelsesfejl:', error));
        return { item };
      }
      case 'update_collection_item': return { item: await organizer.updateItem(args.collectionId, args.itemId, args) };
      case 'remove_collection_item': return await organizer.removeItem(args.collectionId, args.itemId);
      default: throw new Error('Ukendt organiseringsværktøj.');
    }
  };
}

export function createVoiceExtraToolHandler({ taskEngine, handlePlanningTool, secretary, projectAgent }) {
  return async function handleVoiceExtraTool(name, args) {
    switch (name) {
      case 'create_research_task': return { task: await taskEngine.create({ ...args, activation: 'paused' }) };
      case 'list_research_tasks': return { tasks: taskEngine.list().slice(0, 15) };
      case 'remember_preference': return handlePlanningTool('remember_personal_fact', args);
      case 'prepare_action': return { action: await secretary.proposeAction(args) };
      case 'create_code_project': return { project: await projectAgent.create(args) };
      case 'list_code_projects': return { projects: projectAgent.list() };
      case 'develop_code_project': throw Object.assign(new Error('Kodeændringer kræver særskilt gennemgang i Projekter. Ingen ændring udført.'), { noActionTaken: true });
      default: throw Object.assign(new Error('Ukendt stemmeværktøj.'), { noActionTaken: true });
    }
  };
}

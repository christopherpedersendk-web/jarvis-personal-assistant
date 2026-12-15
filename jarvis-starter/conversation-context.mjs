// Old web turns are owner-authenticated. Old Discord turns have no DM provenance.
export function conversationHistory(history, scope, options = {}) {
  const includePrivate = typeof options === 'boolean' ? options : Boolean(options?.includePrivate);
  return history.filter(item => {
    const channel = item.channel || 'text';
    const itemScope = item.conversationScope || (channel === 'text' ? 'owner' : channel);
    if (!includePrivate && item.privateLocal) return false;
    return !item.untrustedResearch && itemScope === scope;
  }).slice(-24).map(({ role, text }) => ({ role, content: text }));
}

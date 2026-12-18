export async function deliverBriefing(briefing, { push, discord, inbox }) {
  const { title, text, sections } = briefing;
  const body = sections.map(s => s.title + ': ' + s.summary).join(' · ').slice(0, 220);
  const attempt = async (send, interpret, external = false) => {
    if (!send) return 'disabled';
    try { return interpret(await send()); }
    catch (error) { return error?.unknownOutcome || external ? 'unknown' : 'failed'; }
  };
  let retried = false;
  function pushStatus(result) {
    retried = result.retried === true;
    if (result.sent > 0) return result.failed ? 'partial' : 'accepted';
    if (result.uncertain) return 'unknown';
    if (result.cancelled) return 'cancelled';
    if (result.pruned) return 'expired';
    if (result.limited) return 'limited';
    return result.failed ? 'failed' : 'unavailable';
  }
  const [webPush, directMessage, saved] = await Promise.all([
    attempt(push && (() => push({ title, body, url: '/?view=home' })), pushStatus, true),
    attempt(discord && (() => discord(title + '\n' + text.slice(0, 1700))), ok => ok === true ? 'accepted' : 'unavailable', true),
    attempt(inbox && (() => inbox({ title, kind: 'daily-briefing', text })), () => 'saved'),
  ]);
  return { webPush, discord: directMessage, inbox: saved, ...(retried ? { pushRetried: true } : {}) };
}

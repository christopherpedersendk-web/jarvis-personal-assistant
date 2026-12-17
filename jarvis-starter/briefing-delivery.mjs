export async function deliverBriefing(briefing, { push, discord, inbox }) {
  const { title, text, sections } = briefing;
  const body = sections.map(s => s.title + ': ' + s.summary).join(' · ').slice(0, 220);
  const attempt = async (send, interpret) => {
    if (!send) return 'disabled';
    try { return interpret(await send()); }
    catch (error) { return error?.unknownOutcome ? 'unknown' : 'failed'; }
  };
  const [webPush, directMessage, saved] = await Promise.all([
    attempt(push && (() => push({ title, body, url: '/?view=home' })), result =>
      result.sent > 0 ? (result.failed ? 'partial' : 'accepted') : result.failed ? 'failed' : 'unavailable'),
    attempt(discord && (() => discord(title + '\n' + text.slice(0, 1700))), ok => ok === true ? 'accepted' : 'unavailable'),
    attempt(inbox && (() => inbox({ title, kind: 'daily-briefing', text })), () => 'saved'),
  ]);
  return { webPush, discord: directMessage, inbox: saved };
}

import { createHash, randomUUID } from 'node:crypto';

// Keep only the evidence fingerprint and the owner's temporary decision.
export function recommendation(id, evidence, expiresAt) {
  const basis = createHash('sha256').update(JSON.stringify([id, evidence])).digest('hex');
  return { id, basis, expiresAt: new Date(expiresAt).toISOString() };
}

function active(state, now) {
  return (Array.isArray(state.recommendationControls) ? state.recommendationControls : [])
    .filter(x => x && ['snooze', 'dismiss'].includes(x.action) && Date.parse(x.until) > now.getTime());
}

export function visibleRecommendation(state, control, now, hidden, title) {
  const match = active(state, now).find(row => row.basis === control.basis);
  if (!match) return true;
  hidden.push({ ...control, title, action: match.action, until: match.until, decisionId: match.decisionId });
  return false;
}

export function changeRecommendation({ state, transact, save, project, now = () => new Date() }, input) {
  if (!['snooze', 'dismiss', 'undo'].includes(input?.action) || typeof input.id !== 'string' ||
      typeof input.basis !== 'string') throw Object.assign(new Error('Ugyldigt valg.'), { status: 400 });
  return transact(['recommendationControls'], async () => {
    const clock = now();
    const { priorities, hiddenRecommendations } = project(clock);
    const undo = input.action === 'undo';
    const control = undo
      ? hiddenRecommendations.find(row => row.decisionId === input.decisionId && row.id === input.id)
      : priorities.find(row => row.id === input.id)?.recommendation;
    if (!control || control.basis !== input.basis || !(Date.parse(control.expiresAt) > clock.getTime())) {
      throw Object.assign(new Error('Forslaget er ændret eller udløbet. Hent listen igen.'), { status: 409 });
    }
    const records = active(state, clock).filter(x => x.id !== input.id);
    if (!undo) {
      const until = input.action === 'snooze'
        ? new Date(Math.min(clock.getTime() + 3600000, Date.parse(control.expiresAt))).toISOString()
        : control.expiresAt;
      records.unshift({ id: input.id, basis: control.basis, decisionId: randomUUID(), action: input.action, until });
    }
    state.recommendationControls = records.slice(0, 100);
    await save();
    return { ok: true };
  });
}

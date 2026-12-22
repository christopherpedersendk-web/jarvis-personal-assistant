import { randomUUID } from 'node:crypto';

const channels = ['webPush', 'discord', 'inbox'];
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen' });

export function createBriefingAttempts({ state, transact, save, now = () => new Date() }) {
  const update = operation => transact(['briefingHistory'], async () => {
    const changed = operation();
    if (changed) await save();
    return changed;
  });
  const pending = row => row.status === 'in_progress';
  const byId = id => state.briefingHistory?.find(row => row.id === id && pending(row));
  return {
    // Store the window reservation and the attempt in one durable mutation.
    start({ mode, source, dateKey, discord, reserve }) {
      return transact(['dailyBriefingSchedule', 'briefingHistory'], async () => {
        if (reserve && !reserve()) return false;
        const clock = now();
        const history = state.briefingHistory || [];
        const id = randomUUID();
        const record = { id, source, mode, at: clock.toISOString(), status: 'in_progress',
          windowKey: (dateKey || day.format(clock)) + ':' + mode,
          delivery: { webPush: 'pending', discord: discord ? 'pending' : 'disabled', inbox: 'pending' } };
        // Never evict an in-flight attempt to make room for an unrelated manual send.
        const retained = history.slice();
        while (retained.length >= 60) {
          const index = retained.findLastIndex(row => !pending(row));
          if (index < 0) throw new Error('For mange samtidige leveringer.');
          retained.splice(index, 1);
        }
        state.briefingHistory = [record, ...retained];
        await save();
        return id;
      });
    },
    observe(id, channel, result) {
      return update(() => {
        const row = byId(id);
        if (!row || !channels.includes(channel) || row.delivery[channel] !== 'pending') return false;
        row.delivery[channel] = result;
        return true;
      });
    },
    finish(id, delivery) {
      return update(() => {
        const row = byId(id);
        if (!row) return false;
        Object.assign(row, { status: 'completed', delivery: { ...delivery }, finishedAt: now().toISOString() });
        return true;
      });
    },
    recover() {
      return update(() => {
        const rows = (state.briefingHistory || []).filter(pending);
        for (const row of rows) {
          row.status = 'interrupted';
          row.interruptedByRestart = true;
          for (const key of channels) if (row.delivery[key] === 'pending') row.delivery[key] = 'unknown';
        }
        return rows.length > 0;
      });
    },
  };
}

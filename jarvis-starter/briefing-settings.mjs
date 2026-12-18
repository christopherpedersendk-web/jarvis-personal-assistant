const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const valid = value => typeof value === 'string' && clock.test(value);

export function readSchedule(state, env = process.env) {
  const saved = state.dailyBriefingPreferences;
  return {
    enabled: saved?.enabled ?? (env.ASTINUS_DAILY_BRIEFINGS === 'yes'),
    morningTime: saved?.morningTime ?? (valid(env.ASTINUS_MORNING_TIME) ? env.ASTINUS_MORNING_TIME : '07:15'),
    eveningTime: saved?.eveningTime ?? (valid(env.ASTINUS_EVENING_TIME) ? env.ASTINUS_EVENING_TIME : '20:30'),
    revision: saved?.revision ?? 0,
  };
}

export async function updateSchedule({ state, transact, save }, input) {
  if (typeof input?.enabled !== 'boolean' || !valid(input.morningTime) || !valid(input.eveningTime)
    || input.morningTime >= '12:00' || input.eveningTime < '12:00') {
    throw Object.assign(new Error('Vælg morgen før kl. 12 og aften fra kl. 12.'), { status: 400 });
  }
  return transact(['dailyBriefingPreferences'], async () => {
    const { revision } = readSchedule(state);
    if (input.revision !== revision) {
      throw Object.assign(new Error('Planen er ændret et andet sted. Hent planen igen.'), { status: 409 });
    }
    const { enabled, morningTime, eveningTime } = input;
    state.dailyBriefingPreferences = { enabled, morningTime, eveningTime, revision: revision + 1 };
    await save();
    return readSchedule(state);
  });
}

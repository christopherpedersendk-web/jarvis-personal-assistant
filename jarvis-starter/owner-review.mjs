import { allowNudgeDM } from './pulse-engine.mjs';
import { randomUUID } from 'node:crypto';
import { redactSecrets, rejectSecrets } from './privacy.mjs';

const labels = {
  approval: 'Forslag', grocery: 'Indkøb', email_send: 'Mail', email_sort: 'Mailsortering',
  calendar: 'Kalender', mcp: 'MCP', playbook: 'Playbook', energy: 'Elstyring', development: 'Manuel kodegennemgang',
};
const outcomes = {
  approved_not_executed: 'Godkendt uden udførelse', rejected: 'Afvist', declined: 'Afvist',
  expired: 'Udløbet', executing: 'Under behandling', applying: 'Kurven opdateres',
  failed: 'Fejl – kontrollér udfald', partial: 'Kontrollér kurven', unknown: 'Ukendt udfald – kontrollér først',
  completed_partial: 'Delvist udført', completed: 'Udført', sent: 'Sendt', created: 'Oprettet',
  approved: 'Godkendt', executed: 'Anmodning accepteret', superseded: 'Erstattet', undone: 'Fortrudt', undoing: 'Fortrydes',
};

// Read the same durable records that authorise each operation. Never copy payloads into a second journal.
export function decisionFeed(state, now = Date.now()) {
  const sources = {
    development: (state.selfDevelopmentJobs || []).filter(row => row.engine !== 'codex-app-server' &&
      ['pending', 'ready', 'draft_pr'].includes(row.status)),
    approval: state.approvals, grocery: state.groceryProposals, email_send: state.emailAssistant?.drafts,
    email_sort: state.emailAssistant?.sortBatches, calendar: state.calendarProposals,
    mcp: state.mcpRegistry?.approvals, playbook: state.playbookDrafts, energy: state.elspotProposals,
  };
  const pending = [], receipts = [];
  for (const [kind, records] of Object.entries(sources)) {
    for (const item of Array.isArray(records) ? records : []) {
      if (!item?.id) continue;
      const open = kind === 'development' || item.status === 'pending' || (kind === 'playbook' && item.status === 'draft');
      const timed = item.expiresAt != null || !['approval', 'playbook', 'development'].includes(kind);
      const expired = open && (item.expired || (timed && !(Date.parse(item.expiresAt) > now)));
      const status = expired ? 'expired' : open ? 'pending' : item.status;
      if (status !== 'pending' && !Object.hasOwn(outcomes, status)) continue;
      const channel = ['web', 'discord', 'automatic'].includes(item.decisionChannel) ? item.decisionChannel : null;
      const at = status === 'expired' ? item.expiresAt : item.decidedAt || item.approvedAt || item.declinedAt || item.executedAt;
      const title = kind === 'approval' || kind === 'playbook' ? item.title : kind === 'grocery' ? item.storeLabel : '';
      const result = status === 'pending' ? 'Afventer' : kind === 'grocery' && status === 'completed'
        ? 'Kurv opdateret uden betaling' : outcomes[status];
      const row = {
        id: kind + ':' + item.id, kind, label: labels[kind], title: redactSecrets(String(title || '').slice(0, 100)),
        status, result, channel, at: at || item.createdAt || null, expiresAt: item.expiresAt || null,
      };
      (status === 'pending' ? pending : receipts).push(row);
    }
  }
  receipts.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
  pending.sort((a, b) => (Date.parse(a.expiresAt) || Infinity) - (Date.parse(b.expiresAt) || Infinity));
  return { pending, receipts };
}

const clock = value => new Date(value).toLocaleString('da-DK', {
  timeZone: 'Europe/Copenhagen', dateStyle: 'short', timeStyle: 'short',
});
const ref = row => row.id.slice(0, 8) + '-' + row.revision;

export function createOwnerReview({ state, followUps, secretary, transact, save, canRun, notify, now = () => new Date() }) {
  const current = item => item.status === 'open' && item.reminderEnabled === true &&
    Date.parse(item.nextCheckAt) <= now().getTime() && (!item.remindedFor || Date.parse(item.remindedFor) < Date.parse(item.nextCheckAt)) &&
    (item.source?.kind !== 'personal-task' || state.personalTasks?.some(task =>
      task.id === item.source.id && ['pending', 'in_progress', 'blocked'].includes(task.status)));

  async function tick() {
    if (!canRun() || !state.followUpCases.some(current)) return 0;
    const claimed = await transact(['followUpCases', 'inbox'], async () => {
      if (!canRun()) return [];
      const due = followUps.due().filter(current).slice(0, 10);
      for (const item of due) {
        const row = state.followUpCases.find(r => r.id === item.id);
        row.remindedFor = item.nextCheckAt;
        await secretary.addInbox({ kind: 'commitment', title: 'Opfølgning · ' + item.awaiting,
          text: item.awaiting + '\n' + clock(item.nextCheckAt) + ' · ' + item.stopCondition, taskId: item.id });
      }
      if (due.length) await save();
      return due;
    });
    // The local reminder and its deduplication marker commit together before any optional DM.
    for (const item of claimed) {
      const row = state.followUpCases.find(r => r.id === item.id);
      if (!canRun() || !allowNudgeDM(state, now()) || state.settings?.discordAlertsEnabled !== true || !row?.discordReminder ||
          row.status !== 'open' || row.revision !== item.revision) continue;
      const key = ref(row);
      try {
        await notify('Opfølgning ' + key + ' er klar. Se !opfølg eller brug !opfølg udsæt ' + key +
          ' 24, !opfølg færdig ' + key + ' eller !opfølg afvis ' + key + '.');
      } catch { /* An uncertain DM is never replayed. The inbox entry remains available. */ }
    }
    return claimed.length;
  }

  async function command(message, metadata) {
    if (!/^!(beslutninger|opfølg)(?:\s|$)/iu.test(message)) return null;
    if (metadata?.guildId) return 'Brug en privat besked til ASTINUS for at se eller ændre personlige sager.';
    if (/^!beslutninger/iu.test(message)) {
      const { pending, receipts } = decisionFeed(state, now().getTime());
      return ['Mine beslutninger · ' + pending.length + ' afventer', ...[...pending.slice(0, 5), ...receipts.slice(0, 8)].map(row =>
        row.id + ' · ' + row.label + ' · ' + row.result + (row.channel ? ' · ' + row.channel : '') +
        (row.status === 'pending' ? row.expiresAt ? ' · udløber ' + clock(row.expiresAt) : '' : row.at ? ' · ' + clock(row.at) : ''))].join('\n');
    }
    const input = message.trim().split(/\s+/);
    const verb = input[1]?.toLowerCase();
    const help = 'Brug !opfølg ny 24 Beskrivelse, !opfølg udsæt ID 24, !opfølg færdig ID eller !opfølg afvis ID. Tiden er i timer.';
    const list = followUps.list();
    if (!verb || /^\d+$/.test(verb)) {
      const page = Math.max(1, Math.min(Number(verb || 1), Math.ceil(list.length / 10)));
      return [list.length + ' åbne opfølgninger', ...list.slice((page - 1) * 10, page * 10).map(row =>
      ref(row) + ' · ' + clock(row.nextCheckAt) + ' · ' + redactSecrets(row.awaiting).slice(0, 85) +
      (row.reminderEnabled ? '' : ' · uden påmindelse')), list.length > page * 10 ? 'Næste side · !opfølg ' + (page + 1) : help].join('\n');
    }
    const hours = Number(input[verb === 'ny' ? 2 : 3]);
    if (['ny', 'udsæt'].includes(verb) && (!Number.isInteger(hours) || hours < 1 || hours > 8760)) return help;
    const next = from => new Date(Math.max(now().getTime(), Date.parse(from) || 0) + hours * 3600000).toISOString();
    if (verb === 'ny') {
      const awaiting = input.slice(3).join(' ');
      if (!awaiting || awaiting.length > 500) return help;
      rejectSecrets(awaiting);
      const item = await transact(['followUpCases'], () => followUps.create({
        awaiting, nextCheckAt: next(), source: { kind: 'owner', id: randomUUID() },
        stopCondition: 'Afslut eller afvis', reminderEnabled: true, discordReminder: metadata?.ownerId !== 'web-owner',
      }));
      return 'Oprettet ' + ref(item) + ' · ' + clock(item.nextCheckAt) + '. Discord kræver aktive beskeder.';
    }
    const action = new Map([['udsæt', 'snooze'], ['færdig', 'complete'], ['afvis', 'cancel']]).get(verb);
    if (!action || input.length !== (action === 'snooze' ? 4 : 3)) return help;
    const matches = list.filter(row => ref(row) === input[2]);
    if (matches.length !== 1) return 'Sagen er ændret eller findes ikke. Brug !opfølg for en frisk liste.';
    const [item] = matches;
    const updated = await transact(['followUpCases'], () => followUps.update(item.id, item.revision, action,
      action === 'snooze' ? { nextCheckAt: next(item.nextCheckAt) } : {}));
    return updated.nextCheckAt ? 'Udsat · ' + ref(updated) + ' · ' + clock(updated.nextCheckAt) :
      action === 'complete' ? 'Opfølgningen er afsluttet.' : 'Opfølgningen er afvist.';
  }
  return { command, tick };
}

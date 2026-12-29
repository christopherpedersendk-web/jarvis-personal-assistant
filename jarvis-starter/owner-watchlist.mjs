import {randomUUID} from 'node:crypto';
import {rejectSecrets} from './privacy.mjs';

const fail = (status = 400) => { throw Object.assign(new Error('Ugyldig overvågning.'), {status}); };
const keys = (value, allowed) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k => !allowed.includes(k))) fail();
};
function label(raw) {
  if (typeof raw !== 'string' || /[\p{Cc}\p{Cf}<>]|\d{6}[- ]?\d{4}|https?:\/\//iu.test(raw)) fail();
  const value = raw.normalize('NFKC').trim().replace(/ +/g,' ');
  if (!value || value.length > 100 || /[<>]|\d{6}[- ]?\d{4}|https?:\/\//iu.test(value)) fail();
  try { rejectSecrets(value); } catch { fail(); }
  return value;
}
const names = row => [row.name,...row.aliases].map(s => s.toLocaleLowerCase('da-DK'));

export function portfolio(state) {
  return structuredClone(state.ownerWatchlist ?? {revision:0,items:[]});
}

// Only the authenticated owner route calls this. Never add these records to
// shared context, search terms, logs, household summaries or agent catalogs.
export function previewChange(state, input) {
  const {revision,items} = portfolio(state);
  keys(input, ['expectedRevision','action','confirm',input?.action === 'save' ? 'item' : 'id']);
  if (input.confirm !== undefined && typeof input.confirm !== 'boolean') fail();
  if (input.expectedRevision !== revision) fail(409);
  if (input.action === 'delete') {
    const index = items.findIndex(row => row.id === input.id);
    if (index < 0 || items.some(row => row.clientIds.includes(input.id))) fail(409);
    items.splice(index,1);
  } else if (input.action === 'save') {
    const item = input.item;
    keys(item,['id','name','kind','aliases','clientIds','priority','active']);
    const {id,kind,aliases,clientIds,priority,active} = item;
    if (!['client','company','cloud','software','topic'].includes(kind) ||
        !['normal','high'].includes(priority) || typeof active !== 'boolean' ||
        !Array.isArray(aliases) || aliases.length > 12 || !Array.isArray(clientIds) ||
        clientIds.length > 100 || new Set(clientIds).size !== clientIds.length ||
        (kind === 'client' && clientIds.length) ||
        clientIds.some(key => !items.some(row => row.kind === 'client' && row.id === key))) fail();
    const index = items.findIndex(row => row.id === id);
    if (id !== undefined && (index < 0 || items[index].kind !== kind)) fail(409);
    if (index < 0 && items.length >= 500) fail(409);
    const row = {id:id ?? (input.confirm ? randomUUID() : null),kind,name:label(item.name),
      aliases:aliases.map(label),clientIds:[...clientIds],priority,active};
    const labels = names(row);
    if (new Set(labels).size !== labels.length ||
        items.some(other => other.id !== id && names(other).some(x => labels.includes(x)))) fail(409);
    items[index < 0 ? items.length : index] = row;
  } else fail();
  return input.confirm ? {revision:revision+1,items} : {preview:true,revision,items};
}

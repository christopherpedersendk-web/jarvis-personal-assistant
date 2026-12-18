import { createHash, randomUUID } from 'node:crypto';
import { containsSecret } from './privacy.mjs';

const SLUG_PATTERN = /^[a-z][a-z0-9-]{1,60}$/;
const MAX_PLAYBOOKS = 40;

function cleanText(value, max = 280) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function cleanMarkdown(value, max = 4500) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max);
}

function slugifyName(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .toLocaleLowerCase('da-DK')
    .replace(/æ/g, 'ae')
    .replace(/ø/g, 'oe')
    .replace(/å/g, 'aa')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function hashPlaybook(record) {
  return createHash('sha256')
    .update(JSON.stringify({ name: record.name, version: record.version, triggers: record.triggers, body: record.body }))
    .digest('hex');
}

export function normalizePlaybookDraftsState(raw) {
  return Array.isArray(raw) ? raw.slice(0, MAX_PLAYBOOKS) : [];
}

export class PlaybookDraftsService {
  constructor({ state, save = async () => {}, transact = null, now = () => new Date() } = {}) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.now = now;
  }

  #read() {
    return normalizePlaybookDraftsState(this.state.playbookDrafts);
  }

  async #commit(fn) {
    if (typeof this.transact === 'function') {
      return this.transact(['playbookDrafts'], async () => {
        const next = normalizePlaybookDraftsState(this.state.playbookDrafts);
        const result = fn(next);
        this.state.playbookDrafts = next;
        await this.save();
        return result;
      });
    }
    const next = normalizePlaybookDraftsState(this.state.playbookDrafts);
    const result = fn(next);
    this.state.playbookDrafts = next;
    await this.save();
    return result;
  }

  list({ status = null } = {}) {
    const all = this.#read();
    return structuredClone(status ? all.filter(p => p.status === status) : all);
  }

  async proposeDraft({ name, description, triggers = [], steps = [], body = '', source = 'assistant' } = {}) {
    const slug = slugifyName(name);
    if (!SLUG_PATTERN.test(slug)) {
      throw new Error('Playbook-navn skal give et gyldigt ID (2–60 tegn, bogstaver/tal).');
    }
    const desc = cleanText(description, 240);
    if (desc.length < 4) throw new Error('Playbook kræver en kort beskrivelse (mindst 4 tegn).');

    const cleanTriggers = [...new Set(
      (Array.isArray(triggers) ? triggers : String(triggers || '').split(','))
        .map(t => cleanText(t, 60).toLocaleLowerCase('da-DK'))
        .filter(t => t.length >= 2),
    )].slice(0, 12);
    if (!cleanTriggers.length) {
      throw new Error('Playbook kræver mindst ét dansk nøgleord/trigger.');
    }

    const stepList = Array.isArray(steps)
      ? steps.map(s => cleanText(s, 400)).filter(Boolean).slice(0, 15)
      : [];
    const composedBody = cleanMarkdown(
      body || [
        `# ${cleanText(name, 100)}`,
        desc,
        '',
        '## Trin',
        ...stepList.map((step, i) => `${i + 1}. ${step}`),
      ].join('\n'),
    );
    if (composedBody.length < 15) {
      throw new Error('Playbook kræver konkrete trin eller Markdown-indhold.');
    }
    if (containsSecret(desc) || containsSecret(composedBody)) {
      throw new Error('Gem ikke hemmeligheder eller tokens i playbook-kladder.');
    }

    const ts = this.now().toISOString();
    return this.#commit(list => {
      if (list.length >= MAX_PLAYBOOKS) throw new Error(`Maksimalt ${MAX_PLAYBOOKS} personlige playbooks.`);
      const priorVersions = list.filter(p => p.name === slug).length;
      const version = `1.${priorVersions}.0`;
      const record = {
        id: randomUUID(),
        name: slug,
        title: cleanText(name, 100),
        version,
        description: desc,
        triggers: cleanTriggers,
        body: composedBody,
        permissions: 'existing-authorized-tools-only',
        status: 'draft', // NEVER active until owner explicitly approves
        source: cleanText(source, 40) || 'assistant',
        createdAt: ts,
        updatedAt: ts,
        approvedAt: null,
      };
      record.contentHash = hashPlaybook(record);
      list.push(record);
      return structuredClone(record);
    });
  }

  async reject(id, channel = 'web') {
    return this.#commit(list => {
      const row = list.find(item => item.id === id);
      if (row?.status !== 'draft') throw Object.assign(new Error('Kladden er allerede behandlet.'), { status: 409 });
      row.status = 'rejected';
      row.decisionChannel = channel;
      row.decidedAt = this.now().toISOString();
      return structuredClone(row);
    });
  }

  async approve(id, channel = 'web') {
    const ts = this.now().toISOString();
    return this.#commit(list => {
      const target = list.find(p => p.id === id);
      if (!target) throw Object.assign(new Error('Playbook-kladden blev ikke fundet.'), { status: 404 });
      if (target.status === 'approved') return structuredClone(target);
      if (target.status !== 'draft') throw Object.assign(new Error('Kladden er allerede behandlet.'), { status: 409 });
      target.decisionChannel = channel;
      // Supersede older approved versions with the same playbook slug
      for (const other of list) {
        if (other.id !== target.id && other.name === target.name && other.status === 'approved') {
          other.status = 'superseded';
          other.updatedAt = ts;
        }
      }
      target.status = 'approved';
      target.approvedAt = ts;
      target.updatedAt = ts;
      return structuredClone(target);
    });
  }

  get(id) {
    const found = this.#read().find(p => p.id === id);
    return found ? structuredClone(found) : null;
  }

  async prepareExecution(id) {
    const ts = this.now().toISOString();
    return this.#commit(list => {
      const target = list.find(p => p.id === id);
      if (!target) throw Object.assign(new Error('Playbook blev ikke fundet.'), { status: 404 });
      if (target.status !== 'approved') {
        throw Object.assign(new Error('Kun godkendte playbooks kan køres. Godkend kladden først.'), { status: 409 });
      }
      target.runCount = (Number(target.runCount) || 0) + 1;
      target.lastRunAt = ts;
      target.updatedAt = ts;
      const prompt = [
        `Udfør min ejergodkendte personlige playbook "${target.title}" (v${target.version}).`,
        'Brug kun dine eksisterende autoriserede værktøjer, og kræv som altid min godkendelse for enhver skrivning/afsendelse/køb.',
        '',
        target.body,
      ].join('\n').slice(0, 4800);
      return { playbook: structuredClone(target), prompt };
    });
  }

  async remove(id) {
    return this.#commit(list => {
      const idx = list.findIndex(p => p.id === id);
      if (idx === -1) throw Object.assign(new Error('Playbook blev ikke fundet.'), { status: 404 });
      const [removed] = list.splice(idx, 1);
      return { deleted: true, id: removed.id };
    });
  }

  relevant(query, limit = 2) {
    const normalized = String(query || '').normalize('NFKC').toLocaleLowerCase('da-DK');
    if (!normalized.trim()) return [];
    const approved = this.#read().filter(p => p.status === 'approved');
    if (!approved.length) return [];
    return approved
      .map(pb => {
        let score = normalized.includes(pb.name) ? 50 : 0;
        for (const trigger of pb.triggers || []) {
          if (normalized.includes(trigger)) score += 10;
        }
        return { pb, score };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, Math.min(3, limit)))
      .map(x => x.pb);
  }

  context(query) {
    const matched = this.relevant(query, 2);
    if (!matched.length) return '';
    return matched
      .map(pb => `## Ejergodkendt personlig procedure: ${pb.name} · v${pb.version} (giver ingen nye rettigheder)\n${pb.body}`)
      .join('\n\n')
      .slice(0, 6000);
  }
}

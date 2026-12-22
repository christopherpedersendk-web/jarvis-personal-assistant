import { randomUUID } from 'node:crypto';
import { localProvidersOnly, rejectSecrets } from './privacy.mjs';

export class TopicBriefingService {
  constructor({
    state,
    save = async () => {},
    transact,
    searchWeb = null,
    summarizer = null,
    control = null,
    now = () => new Date(),
  }) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.searchWeb = searchWeb;
    this.summarizer = summarizer;
    this.control = control;
    this.now = now;
  }

  list() {
    return (this.state.topicSubscriptions || []).map(item => ({ ...item }));
  }

  async subscribe({ topic, query = '', cadence = 'daily', maxSources = 3 }) {
    const cleanTopic = String(topic || '').trim().slice(0, 80);
    if (!cleanTopic) throw new Error('Angiv et emne til daglig/ugentlig rapport.');
    const cleanQuery = String(query || cleanTopic).trim().slice(0, 200);
    rejectSecrets(`${cleanTopic} ${cleanQuery}`);
    const cleanCadence = cadence === 'weekly' ? 'weekly' : 'daily';
    const limit = Math.max(1, Math.min(5, Math.round(Number(maxSources) || 3)));

    return this.transact(['topicSubscriptions'], async () => {
      this.state.topicSubscriptions ||= [];
      const existing = this.state.topicSubscriptions.find(
        item => item.topic.toLowerCase() === cleanTopic.toLowerCase()
      );
      const ts = this.now().toISOString();
      if (existing) {
        existing.query = cleanQuery;
        existing.cadence = cleanCadence;
        existing.maxSources = limit;
        existing.enabled = true;
        existing.updatedAt = ts;
        await this.save();
        return { ...existing, updated: true };
      }
      if (this.state.topicSubscriptions.length >= 15) {
        throw new Error('Der kan højst følges 15 emner i daglige rapporter.');
      }
      const record = {
        id: randomUUID(),
        topic: cleanTopic,
        query: cleanQuery,
        cadence: cleanCadence,
        maxSources: limit,
        enabled: true,
        seenUrls: [],
        lastRunAt: null,
        lastSummary: null,
        createdAt: ts,
        updatedAt: ts,
      };
      this.state.topicSubscriptions.unshift(record);
      await this.save();
      return { ...record, updated: false };
    });
  }

  async remove(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('Angiv emne-ID.');
    return this.transact(['topicSubscriptions'], async () => {
      this.state.topicSubscriptions ||= [];
      const idx = this.state.topicSubscriptions.findIndex(item => item.id === cleanId);
      if (idx === -1) throw new Error('Emnet blev ikke fundet.');
      const [removed] = this.state.topicSubscriptions.splice(idx, 1);
      await this.save();
      return { removed };
    });
  }

  async runDue({ kind = 'daily', force = false } = {}) {
    if (localProvidersOnly() || this.control?.isStopped?.()) return [];
    if (typeof this.searchWeb !== 'function') return [];
    const active = this.list().filter(
      item => item.enabled && (force || item.cadence === kind || (kind === 'daily' && item.cadence === 'daily'))
    );
    if (!active.length) return [];

    const results = [];
    const ts = this.now().toISOString();

    for (const sub of active.slice(0, 6)) {
      if (localProvidersOnly() || this.control?.isStopped?.()) break;
      try {
        const response = await this.searchWeb(sub.query, { count: sub.maxSources });
        const rawSources = Array.isArray(response?.sources) ? response.sources : Array.isArray(response) ? response : [];
        const seen = new Set(sub.seenUrls || []);
        const fresh = rawSources.filter(s => s?.url && !seen.has(s.url)).slice(0, sub.maxSources);
        const picks = fresh.length ? fresh : rawSources.slice(0, sub.maxSources);

        const rawSummary = picks.length
          ? picks.map(s => `${String(s.title || s.url).slice(0, 80)} (${s.url})`).join(' · ')
          : String(response?.answer || response?.summary || 'Ingen nye kilder fundet.').slice(0, 260);
        const summarized = this.summarizer?.summarizeWithFallback && picks.length
          ? await this.summarizer.summarizeWithFallback({
              system: 'Opsummér følgende nyhedskilder på 1-2 korte danske sætninger og bevar mindst én kilde-URL.',
              prompt: `Emne: ${sub.topic}\nKilder:\n${rawSummary}`,
              maxTokens: 160,
              fallback: () => rawSummary,
            })
          : { text: rawSummary };
        const summary = summarized.text || rawSummary;

        await this.transact(['topicSubscriptions'], async () => {
          const live = (this.state.topicSubscriptions || []).find(item => item.id === sub.id);
          if (!live) return;
          live.lastRunAt = ts;
          live.lastSummary = summary.slice(0, 400);
          live.seenUrls = [...new Set([...(live.seenUrls || []), ...picks.map(s => s.url).filter(Boolean)])].slice(-60);
          await this.save();
        });

        results.push({
          id: sub.id,
          topic: sub.topic,
          freshCount: fresh.length,
          summary,
        });
      } catch {
        // Never block other topics or daily briefing if one search fails.
      }
    }
    return results;
  }
}

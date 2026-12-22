// Run explicitly on the Ollama host. Fixed synthetic prompts only.
import { freemem } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createLocalModelPool } from '../local-model-pool.mjs';
import { validateOllamaUrl } from '../ollama-client.mjs';

export async function benchmark({ env = process.env, fetcher = fetch, memory = freemem } = {}) {
  const host = new URL(validateOllamaUrl(env.OLLAMA_BASE_URL)).hostname;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) throw new Error('Run on the local Ollama host.');
  const pool = createLocalModelPool({ env, fetcher, freeBytes: memory });
  const results = [];
  for (const role of ['chat', 'documents', 'mail', 'briefing']) {
    const client = pool.forTask(role);
    const status = await client.health();
    if (!status.modelInstalled) {
      results.push({ role, model: status.model, attempted: 0, available: false });
      continue;
    }
    for (const [language, prompt] of [
      ['da', 'Svar kun med klokkeslættet. Mødet er flyttet fra 09:00 til 10:30. Hvornår starter det nu?'],
      ['en', 'Answer with the time only. The meeting moved from 09:00 to 10:30. When does it start now?'],
    ]) {
      const samples = [];
      for (let i = 0; i < 3; i++) {
        const before = memory();
        let lowest = before;
        const timer = setInterval(() => { lowest = Math.min(lowest, memory()); }, 100);
        const start = performance.now();
        let correct = false;
        let responded = false;
        try {
          const result = await client.summarize({ system: 'Return HH:MM', prompt, maxTokens: 32 });
          responded = true;
          correct = result.text.trim() === '10:30';
        } catch { /* Do not print provider responses or exceptions. */ }
        finally { clearInterval(timer); }
        samples.push({ responded, correct, ms: Math.round(performance.now() - start),
          hostFreeDropMiB: Math.round((before - Math.min(lowest, memory())) / 1024 ** 2) });
      }
      results.push({ role, language, model: status.model, attempted: samples.length,
        successRate: samples.filter(x => x.responded).length / samples.length,
        accuracy: samples.filter(x => x.correct).length / samples.length, samples });
    }
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await benchmark(), null, 2));
}

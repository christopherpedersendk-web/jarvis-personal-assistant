import { containsSecret } from './privacy.mjs';

const COMMITMENT_PATTERNS = [
  /\b(?:husk(?:\s+at|\s+jeg\s+skal|\s+vi\s+skal)?|jeg\s+skal\s+huske\s+at|vi\s+skal\s+huske\s+at)\s+([^.!?\n]{5,140})/i,
  /\b(?:mind\s+mig\s+om(?:\s+at)?|følg\s+op\s+på)\s+([^.!?\n]{5,140})/i,
  /\b(?:jeg|vi)\s+skal\s+(ringe\s+til|bestille|betale|forny|skrive\s+til|sende|booke|aflyse|tjekke|købe)\s+([^.!?\n]{3,120})/i,
];

const CLAIM_PATTERNS = [
  {
    regex: /\b(?:jeg|vi)\s+(?:kan\s+ikke\s+tåle|er\s+allergisk(?:e)?\s+over\s+for)\s+([^.!?\n]{3,100})/i,
    subjectPrefix: 'allergy',
    category: 'fact',
    formatValue: m => `Tåler ikke / allergisk over for ${m[1].trim()}`,
  },
  {
    regex: /\b(?:jeg|vi)\s+foretrækker\s+([^.!?\n]{4,120})/i,
    subjectPrefix: 'preference',
    category: 'preference',
    formatValue: m => `Foretrækker ${m[1].trim()}`,
  },
  {
    regex: /\b(?:min|vores)\s+yndlings([a-zæøå0-9_-]{2,30})\s+er\s+([^.!?\n]{2,100})/i,
    subjectPrefix: 'favorite',
    category: 'preference',
    formatValue: m => `Yndlings${m[1].trim().toLowerCase()}: ${m[2].trim()}`,
  },
  {
    regex: /\b(?:jeg|vi)\s+(?:handler|køber)\s+(?:normalt|altid|helst)\s+(?:i|hos)\s+([^.!?\n]{2,80})/i,
    subjectPrefix: 'shopping_preference',
    category: 'preference',
    formatValue: m => `Handler normalt hos ${m[1].trim()}`,
  },
];

function cleanPhrase(value, max = 140) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[,;:\-–\s]+|[,;:\-–\s]+$/g, '')
    .trim()
    .slice(0, max);
}

function slugifySubject(prefix, text) {
  const slug = String(text || '')
    .normalize('NFKC')
    .toLocaleLowerCase('da-DK')
    .replace(/[^a-zæøå0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `${prefix}:${slug || 'note'}`;
}

function normalizeTitleKey(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLocaleLowerCase('da-DK')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function extractCommitmentsFromText(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length < 8 || containsSecret(raw)) return [];
  // Split into sentence-like clauses so multiple reminders in one message are separated cleanly.
  const sentences = raw.split(/(?<=[.!?\n])\s+|\n+/).map(s => s.trim()).filter(Boolean);
  const found = [];
  const seen = new Set();
  for (const sentence of sentences) {
    // Skip pure questions unless they explicitly ask ASTINUS to remind/follow up.
    if (sentence.endsWith('?') && !/\b(mind\s+mig\s+om|følg\s+op\s+på)\b/i.test(sentence)) continue;
    for (const pattern of COMMITMENT_PATTERNS) {
      const match = pattern.exec(sentence);
      if (!match) continue;
      const phrase = match[2]
        ? cleanPhrase(`${match[1]} ${match[2]}`, 140)
        : cleanPhrase(match[1], 140);
      if (phrase.length < 5) continue;
      const capitalized = phrase.charAt(0).toLocaleUpperCase('da-DK') + phrase.slice(1);
      const key = normalizeTitleKey(capitalized);
      if (key && !seen.has(key)) {
        seen.add(key);
        found.push(capitalized);
      }
      break;
    }
  }
  return found.slice(0, 4);
}

export function extractClaimCandidatesFromText(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length < 10 || containsSecret(raw)) return [];
  const sentences = raw.split(/(?<=[.!?\n])\s+|\n+/).map(s => s.trim()).filter(Boolean);
  const candidates = [];
  const seen = new Set();
  for (const sentence of sentences) {
    if (sentence.endsWith('?')) continue;
    for (const rule of CLAIM_PATTERNS) {
      const match = rule.regex.exec(sentence);
      if (!match) continue;
      const value = cleanPhrase(rule.formatValue(match), 240);
      if (value.length < 6) continue;
      const subject = slugifySubject(rule.subjectPrefix, match[1]);
      const key = `${subject}|${normalizeTitleKey(value)}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({ subject, value, category: rule.category });
      }
    }
  }
  return candidates.slice(0, 3);
}

export class SessionWrapUp {
  constructor({ archive, pulseEngine = null, claims = null, now = () => new Date() } = {}) {
    this.archive = archive;
    this.pulseEngine = pulseEngine;
    this.claims = claims;
    this.now = now;
  }

  async run({ scope = 'owner', limit = 40 } = {}) {
    if (!this.archive) {
      return { scannedTurns: 0, pulseItemsCreated: 0, claimProposalsCreated: 0, items: [], claims: [], ranAt: this.now().toISOString() };
    }
    const turns = this.archive.recentUnwrapped({ scope, limit });
    if (!turns.length) {
      return { scannedTurns: 0, pulseItemsCreated: 0, claimProposalsCreated: 0, items: [], claims: [], ranAt: this.now().toISOString() };
    }

    const existingPulseKeys = new Set(
      (this.pulseEngine?.snapshot()?.items || []).map(item => normalizeTitleKey(item.title)),
    );
    const createdItems = [];
    const createdClaims = [];
    const processedIds = [];

    for (const turn of turns) {
      processedIds.push(turn.id);
      if (turn.role !== 'user') continue;

      if (this.pulseEngine) {
        const commitments = extractCommitmentsFromText(turn.text);
        for (const title of commitments) {
          const key = normalizeTitleKey(title);
          if (!key || existingPulseKeys.has(key)) continue;
          try {
            const item = await this.pulseEngine.registerItem({
              title,
              kind: 'open-loop',
              priority: 'normal',
              notes: `Fanget fra ${turn.channel === 'discord' ? 'Discord' : 'web'}-samtale (${turn.at.slice(0, 10)}).`,
              source: 'session-wrapup',
            });
            existingPulseKeys.add(key);
            createdItems.push(item);
          } catch {
            // Skip gracefully if Pulse capacity or validation rejects an item.
          }
        }
      }

      if (this.claims) {
        const candidates = extractClaimCandidatesFromText(turn.text);
        const channel = turn.channel === 'discord' ? 'discord' : turn.channel === 'voice' ? 'voice' : 'text';
        for (const candidate of candidates) {
          try {
            const proposed = await this.claims.propose({
              subject: candidate.subject,
              value: candidate.value,
              category: candidate.category,
              source: { kind: 'assistant', channel, id: `wrapup:${turn.id}` },
            });
            if (proposed && proposed.status === 'proposed') {
              createdClaims.push(proposed);
            }
          } catch {
            // Skip gracefully on capacity or sensitive-content rejection.
          }
        }
      }
    }

    this.archive.markWrappedUp(processedIds);
    return {
      scannedTurns: processedIds.length,
      pulseItemsCreated: createdItems.length,
      claimProposalsCreated: createdClaims.length,
      items: createdItems,
      claims: createdClaims,
      ranAt: this.now().toISOString(),
    };
  }
}

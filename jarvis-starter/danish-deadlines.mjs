// Module 3: Dansk Frist- & Dokumentskanner (e-Boks / Bil / Bolig / Pas & Kontrakter, 100% local).
// Extracts Danish legal/admin deadlines, notice periods (opsigelsesvarsel), and expiry dates
// completely locally without sending sensitive documents or CPR numbers to cloud LLMs.

import { randomUUID } from 'node:crypto';

const DANISH_MONTHS = Object.freeze({
  januar: 1, jan: 1,
  februar: 2, feb: 2,
  marts: 3, mar: 3,
  april: 4, apr: 4,
  maj: 5,
  juni: 6, jun: 6,
  juli: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  oktober: 10, okt: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
});

const CATEGORY_RULES = [
  { category: 'bilsyn', label: 'Bilsyn / Køretøj', re: /\b(bilsyn|periodisk\s+syn|synsfrist|trafikstyrelsen|motorstyrelsen|grøn\s+ejerafgift)\b/i },
  { category: 'pas_koerekort', label: 'Pas & Kørekort', re: /\b(pas\s+udløber|fornyelse\s+af\s+pas|kørekort|udløbsdato.*pas|borgerservice)\b/i },
  { category: 'skat', label: 'Skat & Offentlig', re: /\b(skat\.dk|skattestyrelsen|årsopgørelse|forskudsopgørelse|restskat|ejendomsskat|digital\s+post|e-?boks)\b/i },
  { category: 'forsikring', label: 'Forsikring', re: /\b(forsikring|police|fornyelse|selvrisiko|tryg|topdanmark|codan|alka|gjensidige|alm\.?\s*brand)\b/i },
  { category: 'kontrakt', label: 'Kontrakt & Opsigelse', re: /\b(bindingsperiode|opsigelsesvarsel|senest\s+opsiges|fornyes\s+automatisk|løbende\s+måned|lejekontrakt|abonnement)\b/i },
];

/** Extract all recognizable Danish dates (DD.MM.YYYY, DD. måned YYYY, YYYY-MM-DD) from text. */
export function extractDanishDates(text = '') {
  const src = String(text || '');
  const found = new Set();

  for (const m of src.matchAll(/\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g)) {
    found.add(`${m[1]}-${m[2]}-${m[3]}`);
  }
  for (const m of src.matchAll(/\b([0-3]?\d)[./-]([01]?\d)[./-](20\d{2})\b/g)) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      found.add(`${m[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    }
  }
  for (const m of src.matchAll(/\b([0-3]?\d)\.?\s+(januar|februar|marts|april|maj|juni|juli|august|september|oktober|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|okt|nov|dec)\.?\s+(20\d{2})\b/gi)) {
    const day = Number(m[1]);
    const month = DANISH_MONTHS[m[2].toLowerCase()];
    if (day >= 1 && day <= 31 && month) {
      found.add(`${m[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    }
  }
  return [...found].sort();
}

/** Extract notice period (opsigelsesvarsel) in days/months if mentioned in a Danish contract. */
export function extractNoticePeriod(text = '') {
  const m = String(text || '').match(/\b(opsigelsesvarsel|opsiges\s+med)[^.\n]{0,40}?(\d{1,2})\s*(dage|dages|måned|måneder|måneders)\b/i);
  if (!m) return null;
  const qty = Number(m[2]);
  const unit = m[3].toLowerCase().startsWith('dag') ? 'dage' : 'måneder';
  return { quantity: qty, unit, label: `${qty} ${unit}` };
}

/** Scan a Danish document or forwarded e-Boks message locally and extract structured deadlines. */
export function scanDanishDocumentDeadlines({
  title = '',
  text = '',
  source = 'document',
  now = new Date(),
} = {}) {
  const combined = `${title}\n${text}`;
  const dates = extractDanishDates(combined);
  const noticePeriod = extractNoticePeriod(combined);
  const matchedCat = CATEGORY_RULES.find(r => r.re.test(combined)) || { category: 'generelt', label: 'Frist / Dokument' };
  const nowMs = now instanceof Date ? now.getTime() : Date.now();

  const deadlines = [];
  for (const isoDate of dates) {
    const dueMs = Date.parse(`${isoDate}T12:00:00Z`);
    if (!Number.isFinite(dueMs)) continue;
    const daysRemaining = Math.ceil((dueMs - nowMs) / (24 * 60 * 60_000));
    if (daysRemaining < -30 || daysRemaining > 1825) continue;
    const urgency = daysRemaining <= 7 ? 'critical' : daysRemaining <= 30 ? 'warning' : 'upcoming';
    deadlines.push({
      id: randomUUID(),
      title: String(title || matchedCat.label).trim().slice(0, 140),
      category: matchedCat.category,
      categoryLabel: matchedCat.label,
      dueDate: isoDate,
      daysRemaining,
      urgency,
      noticePeriod: noticePeriod?.label || null,
      source,
      status: 'open',
      createdAt: new Date(nowMs).toISOString(),
    });
  }
  return {
    category: matchedCat.category,
    categoryLabel: matchedCat.label,
    noticePeriod,
    deadlines,
  };
}

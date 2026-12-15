// Module 2: Økonomi- & Abonnements-radar (Personal Finance & Spend Analyzer, zero runtime deps).
// Parses local Danish bank CSV exports (Danske Bank, Nordea, Lunar, Revolut), detects recurring charges
// and silent price hikes, tracks category spend vs. budget, and drafts human-approved cancellation emails.

function parseDanishAmount(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, '').replace(/kr\.?|dkk/gi, '');
  if (!s) return null;
  // Handle Danish 1.234,50 vs US 1,234.50
  const normalized = s.includes(',') && (!s.includes('.') || s.lastIndexOf(',') > s.lastIndexOf('.'))
    ? s.replace(/\./g, '').replace(',', '.')
    : s.replace(/,/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function parseDanishDate(raw) {
  const s = String(raw ?? '').trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dk = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if (dk) return `${dk[3]}-${dk[2].padStart(2, '0')}-${dk[1].padStart(2, '0')}`;
  return null;
}

function splitCsvLine(line, delimiter) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i += 1; }
      else inQuotes = !inQuotes;
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function categorizeTransaction(description = '') {
  const d = String(description || '').toLowerCase();
  if (/\b(nemlig|rema\s*1000|bilka|netto|føtex|foetex|meny|lidl|coop|kvickly|superbrugsen|365discount|irma)\b/.test(d)) return 'Dagligvarer';
  if (/\b(netflix|spotify|disney|viaplay|tv2\s*play|hbo|max|apple\.com\/bill|icloud|youtube|audible|storytel|saxo|podimo|chatgpt|openai|claude|anthropic|microsoft\s*365|adobe|dropbox|nordvpn|telmore|yousee|tdc|telenor|3\s*mobil|oister|cbb|hiper|fastspeed|kviknet)\b/.test(d)) return 'Abonnementer';
  if (/\b(andel\s*energi|norlys|ewii|ørsted|orsted|ok\s*el|vindstød|radius|hofor|fjernvarme)\b/.test(d)) return 'Energi & Bolig';
  if (/\b(dsb|rejsekort|dot|circle\s*k|ok\s*benzin|q8|shell|uno-x|clever|tesla|supercharger|brobizz|storebælt|parkering|easypark)\b/.test(d)) return 'Transport';
  if (/\b(tryg|topdanmark|alm\.?\s*brand|codan|gjensidige|if\s*forsikring|lærerstandens|lb\s*forsikring|alka)\b/.test(d)) return 'Forsikring';
  return 'Øvrigt';
}

/** Parse a local Danish bank CSV export (auto-detects ';' or ',' delimiter and header columns). */
export function parseBankCsv(rawCsv = '') {
  const lines = String(rawCsv || '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const headerLine = lines[0].replace(/^\uFEFF/, '');
  const delimiter = (headerLine.match(/;/g) || []).length >= (headerLine.match(/,/g) || []).length ? ';' : ',';
  const headers = splitCsvLine(headerLine, delimiter).map(h => h.toLowerCase());

  const dateIdx = headers.findIndex(h => /dato|date|bogfør|posted|started/.test(h));
  const descIdx = headers.findIndex(h => /tekst|beskrivelse|description|modtager|merchant|navn|text/.test(h));
  const amtIdx = headers.findIndex(h => /beløb|amount|sum|dkk/.test(h));
  if (dateIdx === -1 || descIdx === -1 || amtIdx === -1) {
    throw Object.assign(new Error('CSV skal indeholde kolonner for dato, tekst/beskrivelse og beløb.'), { status: 400 });
  }

  const txns = [];
  for (const line of lines.slice(1, 2001)) {
    const cols = splitCsvLine(line, delimiter);
    const date = parseDanishDate(cols[dateIdx]);
    const description = String(cols[descIdx] || '').trim().slice(0, 140);
    const amount = parseDanishAmount(cols[amtIdx]);
    if (!date || !description || amount === null) continue;
    txns.push({
      date,
      description,
      merchantKey: description.toLowerCase().replace(/[^a-zæøå0-9]+/g, ' ').trim().split(/\s+/).slice(0, 3).join(' '),
      amountDkk: amount,
      category: categorizeTransaction(description),
    });
  }
  return txns;
}

/** Analyze transactions + existing subscriptions for spend breakdown, recurring charges, and silent price hikes. */
export function analyzeFinanceRadar({
  transactions = [],
  subscriptions = [],
  monthlyGroceryBudgetDkk = 5500,
  priceHikeThresholdPct = 5,
} = {}) {
  const byCategory = {};
  const byMerchant = new Map();
  let totalSpendDkk = 0;

  for (const tx of Array.isArray(transactions) ? transactions : []) {
    const amt = Number(tx.amountDkk);
    if (!Number.isFinite(amt) || amt >= 0) continue; // only outflows
    const spend = Math.abs(amt);
    totalSpendDkk += spend;
    const cat = tx.category || categorizeTransaction(tx.description);
    byCategory[cat] = Math.round(((byCategory[cat] || 0) + spend) * 100) / 100;
    const key = tx.merchantKey || String(tx.description || '').toLowerCase().slice(0, 40);
    if (!byMerchant.has(key)) byMerchant.set(key, []);
    byMerchant.get(key).push({ date: tx.date, spend, description: tx.description, category: cat });
  }

  const priceHikes = [];
  const recurringDetected = [];
  for (const [merchant, items] of byMerchant.entries()) {
    if (items.length < 2) continue;
    const sorted = [...items].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const latest = sorted[sorted.length - 1];
    const prev = sorted[sorted.length - 2];
    const avg = sorted.reduce((s, i) => s + i.spend, 0) / sorted.length;
    recurringDetected.push({
      merchant,
      label: latest.description,
      category: latest.category,
      occurrences: sorted.length,
      latestDkk: latest.spend,
      averageDkk: Math.round(avg * 100) / 100,
      lastDate: latest.date,
    });
    if (prev.spend > 0 && latest.spend > prev.spend) {
      const pct = ((latest.spend - prev.spend) / prev.spend) * 100;
      if (pct >= priceHikeThresholdPct && (latest.spend - prev.spend) >= 5) {
        priceHikes.push({
          merchant,
          label: latest.description,
          previousDkk: prev.spend,
          latestDkk: latest.spend,
          increaseDkk: Math.round((latest.spend - prev.spend) * 100) / 100,
          increasePct: Math.round(pct * 10) / 10,
          date: latest.date,
        });
      }
    }
  }

  const activeSubs = (Array.isArray(subscriptions) ? subscriptions : []).filter(s => s && s.status !== 'cancelled');
  const trackedSubMonthlyDkk = Math.round(activeSubs.reduce((sum, s) => {
    const p = Number(s.priceDkk ?? s.amountDkk ?? s.price ?? 0);
    if (!Number.isFinite(p) || p <= 0) return sum;
    return sum + (s.cadence === 'yearly' ? p / 12 : p);
  }, 0) * 100) / 100;

  const grocerySpendDkk = byCategory.Dagligvarer || 0;
  return {
    transactionCount: transactions.length,
    totalSpendDkk: Math.round(totalSpendDkk * 100) / 100,
    byCategory,
    groceryBudget: {
      budgetDkk: monthlyGroceryBudgetDkk,
      spentDkk: grocerySpendDkk,
      remainingDkk: Math.round((monthlyGroceryBudgetDkk - grocerySpendDkk) * 100) / 100,
      overBudget: grocerySpendDkk > monthlyGroceryBudgetDkk,
    },
    trackedSubMonthlyDkk,
    recurringDetected: recurringDetected.sort((a, b) => b.latestDkk - a.latestDkk),
    priceHikes: priceHikes.sort((a, b) => b.increaseDkk - a.increaseDkk),
  };
}

/** Generate a Danish cancellation email draft payload (for human-in-the-loop approval). */
export function buildCancellationDraft({ merchant, provider = '', to = '', customerRef = '' } = {}) {
  const name = String(merchant || provider || '').trim() || 'abonnementet';
  return {
    to: String(to || '').trim(),
    subject: `Opsigelse af abonnement — ${name}`,
    body: [
      'Hej,',
      '',
      `Jeg ønsker hermed at opsige mit abonnement hos ${name} med virkning fra førstkommende udløbsdato.${customerRef ? ` (Kundenr./ref.: ${customerRef})` : ''}`,
      '',
      'Bekræft venligst modtagelsen og den endelige ophørsdato skriftligt.',
      '',
      'Venlig hilsen',
    ].join('\n'),
  };
}

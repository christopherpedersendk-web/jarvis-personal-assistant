import tls from 'node:tls';
import { randomUUID } from 'node:crypto';
import { redactSecrets } from './privacy.mjs';
import { parseDanishAmount, parsePurchaseDate } from './receipt-vault.mjs';

const CARRIER_RULES = [
  { carrier: 'PostNord', hostHint: /postnord/i, trackingRe: /\b(\d{18,22}|[A-Z]{2}\d{9}DK)\b/ },
  { carrier: 'GLS', hostHint: /\bgls\b|gls-group/i, trackingRe: /\b(\d{11,14})\b/ },
  { carrier: 'DAO', hostHint: /\bdao\b|dao\.as/i, trackingRe: /\b(0037\d{14,18}|\d{12,18})\b/ },
  { carrier: 'Bring', hostHint: /\bbring\b/i, trackingRe: /\b(37\d{16}|\d{11,18})\b/ },
  { carrier: 'DHL', hostHint: /\bdhl\b/i, trackingRe: /\b(JJD\d{16,20}|\d{10,12})\b/ },
  { carrier: 'UPS', hostHint: /\bups\b/i, trackingRe: /\b(1Z[0-9A-Z]{16})\b/i },
];

function cleanHeaderValue(value) {
  return String(value || '')
    .replace(/\r?\n[ \t]+/g, ' ')
    .replace(/=\?utf-8\?b\?([^?]+)\?=/gi, (_, b64) => {
      try { return Buffer.from(b64, 'base64').toString('utf8'); } catch { return ''; }
    })
    .trim();
}

export function classifyEmailMessage({ id = '', from = '', subject = '', date = '', body = '' }, { now = new Date() } = {}) {
  const cleanFrom = cleanHeaderValue(from).slice(0, 160);
  const cleanSubject = cleanHeaderValue(subject).slice(0, 200);
  const cleanBody = String(body || '').slice(0, 8000);
  const combined = `${cleanFrom}\n${cleanSubject}\n${cleanBody}`;
  const todayIso = now.toISOString().slice(0, 10);
  const messageDate = parsePurchaseDate(`${date} ${cleanBody}`, todayIso);

  // 1. Parcel detection (PostNord, GLS, DAO, Bring, DHL, UPS)
  for (const rule of CARRIER_RULES) {
    if (rule.hostHint.test(combined)) {
      const match = combined.match(rule.trackingRe);
      if (match || /pakke|levering|afhentning|pakkeshop|parcel|shipment|klar til afhentning/i.test(combined)) {
        const ready = /klar til afhentning|leveret|afhent|pakkeshop|ready for pickup/i.test(combined);
        return {
          kind: 'parcel',
          messageId: String(id || randomUUID()),
          carrier: rule.carrier,
          trackingNumber: match ? match[1] : null,
          status: ready ? 'ready-for-pickup' : 'in-transit',
          subject: cleanSubject,
          sender: cleanFrom,
          date: messageDate,
        };
      }
    }
  }

  // 2. Bill / Invoice detection
  if (/\b(?:faktura|regning|betalingspåmindelse|forfaldsdato|betalingsfrist|invoice|payment due)\b/i.test(combined)) {
    const amountDkk = parseDanishAmount(combined);
    const dueMatch = combined.match(/(?:forfaldsdato|betalingsfrist|betales senest|due date)\s*[:=]?\s*([0-9./-]{8,10})/i);
    const dueDate = dueMatch ? parsePurchaseDate(dueMatch[1], messageDate) : messageDate;
    return {
      kind: 'bill',
      messageId: String(id || randomUUID()),
      sender: cleanFrom,
      subject: cleanSubject,
      amountDkk,
      dueDate,
      date: messageDate,
    };
  }

  // 3. Order / Receipt confirmation
  if (/\b(?:ordrebekræftelse|kvittering|tak for din ordre|tak for dit køb|order confirmation|receipt)\b/i.test(combined)) {
    const amountDkk = parseDanishAmount(combined);
    const merchant = cleanFrom.replace(/<[^>]+>/g, '').replace(/"/g, '').trim().slice(0, 80) || 'Ukendt butik';
    return {
      kind: 'receipt',
      messageId: String(id || randomUUID()),
      merchant,
      itemTitle: cleanSubject || `Ordre fra ${merchant}`,
      amountDkk,
      purchaseDate: messageDate,
      date: messageDate,
    };
  }

  return null;
}

/**
 * Minimal, zero-dependency read-only IMAPS (TLS port 993) fetcher.
 * Strictly uses EXAMINE INBOX (read-only) — never SELECT, STORE, or EXPUNGE.
 */
export function fetchImapsInboxHeaders({
  host,
  port = 993,
  user,
  password,
  limit = 20,
  timeoutMs = 15_000,
}) {
  if (!host || !user || !password) {
    throw new Error('IMAP-indstillinger (JARVIS_IMAP_HOST/USER/PASSWORD) mangler.');
  }
  const safeLimit = Math.max(1, Math.min(25, Math.round(Number(limit) || 20)));

  return new Promise((resolve, reject) => {
    let buffer = '';
    let tagSeq = 0;
    let settled = false;
    let currentWaiter = null;

    const socket = tls.connect({ host, port: Number(port) || 993, servername: host, rejectUnauthorized: true });
    const timer = setTimeout(() => fail(new Error('IMAP-forbindelsen udløb.')), timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      try { socket.end(); } catch { /* ignore */ }
    }
    function fail(err) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(redactSecrets(String(err?.message || 'IMAP-fejl'), [password])));
    }
    function succeed(value) {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    }

    socket.setEncoding('utf8');
    socket.on('error', fail);
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 2_000_000) return fail(new Error('IMAP-svar overskred størrelsesgrænsen.'));
      if (currentWaiter) currentWaiter();
    });

    function waitFor(predicate) {
      return new Promise(res => {
        const check = () => {
          const hit = predicate(buffer);
          if (hit !== null) {
            currentWaiter = null;
            res(hit);
          }
        };
        currentWaiter = check;
        check();
      });
    }

    async function sendCmd(cmd) {
      const tag = `J${++tagSeq}`;
      buffer = '';
      socket.write(`${tag} ${cmd}\r\n`);
      const doneRe = new RegExp(`^${tag} (OK|NO|BAD)([^\r\n]*)$`, 'm');
      const output = await waitFor(buf => (doneRe.test(buf) ? buf : null));
      const match = output.match(doneRe);
      if (!match || match[1] !== 'OK') {
        throw new Error(`IMAP kommando afvist (${match?.[1] || 'ERR'}).`);
      }
      return output;
    }

    (async () => {
      try {
        await waitFor(buf => (/^\* OK/m.test(buf) ? buf : null));
        const qUser = JSON.stringify(String(user));
        const qPass = JSON.stringify(String(password));
        await sendCmd(`LOGIN ${qUser} ${qPass}`);
        const examine = await sendCmd('EXAMINE INBOX');
        const existsMatch = examine.match(/\* (\d+) EXISTS/i);
        const total = existsMatch ? Number(existsMatch[1]) : 0;
        if (!total) {
          await sendCmd('LOGOUT').catch(() => {});
          return succeed([]);
        }
        const start = Math.max(1, total - safeLimit + 1);
        const raw = await sendCmd(`FETCH ${start}:${total} (UID BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] BODY.PEEK[TEXT]<0.4096>)`);
        await sendCmd('LOGOUT').catch(() => {});

        const messages = [];
        const parts = raw.split(/\r?\n\* \d+ FETCH /).slice(1);
        for (const chunk of parts) {
          const uid = chunk.match(/UID (\d+)/i)?.[1] || randomUUID();
          const from = chunk.match(/^From:\s*(.+)$/im)?.[1] || '';
          const subject = chunk.match(/^Subject:\s*(.+)$/im)?.[1] || '';
          const date = chunk.match(/^Date:\s*(.+)$/im)?.[1] || '';
          const bodyIdx = chunk.indexOf('\r\n\r\n');
          const body = bodyIdx !== -1 ? chunk.slice(bodyIdx + 4, bodyIdx + 4100) : '';
          messages.push({ id: `imap:${uid}`, from, subject, date, body });
        }
        succeed(messages);
      } catch (err) {
        fail(err);
      }
    })();
  });
}

export class EmailTriageService {
  constructor({
    state,
    save = async () => {},
    transact,
    receiptVault = null,
    control = null,
    env = process.env,
    fetcher = fetchImapsInboxHeaders,
    now = () => new Date(),
  }) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.receiptVault = receiptVault;
    this.control = control;
    this.env = env;
    this.fetcher = fetcher;
    this.now = now;
    this.busy = false;
  }

  configured() {
    return Boolean(this.env.JARVIS_IMAP_HOST && this.env.JARVIS_IMAP_USER && this.env.JARVIS_IMAP_PASSWORD);
  }

  status() {
    const triage = this.state.emailTriage || { parcels: [], bills: [], importedReceiptIds: [], lastSyncedAt: null };
    return {
      configured: this.configured(),
      readOnlyProtocol: 'IMAPS EXAMINE (never modifies or deletes mail)',
      host: this.env.JARVIS_IMAP_HOST || null,
      lastSyncedAt: triage.lastSyncedAt || null,
      parcels: triage.parcels || [],
      bills: triage.bills || [],
      importedReceiptsCount: (triage.importedReceiptIds || []).length,
    };
  }

  async sync({ limit = 20 } = {}) {
    if (this.busy) throw new Error('E-mail-synkronisering er allerede i gang.');
    if (this.control?.isStopped?.()) throw new Error('JARVIS er stoppet.');
    if (!this.configured()) throw new Error('Read-only IMAP er ikke konfigureret (sæt JARVIS_IMAP_HOST, JARVIS_IMAP_USER og JARVIS_IMAP_PASSWORD i .env).');

    this.busy = true;
    try {
      const messages = await this.fetcher({
        host: this.env.JARVIS_IMAP_HOST,
        port: this.env.JARVIS_IMAP_PORT || 993,
        user: this.env.JARVIS_IMAP_USER,
        password: this.env.JARVIS_IMAP_PASSWORD,
        limit,
      });

      const parcels = [];
      const bills = [];
      const receipts = [];
      const currentNow = this.now();

      for (const msg of Array.isArray(messages) ? messages : []) {
        const classified = classifyEmailMessage(msg, { now: currentNow });
        if (!classified) continue;
        if (classified.kind === 'parcel') parcels.push(classified);
        else if (classified.kind === 'bill') bills.push(classified);
        else if (classified.kind === 'receipt') receipts.push(classified);
      }

      const existingIds = new Set(this.state.emailTriage?.importedReceiptIds || []);
      const newlyImported = [];
      if (this.receiptVault) {
        for (const rec of receipts) {
          if (existingIds.has(rec.messageId)) continue;
          try {
            const saved = await this.receiptVault.add({
              merchant: rec.merchant,
              itemTitle: rec.itemTitle,
              amountDkk: rec.amountDkk,
              purchaseDate: rec.purchaseDate,
              sourceChannel: 'email-triage',
              notes: `Automatisk udtrukket fra ordrebekræftelse (${rec.messageId})`,
            });
            existingIds.add(rec.messageId);
            newlyImported.push(saved);
          } catch {
            // Skip invalid/secret-bearing email receipts safely.
          }
        }
      }

      await this.transact(['emailTriage'], async () => {
        this.state.emailTriage = {
          lastSyncedAt: currentNow.toISOString(),
          parcels: parcels.slice(0, 30),
          bills: bills.slice(0, 30),
          importedReceiptIds: [...existingIds].slice(-300),
        };
        await this.save();
      });

      return {
        scanned: (messages || []).length,
        parcelsFound: parcels.length,
        billsFound: bills.length,
        receiptsImported: newlyImported.length,
        ...this.status(),
      };
    } finally {
      this.busy = false;
    }
  }
}

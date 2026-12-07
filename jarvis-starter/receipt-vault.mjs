import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { discordImageAttachment, fetchRecipeResource, imageMatchesType, MAX_RECIPE_IMAGE_BYTES } from './recipe-fetch.mjs';
import { rejectSecrets } from './privacy.mjs';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IMAGE_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export function isReceiptCaptureRequest(message) {
  const text = String(message || '').trim();
  if (!text) return false;
  return /^(?:!kvittering\b|gem\s+(?:kvittering|bon|garanti)\b|kvittering\s*:|garanti\s*:|receipt\s*:|warranty\s*:)/i.test(text);
}

function addMonthsIso(isoDate, months) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  const date = new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay)));
  return date.toISOString().slice(0, 10);
}

function addDaysIso(isoDate, days) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function daysBetween(fromIso, toIso) {
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((toMs - fromMs) / 86_400_000);
}

export function parseDanishAmount(text) {
  const str = String(text || '');
  const patterns = [
    /(?:pris|beløb|total|ialt|i\s+alt|amount)\s*[:=]?\s*(?:dkk|kr\.?)?\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?/i,
    /(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?\s*(?:kr\.?|dkk)\b/i,
    /(?:dkk|kr\.?)\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?/i,
  ];
  for (const re of patterns) {
    const match = str.match(re);
    if (!match) continue;
    const whole = Number(match[1].replace(/\./g, ''));
    const dec = match[2] ? Number(match[2].padEnd(2, '0')) / 100 : 0;
    const value = Math.round((whole + dec) * 100) / 100;
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

export function parsePurchaseDate(text, fallbackIso) {
  const str = String(text || '');
  const iso = str.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const dmy = str.match(/\b(\d{1,2})[./-](\d{1,2})[./-](20\d{2})\b/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    return `${dmy[3]}-${mm}-${dd}`;
  }
  return fallbackIso;
}

export function parseReceiptText(rawText, { now = new Date() } = {}) {
  const text = String(rawText || '').trim();
  const todayIso = now.toISOString().slice(0, 10);
  const cleaned = text.replace(/^(?:!kvittering|gem\s+(?:kvittering|bon|garanti)|kvittering|garanti|receipt|warranty)\s*:?\s*/i, '').trim();

  const merchantMatch = cleaned.match(/(?:butik|forhandler|merchant|store)\s*[:=]\s*([^\n,;]+)/i);
  const itemMatch = cleaned.match(/(?:vare|produkt|item|titel)\s*[:=]\s*([^\n,;]+)/i);
  const warrantyYearMatch = cleaned.match(/(\d+)\s*(?:års?|years?)\s*(?:garanti|reklamation|warranty)/i);
  const warrantyMonthMatch = cleaned.match(/(\d+)\s*(?:mdr\.?|måneder|months?)\s*(?:garanti|reklamation|warranty)/i);
  const returnMatch = cleaned.match(/(\d+)\s*(?:dages?|days?)\s*(?:retur(?:ret)?|fortrydelse|return)/i);

  let merchant = merchantMatch ? merchantMatch[1].trim() : '';
  let itemTitle = itemMatch ? itemMatch[1].trim() : '';

  if (!merchant || !itemTitle) {
    const parts = cleaned.split(/\s*[–—-]\s*|\n+/).map(s => s.trim()).filter(Boolean);
    if (!merchant && parts.length >= 2) {
      merchant = parts[0].slice(0, 80);
      itemTitle = itemTitle || parts[1].slice(0, 140);
    } else if (!itemTitle && parts.length >= 1) {
      itemTitle = parts[0].slice(0, 140);
    }
  }

  const warrantyMonths = warrantyYearMatch
    ? Math.max(1, Math.min(240, Number(warrantyYearMatch[1]) * 12))
    : warrantyMonthMatch
      ? Math.max(1, Math.min(240, Number(warrantyMonthMatch[1])))
      : 24; // Danish statutory 2-year reklamationsret

  const returnDays = returnMatch ? Math.max(1, Math.min(365, Number(returnMatch[1]))) : null;

  return {
    merchant: (merchant || 'Ukendt butik').slice(0, 80),
    itemTitle: (itemTitle || 'Kvittering').slice(0, 140),
    amountDkk: parseDanishAmount(cleaned),
    purchaseDate: parsePurchaseDate(cleaned, todayIso),
    warrantyMonths,
    returnDays,
    notes: cleaned.slice(0, 600),
  };
}

export class ReceiptVaultService {
  constructor({ state, save, transact, now = () => new Date(), dataDirectory = null, fetchResource = fetchRecipeResource }) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.now = now;
    this.mediaDirectory = dataDirectory ? resolve(dataDirectory, 'receipt-media') : null;
    this.fetchResource = fetchResource;
  }

  list({ query = '', expiringWithinDays = null } = {}) {
    const todayIso = this.now().toISOString().slice(0, 10);
    const q = String(query || '').trim().toLowerCase();
    const maxDays = expiringWithinDays !== null && expiringWithinDays !== undefined && expiringWithinDays !== ''
      ? Math.max(1, Math.min(365, Math.round(Number(expiringWithinDays))))
      : null;

    return (this.state.receipts || [])
      .map(item => ({
        ...item,
        warrantyDaysRemaining: item.warrantyExpiresAt ? daysBetween(todayIso, item.warrantyExpiresAt) : null,
        returnDaysRemaining: item.returnExpiresAt ? daysBetween(todayIso, item.returnExpiresAt) : null,
      }))
      .filter(item => {
        if (q) {
          const hay = `${item.merchant} ${item.itemTitle} ${item.category} ${item.notes}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (maxDays !== null) {
          const warrantySoon = item.warrantyDaysRemaining !== null && item.warrantyDaysRemaining >= 0 && item.warrantyDaysRemaining <= maxDays;
          const returnSoon = item.returnDaysRemaining !== null && item.returnDaysRemaining >= 0 && item.returnDaysRemaining <= maxDays;
          if (!warrantySoon && !returnSoon) return false;
        }
        return true;
      });
  }

  expiringSoon({ warrantyDays = 30, returnDays = 7 } = {}) {
    const all = this.list();
    return all.filter(item => {
      const w = item.warrantyDaysRemaining;
      const r = item.returnDaysRemaining;
      return (w !== null && w >= 0 && w <= warrantyDays) || (r !== null && r >= 0 && r <= returnDays);
    });
  }

  async add(input) {
    return this.#add(input, []);
  }

  async #add({
    merchant,
    itemTitle,
    amountDkk = null,
    purchaseDate = null,
    warrantyMonths = 24,
    returnDays = null,
    category = 'general',
    notes = '',
    sourceChannel = 'manual',
    imageRefs = [],
  }, media) {
    const cleanMerchant = String(merchant || '').trim().slice(0, 80);
    const cleanTitle = String(itemTitle || '').trim().slice(0, 140);
    if (!cleanMerchant) throw new Error('Angiv butik eller forhandler til kvitteringen.');
    if (!cleanTitle) throw new Error('Angiv produktnavn eller beskrivelse til kvitteringen.');

    const cleanNotes = String(notes || '').trim().slice(0, 600);
    rejectSecrets(`${cleanMerchant} ${cleanTitle} ${cleanNotes}`);

    const todayIso = this.now().toISOString().slice(0, 10);
    const dateIso = purchaseDate ? String(purchaseDate).trim() : todayIso;
    const parsedDate = new Date(dateIso + 'T00:00:00Z');
    if (!ISO_DATE.test(dateIso) || !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== dateIso) throw new Error('Købsdato skal være YYYY-MM-DD.');

    const amount = amountDkk === null || amountDkk === undefined || amountDkk === ''
      ? null
      : Math.round(Number(amountDkk) * 100) / 100;
    if (amount !== null && (!Number.isFinite(amount) || amount <= 0)) {
      throw new Error('Beløb skal være et positivt tal i DKK.');
    }

    const months = Math.max(1, Math.min(240, Math.round(Number(warrantyMonths) || 24)));
    const retDays = returnDays === null || returnDays === undefined || returnDays === ''
      ? null
      : Math.max(1, Math.min(365, Math.round(Number(returnDays))));

    const record = {
      id: randomUUID(),
      merchant: cleanMerchant,
      itemTitle: cleanTitle,
      amountDkk: amount,
      purchaseDate: dateIso,
      warrantyMonths: months,
      warrantyExpiresAt: addMonthsIso(dateIso, months),
      returnDays: retDays,
      returnExpiresAt: retDays ? addDaysIso(dateIso, retDays) : null,
      category: String(category || 'general').trim().slice(0, 40) || 'general',
      notes: cleanNotes,
      sourceChannel: String(sourceChannel || 'manual').slice(0, 24),
      imageRefs: (Array.isArray(imageRefs) ? imageRefs : []).slice(0, 3).map(ref => String(ref).slice(0, 300)),
      media: (Array.isArray(media) ? media : []).slice(0, 3),
      createdAt: this.now().toISOString(),
    };

    return this.transact(['receipts'], async () => {
      this.state.receipts ||= [];
      if (this.state.receipts.length >= 500) {
        throw new Error('Kvitteringsboksen har nået grænsen på 500 poster.');
      }
      this.state.receipts.unshift(record);
      await this.save();
      return { ...record };
    });
  }

  async #storeDiscordAttachments(attachments = [], channelId = '') {
    if (!this.mediaDirectory || !Array.isArray(attachments) || !attachments.length) return [];
    await mkdir(this.mediaDirectory, { recursive: true, mode: 0o700 });
    const dirStat = await lstat(this.mediaDirectory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return [];

    const stored = [];
    for (const raw of attachments.slice(0, 3)) {
      const checked = discordImageAttachment(raw, { channelId });
      if (!checked) continue;
      try {
        const fetched = await this.fetchResource(checked.url, {
          allowedTypes: Object.keys(IMAGE_EXTENSIONS),
          maxBytes: MAX_RECIPE_IMAGE_BYTES,
          timeoutMs: 15_000,
        });
        if (!imageMatchesType(fetched.bytes, fetched.contentType)) continue;
        const ext = IMAGE_EXTENSIONS[fetched.contentType];
        if (!ext) continue;
        const id = randomUUID();
        const fileName = `${id}.${ext}`;
        await writeFile(join(this.mediaDirectory, fileName), fetched.bytes, { mode: 0o600 });
        stored.push({
          id,
          fileName,
          filename: checked.filename,
          contentType: fetched.contentType,
          size: fetched.bytes.length,
        });
      } catch {
        // Keep metadata capture working even if a single attachment download fails
      }
    }
    return stored;
  }

  async addFromUpload({
    itemTitle = '',
    merchant = '',
    amountDkk = null,
    purchaseDate = '',
    warrantyMonths = null,
    notes = '',
    fileName = 'kvittering',
    contentType = '',
    dataBase64 = '',
    ocrExtractor = null,
  } = {}) {
    if (!this.mediaDirectory) throw new Error('Lokal billedlagring er ikke aktiveret.');
    const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
    const ext = IMAGE_EXTENSIONS[mime];
    if (!ext) throw new Error('Kun JPEG, PNG og WebP billeder er tilladt.');
    const rawB64 = String(dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!rawB64) throw new Error('Manglende billeddata.');
    const bytes = Buffer.from(rawB64, 'base64');
    if (!bytes.length || bytes.length > MAX_RECIPE_IMAGE_BYTES) {
      throw new Error('Billedet er tomt eller overskrider maksstørrelsen.');
    }
    if (!imageMatchesType(bytes, mime)) {
      throw new Error('Filens indhold matcher ikke den angivne billedtype.');
    }

    // Optional AI vision OCR when explicitly requested and available, plus deterministic text parsing fallback
    let ocrMeta = {};
    if (typeof ocrExtractor === 'function') {
      try {
        const extracted = await ocrExtractor({ contentType: mime, dataBase64: rawB64 });
        if (extracted && typeof extracted === 'object') ocrMeta = extracted;
      } catch { /* Graceful fallback to deterministic parsing */ }
    }
    const hintText = [merchant, itemTitle, notes].filter(Boolean).join(' - ');
    const parsed = hintText ? parseReceiptText(hintText) : {};

    const finalMerchant = String(merchant || ocrMeta.merchant || parsed.merchant || '').trim() || 'Ukendt butik';
    const finalTitle = String(itemTitle || ocrMeta.itemTitle || parsed.itemTitle || finalMerchant || 'Kvittering').trim();
    const finalAmount = amountDkk !== null && amountDkk !== '' && amountDkk !== undefined
      ? amountDkk
      : (ocrMeta.amountDkk ?? parsed.amountDkk ?? null);
    const finalDate = String(purchaseDate || ocrMeta.purchaseDate || parsed.purchaseDate || '').trim() || null;
    const finalWarranty = warrantyMonths || ocrMeta.warrantyMonths || parsed.warrantyMonths || 24;

    await mkdir(this.mediaDirectory, { recursive: true, mode: 0o700 });
    const dirStat = await lstat(this.mediaDirectory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      throw new Error('Ugyldig lokal kvitteringsmappe.');
    }
    const id = randomUUID();
    const storedName = `${id}.${ext}`;
    const target = join(this.mediaDirectory, storedName);
    await writeFile(target, bytes, { mode: 0o600 });
    try {
      return await this.#add({
        itemTitle: finalTitle,
        merchant: finalMerchant,
        amountDkk: finalAmount,
        purchaseDate: finalDate,
        warrantyMonths: finalWarranty,
        notes: String(notes || ocrMeta.notes || '').trim(),
        sourceChannel: 'web',
      }, [{
        id,
        fileName: storedName,
        filename: String(fileName || storedName).slice(0, 120),
        contentType: mime,
        size: bytes.length,
      }]);
    } catch (error) {
      await unlink(target).catch(() => {});
      throw error;
    }
  }

  async media(receiptId, mediaId) {
    if (!this.mediaDirectory || !UUID.test(String(receiptId || '')) || !UUID.test(String(mediaId || ''))) {
      throw new Error('Kvitteringsbilledet blev ikke fundet.');
    }
    const receipt = (this.state.receipts || []).find(item => item.id === receiptId);
    const entry = receipt?.media?.find(item => item.id === mediaId);
    const ext = entry ? IMAGE_EXTENSIONS[entry.contentType] : null;
    if (!entry || !ext) throw new Error('Kvitteringsbilledet blev ikke fundet.');
    const target = resolve(this.mediaDirectory, `${entry.id}.${ext}`);
    if (dirname(target) !== this.mediaDirectory) throw new Error('Ugyldig billedsti.');
    const stat = await lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Kvitteringsbilledet blev ikke fundet.');
    return {
      contentType: entry.contentType,
      filename: entry.filename || `${entry.id}.${ext}`,
      bytes: await readFile(target),
    };
  }

  async captureFromDiscord({ message, metadata = {}, ocrText = '' }) {
    const combined = [String(message || '').trim(), String(ocrText || '').trim()].filter(Boolean).join('\n');
    const parsed = parseReceiptText(combined, { now: this.now() });
    const imageRefs = (Array.isArray(metadata.attachments) ? metadata.attachments : [])
      .map(att => att?.filename || att?.id || '')
      .filter(Boolean);
    const media = await this.#storeDiscordAttachments(metadata.attachments, metadata.channelId);
    return this.#add({
      ...parsed,
      sourceChannel: 'discord',
      imageRefs,
    }, media);
  }

  // Only run the full sweep during startup, before new captures can write files.
  async recoverMedia() {
    if (!this.mediaDirectory || !Array.isArray(this.state.receipts)) return;
    let stat;
    try { stat = await lstat(this.mediaDirectory); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Ugyldig billedmappe.');
    const referenced = new Set((this.state.receipts || []).flatMap(receipt =>
      (receipt.media || []).map(entry => entry.id + '.' + IMAGE_EXTENSIONS[entry.contentType])));
    for (const entry of await readdir(this.mediaDirectory, { withFileTypes: true })) {
      const [id, ext, extra] = entry.name.split('.');
      if (entry.isFile() && UUID.test(id) && Object.values(IMAGE_EXTENSIONS).includes(ext) &&
          extra === undefined && !referenced.has(entry.name)) await unlink(join(this.mediaDirectory, entry.name));
    }
  }

  async remove(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('Angiv kvitterings-ID.');
    const result = await this.transact(['receipts'], async () => {
      this.state.receipts ||= [];
      const idx = this.state.receipts.findIndex(item => item.id === cleanId);
      if (idx === -1) throw new Error('Kvitteringen blev ikke fundet.');
      const [removed] = this.state.receipts.splice(idx, 1);
      await this.save();
      return { removed };
    });
    if (this.mediaDirectory && result.removed.media?.length) {
      const dir = await lstat(this.mediaDirectory).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (dir && (!dir.isDirectory() || dir.isSymbolicLink())) throw new Error('Ugyldig billedmappe.');
      for (const entry of result.removed.media) {
        const ext = IMAGE_EXTENSIONS[entry.contentType];
        if (!dir || !UUID.test(entry.id) || !ext || this.state.receipts.some(receipt =>
          receipt.media?.some(other => other.id === entry.id && other.contentType === entry.contentType))) continue;
        await unlink(join(this.mediaDirectory, entry.id + '.' + ext)).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
    }
    return result;
  }
}

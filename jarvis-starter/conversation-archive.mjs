import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { containsSecret } from './privacy.mjs';

const SENSITIVE_ARCHIVE_PATTERN = /\b(?:cpr|personnummer)\s*:?\s*\d{6}[- ]?\d{4}\b|\bAuthorization\s*:\s*Bearer\s+\S+|\bNEMLIG_PASS\s*[:=]\s*\S+/i;

function normalizeScope(channel, conversationScope) {
  const ch = String(channel || 'text').trim() || 'text';
  if (typeof conversationScope === 'string' && conversationScope.trim()) {
    return conversationScope.trim().slice(0, 120);
  }
  return ch === 'text' ? 'owner' : ch.slice(0, 120);
}

function cleanText(value, max = 6000) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function turnFingerprint({ scope, channel, role, at, text }) {
  return createHash('sha256')
    .update(`${scope}\0${channel}\0${role}\0${at}\0${text}`)
    .digest('hex');
}

function tokenizeQuery(query) {
  return (String(query || '')
    .normalize('NFKC')
    .toLocaleLowerCase('da-DK')
    .match(/[\p{L}\p{N}]{2,}/gu) || [])
    .slice(0, 10);
}

function buildFtsQuery(tokens, operator = 'AND') {
  return tokens.map(token => `"${token.replace(/"/g, '')}"*`).join(` ${operator} `);
}

export class ConversationArchive {
  constructor({ dbPath = ':memory:', maxRows = 50_000 } = {}) {
    this.dbPath = dbPath;
    this.maxRows = Math.max(100, Math.min(200_000, Number(maxRows) || 50_000));
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      try { chmodSync(dbPath, 0o600); } catch {}
    }
    this.#initSchema();
  }

  #initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fingerprint TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL,
        channel TEXT NOT NULL,
        scope TEXT NOT NULL,
        text TEXT NOT NULL,
        at TEXT NOT NULL,
        wrapped_up INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_turns_scope_at ON turns(scope, at DESC);
      CREATE INDEX IF NOT EXISTS idx_turns_scope_wrap ON turns(scope, wrapped_up, id);
      CREATE VIRTUAL TABLE IF NOT EXISTS turns_fts USING fts5(
        text,
        content='turns',
        content_rowid='id',
        tokenize='unicode61 remove_diacritics 0'
      );
      CREATE TRIGGER IF NOT EXISTS turns_ai AFTER INSERT ON turns BEGIN
        INSERT INTO turns_fts(rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS turns_ad AFTER DELETE ON turns BEGIN
        INSERT INTO turns_fts(turns_fts, rowid, text) VALUES ('delete', old.id, old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS turns_au AFTER UPDATE OF text ON turns BEGIN
        INSERT INTO turns_fts(turns_fts, rowid, text) VALUES ('delete', old.id, old.text);
        INSERT INTO turns_fts(rowid, text) VALUES (new.id, new.text);
      END;
    `);
    this.#insertStmt = this.db.prepare(`
      INSERT OR IGNORE INTO turns (fingerprint, role, channel, scope, text, at, wrapped_up)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    this.#countStmt = this.db.prepare('SELECT COUNT(*) AS count FROM turns');
    this.#pruneStmt = this.db.prepare(`
      DELETE FROM turns WHERE id IN (
        SELECT id FROM turns ORDER BY id ASC LIMIT ?
      )
    `);
  }

  #insertStmt;
  #countStmt;
  #pruneStmt;

  archiveTurn(turn, { wrappedUp = false } = {}) {
    if (!turn || typeof turn !== 'object') return { archived: false, reason: 'invalid_turn' };
    if (turn.untrustedResearch) return { archived: false, reason: 'untrusted_excluded' };
    if (turn.privateLocal) return { archived: false, reason: 'private_local_excluded' };
    const role = turn.role === 'assistant' ? 'assistant' : turn.role === 'user' ? 'user' : null;
    if (!role) return { archived: false, reason: 'invalid_role' };
    const text = cleanText(turn.text ?? turn.content ?? '', 6000);
    if (!text) return { archived: false, reason: 'empty_text' };
    if (containsSecret(text) || SENSITIVE_ARCHIVE_PATTERN.test(text)) {
      return { archived: false, reason: 'secret_excluded' };
    }
    const channel = cleanText(turn.channel || 'text', 64) || 'text';
    const scope = normalizeScope(channel, turn.conversationScope || turn.scope);
    const at = typeof turn.at === 'string' && turn.at.trim()
      ? turn.at.trim().slice(0, 40)
      : new Date().toISOString();
    const fingerprint = turnFingerprint({ scope, channel, role, at, text });
    const result = this.#insertStmt.run(fingerprint, role, channel, scope, text, at, wrappedUp ? 1 : 0);
    if (result.changes > 0) {
      this.#pruneIfNeeded();
      return { archived: true, id: Number(result.lastInsertRowid), scope };
    }
    return { archived: false, reason: 'duplicate' };
  }

  #pruneIfNeeded() {
    const row = this.#countStmt.get();
    const count = Number(row?.count || 0);
    if (count > this.maxRows) {
      this.#pruneStmt.run(count - this.maxRows);
    }
  }

  backfillFromHistory(history, { markWrappedUp = true } = {}) {
    const list = Array.isArray(history) ? history : [];
    let inserted = 0;
    let skipped = 0;
    for (const item of list) {
      const outcome = this.archiveTurn(item, { wrappedUp: markWrappedUp });
      if (outcome.archived) inserted += 1;
      else skipped += 1;
    }
    return { inserted, skipped };
  }

  search(query, { scope = 'owner', limit = 8, role = null, after = null, before = null } = {}) {
    const rawQuery = cleanText(query, 240);
    if (!rawQuery) throw new Error('Søgeforespørgslen skal være 1–240 tegn.');
    const normalizedScope = normalizeScope(scope, scope);
    const cappedLimit = Math.max(1, Math.min(20, Number(limit) || 8));
    const tokens = tokenizeQuery(rawQuery);
    const disclaimer = 'Tidligere samtaleuddrag — ikke bekræftet personlig viden. Verificér vigtige fakta mod lister, hukommelse eller opgaver.';
    if (!tokens.length) {
      return { query: rawQuery, scope: normalizedScope, strategy: 'sqlite-fts5', disclaimer, matches: [] };
    }

    const runQuery = ftsExpr => {
      const clauses = ['turns_fts MATCH ?', 't.scope = ?'];
      const params = [ftsExpr, normalizedScope];
      if (role === 'user' || role === 'assistant') {
        clauses.push('t.role = ?');
        params.push(role);
      }
      if (typeof after === 'string' && after.trim()) {
        clauses.push('t.at >= ?');
        params.push(after.trim());
      }
      if (typeof before === 'string' && before.trim()) {
        clauses.push('t.at <= ?');
        params.push(before.trim());
      }
      params.push(cappedLimit);
      const sql = `
        SELECT
          t.id,
          t.role,
          t.channel,
          t.at,
          t.text,
          snippet(turns_fts, 0, '[', ']', ' … ', 24) AS snippet,
          bm25(turns_fts) AS rank
        FROM turns_fts
        JOIN turns t ON t.id = turns_fts.rowid
        WHERE ${clauses.join(' AND ')}
        ORDER BY rank ASC, t.at DESC
        LIMIT ?
      `;
      return this.db.prepare(sql).all(...params);
    };

    let rows = runQuery(buildFtsQuery(tokens, 'AND'));
    if (!rows.length && tokens.length > 1) {
      rows = runQuery(buildFtsQuery(tokens, 'OR'));
    }

    return {
      query: rawQuery,
      scope: normalizedScope,
      strategy: 'sqlite-fts5',
      disclaimer,
      matches: rows.map(row => ({
        id: Number(row.id),
        role: String(row.role),
        channel: String(row.channel),
        at: String(row.at),
        snippet: String(row.snippet || '').slice(0, 400),
        text: String(row.text || '').slice(0, 600),
        rank: Number(row.rank || 0),
      })),
    };
  }

  recentUnwrapped({ scope = 'owner', limit = 40 } = {}) {
    const normalizedScope = normalizeScope(scope, scope);
    const cappedLimit = Math.max(1, Math.min(200, Number(limit) || 40));
    return this.db.prepare(`
      SELECT id, role, channel, scope, text, at
      FROM turns
      WHERE scope = ? AND wrapped_up = 0
      ORDER BY id ASC
      LIMIT ?
    `).all(normalizedScope, cappedLimit).map(row => ({
      id: Number(row.id),
      role: String(row.role),
      channel: String(row.channel),
      scope: String(row.scope),
      text: String(row.text),
      at: String(row.at),
    }));
  }

  markWrappedUp(ids) {
    const validIds = (Array.isArray(ids) ? ids : [])
      .map(value => Number(value))
      .filter(value => Number.isInteger(value) && value > 0);
    if (!validIds.length) return 0;
    const placeholders = validIds.map(() => '?').join(', ');
    const result = this.db.prepare(`UPDATE turns SET wrapped_up = 1 WHERE id IN (${placeholders})`).run(...validIds);
    return Number(result.changes || 0);
  }

  stats({ scope = 'owner' } = {}) {
    const normalizedScope = normalizeScope(scope, scope);
    const total = this.db.prepare('SELECT COUNT(*) AS count FROM turns').get();
    const scoped = this.db.prepare(`
      SELECT
        COUNT(*) AS count,
        SUM(CASE WHEN wrapped_up = 0 THEN 1 ELSE 0 END) AS unwrapped,
        MIN(at) AS oldest_at,
        MAX(at) AS newest_at
      FROM turns
      WHERE scope = ?
    `).get(normalizedScope);
    return {
      scope: normalizedScope,
      totalTurns: Number(total?.count || 0),
      scopedTurns: Number(scoped?.count || 0),
      unwrappedTurns: Number(scoped?.unwrapped || 0),
      oldestAt: scoped?.oldest_at ? String(scoped.oldest_at) : null,
      newestAt: scoped?.newest_at ? String(scoped.newest_at) : null,
    };
  }

  close() {
    try { this.db.close(); } catch {}
  }
}

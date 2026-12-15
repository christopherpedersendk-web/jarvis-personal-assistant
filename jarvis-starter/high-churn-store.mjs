// P2-3: SQLite WAL store for high-churn operational state (actionJournal, agentHub.tasks, pulse).
// Zero runtime npm dependencies (uses Node 22+ built-in node:sqlite DatabaseSync).

import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class HighChurnStore {
  constructor({ dbPath = ':memory:' } = {}) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      try { chmodSync(dbPath, 0o600); } catch {}
    }
    this.closed = false;
    this.#initSchema();
  }

  #initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS action_journal (
        id TEXT PRIMARY KEY,
        tool TEXT NOT NULL,
        channel TEXT NOT NULL,
        status TEXT NOT NULL,
        at TEXT NOT NULL,
        finished_at TEXT,
        call_id TEXT,
        basis_hash TEXT,
        note TEXT,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_action_journal_status ON action_journal(status, at);

      CREATE TABLE IF NOT EXISTS agent_tasks (
        id TEXT PRIMARY KEY,
        chain_id TEXT,
        step_index INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        agent_name TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_tasks_chain ON agent_tasks(chain_id, step_index);
      CREATE INDEX IF NOT EXISTS idx_agent_tasks_status ON agent_tasks(status, updated_at);

      CREATE TABLE IF NOT EXISTS pulse_items (
        id TEXT PRIMARY KEY,
        kind TEXT,
        status TEXT NOT NULL,
        priority TEXT,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pulse_status ON pulse_items(status, updated_at);
    `);
  }

  upsertAction(entry) {
    if (this.closed || !entry?.id) return;
    const stmt = this.db.prepare(`
      INSERT INTO action_journal (id, tool, channel, status, at, finished_at, call_id, basis_hash, note, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        finished_at = excluded.finished_at,
        note = excluded.note,
        payload_json = excluded.payload_json
    `);
    stmt.run(
      String(entry.id),
      String(entry.tool || ''),
      String(entry.channel || ''),
      String(entry.status || 'unknown'),
      String(entry.at || new Date().toISOString()),
      entry.finishedAt ? String(entry.finishedAt) : null,
      entry.callId ? String(entry.callId) : null,
      entry.basisHash ? String(entry.basisHash) : null,
      entry.note ? String(entry.note) : null,
      JSON.stringify(entry),
    );
  }

  syncActionJournal(entries = []) {
    if (this.closed || !Array.isArray(entries)) return;
    for (const e of entries) this.upsertAction(e);
  }

  listActions({ limit = 100, status = null } = {}) {
    if (this.closed) return [];
    const lim = Math.max(1, Math.min(2000, Number(limit) || 100));
    const rows = status
      ? this.db.prepare('SELECT payload_json FROM action_journal WHERE status = ? ORDER BY at DESC LIMIT ?').all(String(status), lim)
      : this.db.prepare('SELECT payload_json FROM action_journal ORDER BY at DESC LIMIT ?').all(lim);
    return rows.map(r => JSON.parse(r.payload_json));
  }

  upsertAgentTask(task) {
    if (this.closed || !task?.id) return;
    const nowIso = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO agent_tasks (id, chain_id, step_index, status, agent_name, created_at, updated_at, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json
    `);
    stmt.run(
      String(task.id),
      task.chainId ? String(task.chainId) : null,
      Number(task.stepIndex) || 0,
      String(task.status || 'queued'),
      String(task.assignedPeerName || task.assignedKind || ''),
      String(task.createdAt || nowIso),
      String(task.updatedAt || nowIso),
      JSON.stringify(task),
    );
  }

  syncAgentTasks(tasks = []) {
    if (this.closed || !Array.isArray(tasks)) return;
    for (const t of tasks) this.upsertAgentTask(t);
  }

  listAgentTasks({ limit = 100, chainId = null } = {}) {
    if (this.closed) return [];
    const lim = Math.max(1, Math.min(1000, Number(limit) || 100));
    const rows = chainId
      ? this.db.prepare('SELECT payload_json FROM agent_tasks WHERE chain_id = ? ORDER BY step_index ASC LIMIT ?').all(String(chainId), lim)
      : this.db.prepare('SELECT payload_json FROM agent_tasks ORDER BY updated_at DESC LIMIT ?').all(lim);
    return rows.map(r => JSON.parse(r.payload_json));
  }

  syncPulse(pulseState) {
    if (this.closed || !pulseState || typeof pulseState !== 'object') return;
    const items = Array.isArray(pulseState.items) ? pulseState.items : [];
    const nowIso = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO pulse_items (id, kind, status, priority, updated_at, payload_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        priority = excluded.priority,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json
    `);
    for (const item of items) {
      if (!item?.id) continue;
      stmt.run(
        String(item.id),
        String(item.kind || 'general'),
        String(item.status || 'open'),
        String(item.priority || 'normal'),
        String(item.updatedAt || item.createdAt || nowIso),
        JSON.stringify(item),
      );
    }
  }

  listPulse({ limit = 100, status = null } = {}) {
    if (this.closed) return [];
    const lim = Math.max(1, Math.min(1000, Number(limit) || 100));
    const rows = status
      ? this.db.prepare('SELECT payload_json FROM pulse_items WHERE status = ? ORDER BY updated_at DESC LIMIT ?').all(String(status), lim)
      : this.db.prepare('SELECT payload_json FROM pulse_items ORDER BY updated_at DESC LIMIT ?').all(lim);
    return rows.map(r => JSON.parse(r.payload_json));
  }

  stats() {
    if (this.closed) return { closed: true };
    const actions = this.db.prepare('SELECT COUNT(*) AS c FROM action_journal').get().c;
    const tasks = this.db.prepare('SELECT COUNT(*) AS c FROM agent_tasks').get().c;
    const pulse = this.db.prepare('SELECT COUNT(*) AS c FROM pulse_items').get().c;
    const journalMode = this.db.prepare('PRAGMA journal_mode').get()?.journal_mode || 'unknown';
    let bytes = 0;
    if (this.dbPath !== ':memory:') {
      try { bytes = statSync(this.dbPath).size; } catch {}
    }
    return {
      journalMode,
      bytes,
      counts: { actionJournal: actions, agentTasks: tasks, pulseItems: pulse },
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.db.close(); } catch {}
  }
}

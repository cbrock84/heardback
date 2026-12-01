// A db adapter over Node's built-in SQLite (node:sqlite, Node 22.5+). Also used by the tests.
// For Postgres, convert "?" to $1..$n and use RETURNING id in insert().
import { DatabaseSync } from 'node:sqlite';

export function sqliteDb(path = ':memory:') {
  const d = new DatabaseSync(path);
  d.exec('PRAGMA foreign_keys = ON');
  const norm = p => p.map(v => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
  return {
    raw: d,
    all: async (sql, p = []) => d.prepare(sql).all(...norm(p)).map(r => ({ ...r })),
    first: async (sql, p = []) => { const r = d.prepare(sql).get(...norm(p)); return r ? { ...r } : null; },
    run: async (sql, p = []) => ({ changes: Number(d.prepare(sql).run(...norm(p)).changes) }),
    insert: async (sql, p = []) => Number(d.prepare(sql).run(...norm(p)).lastInsertRowid),
  };
}

/** An in-memory object store with the files adapter's shape. */
export function memoryFiles() {
  const m = new Map();
  return {
    map: m,
    put: async (key, bytes, contentType) => { m.set(key, { body: bytes, contentType }); },
    get: async key => m.get(key) ?? null,
    delete: async key => { m.delete(key); },
  };
}

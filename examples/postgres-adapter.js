// A db adapter for Postgres. `client` is anything with query(text, params) -> { rows, rowCount }:
// node-postgres (pg.Pool), PGlite, or a serverless driver in pool mode.
export function postgresDb(client) {
  const pg = sql => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  return {
    all: async (sql, p = []) => (await client.query(pg(sql), p)).rows,
    first: async (sql, p = []) => (await client.query(pg(sql), p)).rows[0] ?? null,
    run: async (sql, p = []) => { const r = await client.query(pg(sql), p); return { changes: r.rowCount ?? r.affectedRows ?? 0 }; },
    insert: async (sql, p = []) => Number((await client.query(`${pg(sql)} RETURNING id`, p)).rows[0].id),
  };
}

import { createRequire } from 'node:module';

// A real SQLite database (Node's built-in node:sqlite) behind the slice of
// the Workers D1 binding the app uses, so raw D1 SQL runs exactly as written.
//
// Vite 5 does not know the node:sqlite builtin, so it is loaded through
// require; the installed @types/node predates it, hence the structural type.
interface SqliteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => { prepare(sql: string): SqliteStatement };
};

export type D1Stmt = { bind(...v: unknown[]): D1Stmt; first(): Promise<unknown>; run(): Promise<unknown> };

export function sqliteD1() {
  const raw = new DatabaseSync(':memory:');
  return {
    /** Direct access for assertions. */
    raw,
    prepare(sql: string): D1Stmt {
      let params: unknown[] = [];
      const stmt: D1Stmt = {
        bind(...values) {
          params = values;
          return stmt;
        },
        async first() {
          return raw.prepare(sql).get(...params) ?? null;
        },
        async run() {
          raw.prepare(sql).run(...params);
          return { success: true };
        },
      };
      return stmt;
    },
  };
}

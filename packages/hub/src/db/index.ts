import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

export type Db = Database.Database;

/**
 * Open (and if necessary create) the hub database.
 *
 * `synchronous = FULL` is set in the schema and deliberately not relaxed.
 * Rule 6 requires a captured payment to survive a power cut, and WAL's default
 * NORMAL can lose the last commits on power loss. A coffee shop does a few
 * writes a minute — the cost is irrelevant and the guarantee is the point.
 */
export function openDb(path: string): Db {
  const fresh = path === ':memory:' || !existsAndHasTables(path);
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = FULL');
  if (fresh) db.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));
  return db;
}

function existsAndHasTables(path: string): boolean {
  try {
    const probe = new Database(path, { readonly: true, fileMustExist: true });
    const row = probe
      .prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='shop'`)
      .get() as { n: number };
    probe.close();
    return row.n > 0;
  } catch {
    return false;
  }
}

/**
 * Back up a live database safely.
 *
 * `VACUUM INTO` takes a consistent snapshot of a WAL database and rebuilds the
 * file. Copying the `.db` file directly is the classic way to produce a backup
 * that restores to a corrupt or stale database, and is never done here.
 *
 * Rebuilding also means freed pages holding deleted customer names do not
 * survive into the backup — relevant to rule 16.
 */
export function backupTo(db: Db, destPath: string): void {
  db.prepare('VACUUM INTO ?').run(destPath);
}

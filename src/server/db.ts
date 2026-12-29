import Database from 'better-sqlite3';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { LibraryFolders, SubtitleOptions } from '../shared/api.ts';

export type Db = Database.Database;

/** Only ever add to the end. Position in the list is the version of the database. */
const MIGRATIONS = [
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;

  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_admin INTEGER NOT NULL,
    checked_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    url TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    abilities TEXT,
    checked_at INTEGER,
    error TEXT
  ) STRICT;
  `,
  `
  CREATE TABLE downloads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hashes TEXT NOT NULL,
    kind TEXT NOT NULL,
    title_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    year INTEGER,
    poster TEXT,
    seasons TEXT NOT NULL,
    episodes TEXT NOT NULL,
    complete INTEGER NOT NULL,
    release TEXT NOT NULL,
    source TEXT NOT NULL,
    size INTEGER,
    added_by TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    finished_at INTEGER,
    state TEXT NOT NULL
  ) STRICT;
  CREATE INDEX downloads_title ON downloads(kind, title_id);
  `,
  `
  ALTER TABLE downloads ADD COLUMN import_state TEXT;
  ALTER TABLE downloads ADD COLUMN import_error TEXT;
  ALTER TABLE downloads ADD COLUMN imported TEXT NOT NULL DEFAULT '[]';
  `,
  `
  CREATE TABLE subtitles (
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    language TEXT NOT NULL,
    title_id INTEGER NOT NULL,
    season INTEGER,
    episode INTEGER,
    release TEXT NOT NULL,
    size INTEGER NOT NULL,
    state TEXT NOT NULL,
    saved TEXT,
    tries INTEGER NOT NULL,
    next_at INTEGER NOT NULL,
    PRIMARY KEY (kind, path, language)
  ) STRICT;
  `,
  // JSON with the rules of a site and what the person filled in.
  'ALTER TABLE sources ADD COLUMN site TEXT;',
];

export function openDb(file: string): Db {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  // Keys to the other services are inside.
  if (file !== ':memory:') chmodSync(file, 0o600);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version > MIGRATIONS.length) throw new Error('The database was made by a newer version of Stackr.');
  db.transaction(() => {
    for (const migration of MIGRATIONS.slice(version)) db.exec(migration);
    db.pragma(`user_version = ${MIGRATIONS.length}`);
  })();
  return db;
}

export interface SettingValues {
  jellyfin: { url: string; serverId: string; name: string; apiKey: string };
  tmdb: { key: string };
  qbittorrent: { url: string; name: string; password: string };
  options: { verifyPeers?: boolean | undefined; trackers?: string[] | undefined };
  library: LibraryFolders;
  opensubtitles: { apiKey: string; name: string; password: string } & SubtitleOptions;
}

export class Settings {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  get<K extends keyof SettingValues>(key: K): SettingValues[K] | null {
    const row = this.#db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as SettingValues[K]) : null;
  }

  set<K extends keyof SettingValues>(key: K, value: SettingValues[K]): void {
    this.#db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }
  remove(key: keyof SettingValues): void {
    this.#db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }
}

import { createHash, randomBytes } from 'node:crypto';
import type { Me } from '../shared/api.ts';
import type { Db } from './db.ts';
import { AppError } from './errors.ts';
import type { Jellyfin, JellyfinUser } from './jellyfin.ts';

const DAY = 24 * 60 * 60_000;
export const SESSION_MS = 30 * DAY;
const RECHECK_MS = 10 * 60_000;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

interface UserRow {
  id: string;
  name: string;
  is_admin: number;
  checked_at: number;
  expires_at: number;
}

/** People come from Jellyfin. Stackr only remembers who they are and that they signed in. */
export class Accounts {
  readonly #db: Db;
  readonly #jellyfin: Jellyfin;
  readonly #checks = new Map<string, Promise<void>>();

  constructor(db: Db, jellyfin: Jellyfin) {
    this.#db = db;
    this.#jellyfin = jellyfin;
  }

  /** Returns the token for the cookie. Only its hash is stored. */
  open(user: JellyfinUser): string {
    if (user.isDisabled) throw new AppError(401, 'login-wrong');
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.#db.transaction(() => {
      this.#db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
      this.#save(user);
      this.#db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(hash(token), user.id, now, now + SESSION_MS);
    })();
    return token;
  }

  #save(user: JellyfinUser): void {
    const now = Date.now();
    this.#db
      .prepare(
        `INSERT INTO users (id, name, is_admin, checked_at, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, is_admin = excluded.is_admin, checked_at = excluded.checked_at`,
      )
      .run(user.id, user.name, user.isAdmin ? 1 : 0, now, now);
  }

  close(token: string): void {
    this.#db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(token));
  }

  closeAll(): void {
    this.#db.prepare('DELETE FROM sessions').run();
  }

  #find(token: string): UserRow | undefined {
    return this.#db
      .prepare('SELECT users.id, name, is_admin, checked_at, expires_at FROM sessions JOIN users ON users.id = user_id WHERE token_hash = ? AND expires_at > ?')
      .get(hash(token), Date.now()) as UserRow | undefined;
  }

  /** `renewed` says the cookie should be sent again with a later end. */
  async who(token: string): Promise<{ me: Me; renewed: boolean } | null> {
    let row = this.#find(token);
    if (!row) return null;
    if (row.checked_at < Date.now() - RECHECK_MS) {
      await this.#recheck(row.id);
      row = this.#find(token);
      if (!row) return null;
    }
    const renewed = row.expires_at < Date.now() + SESSION_MS - DAY;
    if (renewed) this.#db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() + SESSION_MS, hash(token));
    return { me: { id: row.id, name: row.name, isAdmin: row.is_admin === 1 }, renewed };
  }

  /** Somebody removed, blocked or no longer an administrator in Jellyfin must lose the same thing here. */
  #recheck(id: string): Promise<void> {
    const running = this.#checks.get(id);
    if (running) return running;
    const check = (async () => {
      try {
        const user = await this.#jellyfin.user(id);
        if (!user || user.isDisabled) this.#db.prepare('DELETE FROM users WHERE id = ?').run(id);
        else this.#save(user);
      } catch {
        // Jellyfin is restarting or gone. People stay signed in and the next request tries again in a minute.
        this.#db.prepare('UPDATE users SET checked_at = ? WHERE id = ?').run(Date.now() - RECHECK_MS + 60_000, id);
      }
    })().finally(() => this.#checks.delete(id));
    this.#checks.set(id, check);
    return check;
  }
}

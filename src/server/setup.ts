import { randomInt, timingSafeEqual } from 'node:crypto';
import type { SettingValues, Settings } from './db.ts';
import { AppError } from './errors.ts';
import { connect, dropKey, findServer, type JellyfinUser } from './jellyfin.ts';
import type { Tmdb } from './tmdb.ts';

// Without letters and digits that look alike.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface SetupInput {
  code: string;
  jellyfinUrl: string;
  username: string;
  password: string;
  tmdbKey: string;
}

/** Until the setup is done, anybody who opens the page could take the application. The code in the log stops them. */
export class Setup {
  readonly code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  readonly #settings: Settings;
  readonly #tmdb: Tmdb;
  #running = false;

  constructor(settings: Settings, tmdb: Tmdb) {
    this.#settings = settings;
    this.#tmdb = tmdb;
  }

  get needed(): boolean {
    return !this.#settings.get('jellyfin');
  }

  checkCode(typed: string): void {
    if (!this.needed) throw new AppError(409, 'setup-done');
    const code = Buffer.from(typed.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    const right = Buffer.from(this.code);
    if (code.length !== right.length || !timingSafeEqual(code, right)) throw new AppError(403, 'setup-code-wrong');
  }

  async finish(input: SetupInput): Promise<JellyfinUser> {
    this.checkCode(input.code);
    if (this.#running) throw new AppError(409, 'setup-done');
    this.#running = true;
    try {
      // The key in Jellyfin is made last, so a mistake elsewhere leaves nothing behind.
      await this.#tmdb.checkKey(input.tmdbKey);
      const { user, settings } = await connect(await findServer(input.jellyfinUrl), input.username, input.password);
      this.#settings.set('tmdb', { key: input.tmdbKey });
      this.#settings.set('jellyfin', settings);
      return user;
    } finally {
      this.#running = false;
    }
  }

  /** Moves to another address or server, or makes a new key. */
  async reconnect(url: string, username: string, password: string): Promise<JellyfinUser> {
    const { user, settings } = await connect(await findServer(url), username, password);
    const old = this.#settings.get('jellyfin') as SettingValues['jellyfin'];
    this.#settings.set('jellyfin', settings);
    await dropKey(old);
    return user;
  }
}

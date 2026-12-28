/** Remembers answers for a while. Two askers of the same thing at the same time share one request. */
export class Cache {
  readonly #entries = new Map<string, { expires: number; value: Promise<unknown> }>();
  readonly #limit: number;

  constructor(limit = 500) {
    this.#limit = limit;
  }

  get<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const known = this.#entries.get(key);
    if (known && known.expires > Date.now()) return known.value as Promise<T>;
    const value = load();
    const entry = { expires: Date.now() + ttlMs, value };
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    // A failure must not be remembered.
    value.catch(() => this.#entries.get(key) === entry && this.#entries.delete(key));
    if (this.#entries.size > this.#limit) this.#entries.delete(this.#entries.keys().next().value!);
    return value;
  }

  clear(): void {
    this.#entries.clear();
  }
}

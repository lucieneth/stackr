import { AppError } from './errors.ts';

/** Slows down guessing. It lives in memory, a restart forgets it. */
export class Limiter {
  readonly #max: number;
  readonly #windowMs: number;
  readonly #failures = new Map<string, number[]>();

  constructor(max: number, windowMs: number) {
    this.#max = max;
    this.#windowMs = windowMs;
  }

  #recent(key: string): number[] {
    const since = Date.now() - this.#windowMs;
    return (this.#failures.get(key) ?? []).filter((time) => time > since);
  }

  /** Counts the attempt before it is made, so many at once don't get through. */
  take(key: string): void {
    const recent = this.#recent(key);
    if (recent.length >= this.#max) throw new AppError(429, 'too-many-attempts');
    if (this.#failures.size > 10_000) this.#failures.clear();
    this.#failures.set(key, [...recent, Date.now()]);
  }

  forgive(key: string): void {
    this.#failures.delete(key);
  }
}

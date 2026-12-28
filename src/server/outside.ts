/** Requests to other services. They can be slow, huge or gone, and none of that may hurt Stackr. */

export type OutsideProblem = 'unreachable' | 'timeout' | 'too-big';

export class OutsideError extends Error {
  readonly problem: OutsideProblem;
  constructor(problem: OutsideProblem) {
    super(problem);
    this.problem = problem;
  }
}

export interface OutsideAnswer {
  status: number;
  /** Where the request ended after redirects. */
  url: string;
  text: string;
  headers: Headers;
}

interface Options {
  method?: string;
  headers?: Record<string, string>;
  body?: string | FormData;
  /** Off for requests with a password in them. */
  follow?: boolean;
  /** For when nobody waits for the answer any more. */
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  maxBytes?: number;
}

/** The address is never part of an error, because it can have a key in it. */
export async function ask(url: string, options: Options = {}): Promise<OutsideAnswer> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  try {
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: { 'user-agent': 'Stackr', ...options.headers },
      body: options.body ?? null,
      redirect: options.follow === false ? 'manual' : 'follow',
      signal,
    });
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body ?? []) {
      size += part.byteLength;
      if (size > maxBytes) throw new OutsideError('too-big');
      parts.push(part);
    }
    return { status: response.status, url: response.url || url, text: new TextDecoder().decode(Buffer.concat(parts)), headers: response.headers };
  } catch (error) {
    if (error instanceof OutsideError) throw error;
    throw new OutsideError(timeout.aborted ? 'timeout' : 'unreachable');
  }
}

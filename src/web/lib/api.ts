import type { ApiError } from '../../shared/api.ts';
import type { Texts } from './i18n.ts';

/** `error` is null when the application did not answer at all. */
export class ApiFailure extends Error {
  readonly status: number;
  readonly error: ApiError | null;
  constructor(status: number, error: ApiError | null) {
    super(error?.code ?? 'offline');
    this.status = status;
    this.error = error;
  }
}

let signedOut: () => void = () => {};
/** Called when the server no longer knows the session. */
export function onSignedOut(listener: () => void): void {
  signedOut = listener;
}

async function ask(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const init: RequestInit = { method, signal: signal ?? null };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`/api${path}`, init).catch((error: unknown) => {
    if (signal?.aborted) throw error;
    throw new ApiFailure(0, null);
  });
  if (response.ok) return response;
  const answer = (await response.json().catch(() => null)) as { error?: ApiError } | null;
  if (answer?.error?.code === 'signed-out') signedOut();
  throw new ApiFailure(response.status, answer?.error ?? null);
}

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return (await (await ask(method, path, body, signal)).json()) as T;
}

/** Reads an answer that comes in pieces, one line of JSON for each. */
export async function follow<T>(path: string, signal: AbortSignal, onEvent: (event: T) => void): Promise<void> {
  const response = await ask('GET', path, undefined, signal);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read().catch((error: unknown) => {
      if (signal.aborted) throw error;
      throw new ApiFailure(0, null);
    });
    if (done) return;
    const lines = (rest + value).split('\n');
    rest = lines.pop()!;
    for (const line of lines) if (line) onEvent(JSON.parse(line) as T);
  }
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => call<T>('GET', path, undefined, signal),
  post: <T>(path: string, body?: unknown) => call<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => call<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => call<T>('PATCH', path, body),
  delete: <T>(path: string) => call<T>('DELETE', path),
};

export function describe(t: Texts, error: ApiError): string {
  const text = t.errors[error.code] ?? t.errors.internal;
  return typeof text === 'string' ? text : text(error.detail ?? '');
}

export const messageOf = (t: Texts, failure: unknown): string => (failure instanceof ApiFailure ? (failure.error ? describe(t, failure.error) : t.offline) : describe(t, { code: 'internal' }));

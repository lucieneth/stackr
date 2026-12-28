import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.ts';

export interface Loaded<T> {
  data: T | null;
  failure: unknown;
  reload: () => Promise<void>;
  set: (data: T) => void;
}

/** Loads something from the API. The old data stay on the screen while they are loaded again. */
export function useLoad<T>(path: string): Loaded<T> {
  const [state, setState] = useState<{ path: string; data: T | null; failure: unknown }>({ path, data: null, failure: null });
  const running = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setState((old) => (old.path === path ? { ...old, failure: null } : old));
    try {
      const data = await api.get<T>(path, controller.signal);
      if (!controller.signal.aborted) setState({ path, data, failure: null });
    } catch (failure) {
      if (!controller.signal.aborted) setState((old) => ({ path, data: old.path === path ? old.data : null, failure }));
    }
  }, [path]);

  useEffect(() => {
    void reload();
    return () => running.current?.abort();
  }, [reload]);

  const set = useCallback((data: T) => setState({ path, data, failure: null }), [path]);
  const isCurrent = state.path === path;
  return { data: isCurrent ? state.data : null, failure: isCurrent ? state.failure : null, reload, set };
}

export interface Action {
  busy: boolean;
  failure: unknown;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  clear: () => void;
}

/** Runs one action at a time and keeps its error for the form that started it. */
export function useAction(): Action {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const isBusy = useRef(false);
  const run = useCallback(async (action: () => Promise<unknown>) => {
    if (isBusy.current) return false;
    isBusy.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await action();
      return true;
    } catch (error) {
      setFailure(error);
      return false;
    } finally {
      isBusy.current = false;
      setBusy(false);
    }
  }, []);
  const clear = useCallback(() => setFailure(null), []);
  return { busy, failure, run, clear };
}

export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = title ? `${title} · Stackr` : 'Stackr';
  }, [title]);
}

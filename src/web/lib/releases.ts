import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError, Peers, Release, SearchEvent } from '../../shared/api.ts';
import { follow } from './api.ts';

export interface ReleaseSearch {
  sources: { id: number; name: string }[] | null;
  /** Sources that have answered, with what went wrong. */
  answers: Map<number, ApiError | null>;
  releases: Release[];
  isDone: boolean;
  failure: unknown;
}

const EMPTY: ReleaseSearch = { sources: null, answers: new Map(), releases: [], isDone: false, failure: null };
const FRESH_MS = 10 * 60_000;
/** The last search. Sources count every question, so a look into Settings and back must not ask again. */
let kept: { path: string; at: number; search: ReleaseSearch } | null = null;

function apply(search: ReleaseSearch, events: SearchEvent[]): ReleaseSearch {
  const next = { ...search, answers: new Map(search.answers) };
  const peers = new Map<string, Peers>();
  for (const event of events) {
    if (event.type === 'sources') next.sources = event.sources;
    else if (event.type === 'releases') {
      next.answers.set(event.sourceId, event.error);
      next.releases = [...next.releases, ...event.releases];
    } else peers.set(event.id, event.peers);
  }
  if (peers.size > 0) {
    next.releases = next.releases.map((release) => {
      const counts = peers.get(release.id);
      if (!counts) return release;
      const warnings = release.warnings.filter((warning) => warning !== 'no-seeders');
      return { ...release, peers: counts, warnings: counts.seeders === 0 ? [...warnings, 'no-seeders'] : warnings };
    });
  }
  return next;
}

export function useReleases(path: string): ReleaseSearch & { again: () => void } {
  const [state, setState] = useState<{ path: string; search: ReleaseSearch }>({ path, search: EMPTY });
  const running = useRef<AbortController | null>(null);

  const start = useCallback(() => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    let search = EMPTY;
    let waiting: SearchEvent[] = [];
    const show = () => {
      if (controller.signal.aborted) return;
      search = apply(search, waiting);
      waiting = [];
      setState({ path, search });
    };
    setState({ path, search });
    // Trackers answer for one torrent after another, the list would jump all the time.
    const timer = setInterval(() => waiting.length > 0 && show(), 400);
    follow<SearchEvent>(path, controller.signal, (event) => waiting.push(event))
      .then(
        () => {
          search = { ...search, isDone: true };
          show();
          if (!controller.signal.aborted) kept = { path, at: Date.now(), search };
        },
        (failure: unknown) => {
          search = { ...search, isDone: true, failure };
          show();
        },
      )
      .finally(() => clearInterval(timer));
  }, [path]);

  useEffect(() => {
    if (kept?.path === path && Date.now() - kept.at < FRESH_MS) setState({ path, search: kept.search });
    else start();
    return () => running.current?.abort();
  }, [path, start]);

  return { ...(state.path === path ? state.search : EMPTY), again: start };
}

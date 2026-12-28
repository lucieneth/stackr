import { useCallback, useEffect, useState } from 'react';
import type { TitleCard, TitlePage } from '../../shared/api.ts';
import { api } from './api.ts';
import { useLang } from './i18n.ts';

const FRESH_MS = 5 * 60_000;
interface Found {
  items: TitleCard[];
  page: number;
  pages: number;
  at: number;
}
/** Going back from a title shows the same list at the same place, without loading it again. */
const kept = new Map<string, Found>();

const keyOf = (card: TitleCard) => `${card.kind}-${card.id}`;

export function useTitles(query: string) {
  const lang = useLang();
  const base = query ? `/search?q=${encodeURIComponent(query)}&lang=${lang}` : `/trending?lang=${lang}`;
  const [state, setState] = useState<{ base: string; failure: unknown; isLoading: boolean }>({ base, failure: null, isLoading: true });
  const found = kept.get(base);

  const load = useCallback(
    async (page: number, signal?: AbortSignal) => {
      setState({ base, failure: null, isLoading: true });
      try {
        const answer = await api.get<TitlePage>(query ? `${base}&page=${page}` : base, signal);
        if (signal?.aborted) return;
        // TMDB moves titles between pages while people search, so the same one can come twice.
        const all = page === 1 ? answer.items : [...(kept.get(base)?.items ?? []), ...answer.items];
        const items = [...new Map(all.map((card) => [keyOf(card), card])).values()];
        if (kept.size > 30) kept.clear();
        kept.set(base, { items, page, pages: answer.pages, at: Date.now() });
        setState((old) => (old.base === base ? { base, failure: null, isLoading: false } : old));
      } catch (failure) {
        if (!signal?.aborted) setState((old) => (old.base === base ? { base, failure, isLoading: false } : old));
      }
    },
    [base, query],
  );

  useEffect(() => {
    const old = kept.get(base);
    if (old && Date.now() - old.at < FRESH_MS) return setState({ base, failure: null, isLoading: false });
    const controller = new AbortController();
    void load(1, controller.signal);
    return () => controller.abort();
  }, [base, load]);

  return {
    items: found?.items ?? null,
    failure: state.base === base ? state.failure : null,
    isLoading: state.base !== base || state.isLoading,
    more: found && found.page < found.pages ? () => void load(found.page + 1) : null,
    retry: () => void load(found ? found.page + 1 : 1),
  };
}

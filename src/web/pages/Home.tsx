import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { TitleTile } from '../components/Poster.tsx';
import { Button, Failure, IconButton, Loading, Notice } from '../components/ui.tsx';
import { usePageTitle } from '../lib/hooks.ts';
import { useTexts } from '../lib/i18n.ts';
import { useTitles } from '../lib/titles.ts';

export function Home() {
  const t = useTexts();
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const [typed, setTyped] = useState(query);
  const input = useRef<HTMLInputElement>(null);
  const sent = useRef(query);
  const { items, failure, isLoading, more, retry } = useTitles(query);
  usePageTitle(query);

  // The address can change without typing, by the back button or by a click on the logo.
  useEffect(() => {
    if (query !== sent.current) setTyped(query);
    sent.current = query;
  }, [query]);

  const search = (value: string) => {
    const next = value.trim();
    if (next === sent.current) return;
    sent.current = next;
    setParams(next ? { q: next } : {}, { replace: true, preventScrollReset: true });
  };
  useEffect(() => {
    const timer = setTimeout(() => search(typed), 350);
    return () => clearTimeout(timer);
  });

  return (
    <>
      <form
        role="search"
        className="relative mt-4 mb-10 sm:mt-10"
        onSubmit={(event) => {
          event.preventDefault();
          search(typed);
          input.current?.blur();
        }}
      >
        <Search className="pointer-events-none absolute top-1/2 left-5 size-6 -translate-y-1/2 text-muted" aria-hidden />
        <input
          ref={input}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          aria-label={t.search}
          placeholder={t.search}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          className="h-16 w-full rounded-2xl bg-panel pr-14 pl-14 font-title text-lg font-semibold sm:h-18 sm:text-2xl"
        />
        {typed && (
          <IconButton
            icon={X}
            label={t.clearSearch}
            className="absolute top-1/2 right-3 -translate-y-1/2"
            onClick={() => {
              setTyped('');
              search('');
              input.current?.focus();
            }}
          />
        )}
      </form>

      {items?.length === 0 ? (
        <div className="py-10">
          <h1 className="font-title text-2xl font-bold break-words">{t.nothing(query)}</h1>
          <p className="mt-2 text-muted">{t.nothingHint}</p>
        </div>
      ) : (
        <h1 className="mb-5 font-title text-2xl font-bold break-words">{query ? t.results(query) : t.trending}</h1>
      )}
      {items?.some((card) => card.inLibrary === null) && (
        <div className="mb-5">
          <Notice kind="warn">{t.libraryUnknown}</Notice>
        </div>
      )}
      {items && (
        <ul className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] sm:gap-x-5">
          {items.map((card) => (
            <li key={`${card.kind}-${card.id}`} className="min-w-0">
              <TitleTile card={card} />
            </li>
          ))}
        </ul>
      )}
      <div className="mt-8 flex justify-center empty:hidden">
        {failure ? <Failure of={failure} retry={retry} /> : !items ? <Loading /> : more && <Button onClick={more} busy={isLoading}>{t.more}</Button>}
      </div>
    </>
  );
}

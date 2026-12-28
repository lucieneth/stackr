import { Check, ChevronDown, Download, Minus } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import type { Episode, Kind, SeasonSummary, TitleDetail } from '../../shared/api.ts';
import { InLibrary, Poster, Rating, Stage } from '../components/Poster.tsx';
import { SubtitleButton } from '../components/Subtitles.tsx';
import { buttonClass, cx, LoadState, Notice } from '../components/ui.tsx';
import { useLoad, usePageTitle } from '../lib/hooks.ts';
import { useLang, useTexts } from '../lib/i18n.ts';
import { useSession } from '../lib/session.tsx';

/** One bar for every episode, full for those in the library. Long seasons get a single bar. */
function OwnedBar({ season }: { season: SeasonSummary }) {
  const { owned, episodes } = season;
  if (owned === null || episodes === 0) return null;
  const full = Math.min(owned, episodes);
  if (episodes > 40) {
    return (
      <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-raised-hover">
        <span className="block h-full bg-main" style={{ width: `${(full / episodes) * 100}%` }} />
      </span>
    );
  }
  return (
    <span aria-hidden className="flex gap-1">
      {Array.from({ length: episodes }, (_, index) => (
        <span key={index} className={cx('h-1.5 min-w-0 flex-1 rounded-full', index < full ? 'bg-main' : 'bg-raised-hover')} />
      ))}
    </span>
  );
}

function Episodes({ id, season }: { id: string; season: number }) {
  const t = useTexts();
  const lang = useLang();
  const isAdmin = useSession().me?.isAdmin;
  const episodes = useLoad<Episode[]>(`/titles/tv/${id}/seasons/${season}?lang=${lang}`);
  if (!episodes.data) return <LoadState of={episodes} />;
  if (episodes.data.length === 0) return <p className="py-4 text-muted">{t.noEpisodes}</p>;
  const today = new Date().toLocaleDateString('sv');
  return (
    <ol className="divide-y divide-line border-t border-line">
      {episodes.data.map((episode) => {
        const isOut = episode.airDate !== null && episode.airDate <= today;
        const facts = [
          episode.airDate && new Date(`${episode.airDate}T12:00`).toLocaleDateString(lang, { day: 'numeric', month: 'long', year: 'numeric' }),
          episode.runtimeMinutes && t.minutes(episode.runtimeMinutes),
          !isOut && t.notAired,
        ].filter(Boolean);
        return (
          <li key={episode.number} className="flex gap-3 py-3.5 sm:gap-4">
            <span className="w-7 shrink-0 text-right font-title font-bold text-muted tabular-nums">{episode.number}</span>
            <div className="min-w-0 flex-1">
              <h3 className="font-semibold break-words">{episode.title}</h3>
              <p className="text-sm text-muted">{facts.join(', ')}</p>
              {episode.overview && <p className="mt-1.5 line-clamp-3 max-w-prose text-sm text-muted">{episode.overview}</p>}
            </div>
            {!episode.owned && episode.download && (
              <span className="shrink-0 self-start">
                <Stage stage={episode.download} />
              </span>
            )}
            {isAdmin && episode.owned && <SubtitleButton label={t.episodeSubtitles(episode.number)} target={{ kind: 'tv', id: Number(id), episode: { season, number: episode.number } }} />}
            {isAdmin && isOut && (
              <Link
                to={`/tv/${id}/releases?season=${season}&episode=${episode.number}`}
                title={t.pickEpisode(episode.number)}
                aria-label={t.pickEpisode(episode.number)}
                className="-my-1.5 inline-flex size-10 shrink-0 items-center justify-center rounded-full text-muted hover:bg-raised-hover hover:text-ink"
              >
                <Download className="size-4.5" aria-hidden />
              </Link>
            )}
            {episode.owned !== null && (episode.owned || (isOut && !episode.download)) && (
              <span title={episode.owned ? t.inLibrary : t.episodeMissing} className={cx('mt-0.5 shrink-0', episode.owned ? 'text-good' : 'text-muted')}>
                {episode.owned ? <Check className="size-5" strokeWidth={3} aria-hidden /> : <Minus className="size-5" aria-hidden />}
                <span className="sr-only">{episode.owned ? t.inLibrary : t.episodeMissing}</span>
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Season({ id, season }: { id: string; season: SeasonSummary }) {
  const t = useTexts();
  const isAdmin = useSession().me?.isAdmin;
  const [isOpen, setIsOpen] = useState(false);
  return (
    <li className="rounded-2xl bg-panel">
      <h3>
        <button type="button" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)} className="flex w-full items-center gap-4 rounded-2xl p-4 text-left hover:bg-raised sm:px-5">
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span className="font-title text-lg font-bold break-words">{season.name}</span>
              <span className="flex flex-wrap items-center gap-x-3 text-sm text-muted tabular-nums">
                {season.download && !(season.owned !== null && season.owned >= season.episodes) && <Stage stage={season.download} />}
                {[season.year, season.owned ? t.owned(season.owned, season.episodes) : t.episodes(season.episodes)].filter(Boolean).join(', ')}
              </span>
            </span>
            <span className="mt-2.5 block empty:hidden">
              <OwnedBar season={season} />
            </span>
          </span>
          <ChevronDown className={cx('size-5 shrink-0 text-muted transition-transform', isOpen && 'rotate-180')} aria-hidden />
        </button>
      </h3>
      {isOpen && (
        <div className="px-4 pb-2 sm:px-5">
          {isAdmin && season.episodes > 0 && (
            <Link to={`/tv/${id}/releases?season=${season.number}`} className={cx(buttonClass('normal', true), 'mt-1 mb-4')}>
              <Download className="size-4" aria-hidden /> {t.pickSeason}
            </Link>
          )}
          <Episodes id={id} season={season.number} />
        </div>
      )}
    </li>
  );
}

export function Title({ kind }: { kind: Kind }) {
  const t = useTexts();
  const lang = useLang();
  const id = useParams()['id']!;
  const isAdmin = useSession().me?.isAdmin;
  const loaded = useLoad<TitleDetail>(`/titles/${kind}/${encodeURIComponent(id)}?lang=${lang}`);
  const title = loaded.data;
  usePageTitle(title?.title ?? '');
  if (!title) return <LoadState of={loaded} />;
  const facts = [kind === 'movie' ? t.movie : t.tv, title.year, title.runtimeMinutes && t.minutes(title.runtimeMinutes), title.genres.join(', ')].filter(Boolean);
  return (
    <article>
      {title.backdrop && (
        <div aria-hidden className="absolute inset-x-0 top-0 -z-10 h-[26rem] overflow-hidden sm:h-[34rem]">
          <img src={title.backdrop} alt="" className="size-full object-cover object-top opacity-45" />
          <div className="absolute inset-0 bg-linear-to-b from-page/50 via-page/55 to-page" />
        </div>
      )}
      <div className="flex flex-col gap-6 pt-6 sm:flex-row sm:gap-10 sm:pt-16">
        <Poster src={title.poster} title={title.title} className="w-40 shrink-0 self-start shadow-2xl sm:w-60" />
        <div className="min-w-0 flex-1 sm:pt-4">
          <h1 className="font-title text-4xl leading-tight font-extrabold break-words sm:text-5xl">{title.title}</h1>
          {title.originalTitle !== title.title && <p className="mt-1.5 text-lg text-muted">{title.originalTitle}</p>}
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            {title.inLibrary && <InLibrary />}
            {!title.inLibrary && title.download && <Stage stage={title.download} />}
            <Rating value={title.rating} />
            <span>{facts.join(' · ')}</span>
          </div>
          <p className="mt-6 max-w-prose text-lg leading-relaxed">{title.overview || <span className="text-muted">{t.noOverview}</span>}</p>
          {isAdmin && kind === 'movie' && (
            <div className="mt-6 flex flex-wrap gap-3">
              <Link to={`/movie/${id}/releases`} className={buttonClass(title.inLibrary ? 'normal' : 'main')}>
                <Download className="size-4" aria-hidden /> {t.pick}
              </Link>
              {title.inLibrary && <SubtitleButton target={{ kind, id: Number(id), episode: null }} />}
            </div>
          )}
          <dl className="mt-6 grid max-w-prose grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
            {title.authors.length > 0 && (
              <>
                <dt className="text-muted">{kind === 'movie' ? t.director : t.creators}</dt>
                <dd>{title.authors.join(', ')}</dd>
              </>
            )}
            {title.cast.length > 0 && (
              <>
                <dt className="text-muted">{t.cast}</dt>
                <dd>{title.cast.slice(0, 8).map((person) => person.name).join(', ')}</dd>
              </>
            )}
          </dl>
        </div>
      </div>
      {title.inLibrary === null && (
        <div className="mt-8">
          <Notice kind="warn">{t.libraryUnknown}</Notice>
        </div>
      )}
      {title.seasons.length > 0 && (
        <section className="mt-12">
          <h2 className="mb-4 font-title text-2xl font-bold">{t.seasons}</h2>
          <ul className="flex flex-col gap-3">
            {title.seasons.map((season) => (
              <Season key={season.number} id={id} season={season} />
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}

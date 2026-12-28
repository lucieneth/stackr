import { ArrowDown, ArrowLeft, ArrowUp, BadgeCheck, Download, Lock, RotateCw, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import type { Connections, Kind, Peers, Release, ReleaseCheck, TitleDetail } from '../../shared/api.ts';
import { Button, buttonClass, cx, Dialog, Failure, Field, Loading, Notice, Select } from '../components/ui.tsx';
import { api, describe } from '../lib/api.ts';
import { agoText, languageList, languageText, partText, sizeText } from '../lib/format.ts';
import { useAction, useLoad, usePageTitle } from '../lib/hooks.ts';
import { useLang, useTexts } from '../lib/i18n.ts';
import { useReleases } from '../lib/releases.ts';

const RESOLUTIONS = ['2160p', '1080p', '720p', '576p', '480p'];
const AT_ONCE = 60;
type Sort = 'seeders' | 'resolution' | 'small' | 'big' | 'newest';
const NO_FILTERS = { resolution: '', language: '', source: '' };

const isOther = (release: Release) => release.warnings.includes('other-title') || release.warnings.includes('other-episode');
const rank = (release: Release) => (release.resolution ? RESOLUTIONS.length - RESOLUTIONS.indexOf(release.resolution) : 0);
const bySeeders = (a: Release, b: Release) => (b.peers.seeders ?? -1) - (a.peers.seeders ?? -1);
const SORTS: Record<Sort, (a: Release, b: Release) => number> = {
  seeders: bySeeders,
  resolution: (a, b) => rank(b) - rank(a) || bySeeders(a, b),
  small: (a, b) => (a.size ?? Infinity) - (b.size ?? Infinity) || bySeeders(a, b),
  big: (a, b) => (b.size ?? 0) - (a.size ?? 0) || bySeeders(a, b),
  newest: (a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0) || bySeeders(a, b),
};

function PeersText({ peers }: { peers: Peers }) {
  const t = useTexts();
  const lang = useLang();
  const { seeders, leechers, verified } = peers;
  if (seeders === null) return <span className="text-sm text-muted">{t.peersUnknown}</span>;
  const all = seeders.toLocaleString(lang);
  const wanting = leechers?.toLocaleString(lang);
  return (
    <span className="flex flex-wrap items-center gap-x-3 text-sm">
      <span title={t.seeders(all)} className={cx('inline-flex items-center gap-1 text-base font-bold tabular-nums', seeders === 0 ? 'text-bad' : seeders < 3 ? 'text-warn' : 'text-good')}>
        <ArrowUp className="size-4" strokeWidth={3} aria-hidden />
        <span aria-hidden>{all}</span>
        <span className="sr-only">{t.seeders(all)}</span>
      </span>
      {wanting && (
        <span title={t.leechers(wanting)} className="inline-flex items-center gap-1 text-muted tabular-nums">
          <ArrowDown className="size-4" aria-hidden />
          <span aria-hidden>{wanting}</span>
          <span className="sr-only">{t.leechers(wanting)}</span>
        </span>
      )}
      <span title={verified ? t.verifiedHint : t.notVerifiedHint} className="inline-flex items-center gap-1 text-muted">
        {verified && <BadgeCheck className="size-4 text-good" aria-hidden />}
        {verified ? t.verified : t.notVerified}
      </span>
    </span>
  );
}

function ReleaseRow({ release, source, kind, onPick }: { release: Release; source: string; kind: Kind; onPick: () => void }) {
  const t = useTexts();
  const lang = useLang();
  const quality = [release.resolution, release.origin].filter(Boolean).join(' ');
  const details = [release.codec, ...release.hdr, release.audio].filter(Boolean).join(', ');
  const part = kind === 'tv' ? partText(release, t) : '';
  return (
    <li className="grid gap-x-6 gap-y-3 rounded-2xl bg-panel p-4 sm:p-5 md:grid-cols-[minmax(0,1fr)_11.5rem_auto] md:items-center">
      <div className="min-w-0">
        <h2 className="flex flex-wrap items-baseline gap-x-3">
          <span className="font-title text-lg font-bold">{quality || <span className="text-muted">{`${t.resolution}: ${t.unknown.toLowerCase()}`}</span>}</span>
          {details && <span className="text-sm font-normal text-muted">{details}</span>}
          {part && <span className="text-sm font-semibold">{part}</span>}
        </h2>
        <p className="mt-0.5">
          {release.languages.length > 0 ? t.audioGuess(languageList(release.languages, lang, t)) : <span className="text-muted">{t.audioUnknown}</span>}
          {release.subtitles.length > 0 && <span className="block text-sm text-muted">{t.subtitleGuess(languageList(release.subtitles, lang, t))}</span>}
        </p>
        <p className="mt-1.5 text-sm wrap-anywhere text-muted">{release.name}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-muted">
          <span>{[source, release.publishedAt && agoText(release.publishedAt, lang)].filter(Boolean).join(', ')}</span>
          {release.isPrivate && (
            <span className="inline-flex items-center gap-1">
              <Lock className="size-3.5" aria-hidden /> {t.privateTorrent}
            </span>
          )}
        </p>
        {release.warnings.length > 0 && (
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold text-warn">
            {release.warnings.map((warning) => (
              <li key={warning} className="inline-flex items-center gap-1.5">
                <TriangleAlert className="size-4 shrink-0" aria-hidden /> {t.warnings[warning]}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 md:flex-col md:items-start">
        <p className="tabular-nums">
          {release.size === null ? <span className="text-sm text-muted">{t.sizeUnknown}</span> : <span className="font-bold">{sizeText(release.size, lang)}</span>}
          {release.size !== null && release.episodeCount !== null && release.episodeCount > 1 && <span className="ml-2 text-sm text-muted md:ml-0 md:block">{t.perEpisode(sizeText(release.size / release.episodeCount, lang))}</span>}
        </p>
        <PeersText peers={release.peers} />
      </div>
      <Button look={isOther(release) ? 'normal' : 'main'} icon={Download} onClick={onPick} aria-label={`${t.download}: ${release.name}`} className="max-md:w-full">
        {t.download}
      </Button>
    </li>
  );
}

/** Looks into the torrent before it is sent, so that a wrong one can still be left alone. */
function PickDialog({ release, onClose }: { release: Release; onClose: () => void }) {
  const t = useTexts();
  const lang = useLang();
  const action = useAction();
  const [check, setCheck] = useState<ReleaseCheck | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [isSent, setIsSent] = useState(false);
  useEffect(() => {
    let isHere = true;
    api.post<ReleaseCheck>(`/releases/${release.id}/check`).then(
      (answer) => isHere && setCheck(answer),
      (error: unknown) => isHere && setFailure(error),
    );
    return () => void (isHere = false);
  }, [release.id]);

  const size = check?.size ?? release.size;
  if (isSent) {
    return (
      <Dialog title={t.downloadTitle} onClose={onClose}>
        <Notice>{t.sent}</Notice>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button look="quiet" onClick={onClose}>
            {t.close}
          </Button>
          <Link to="/downloads" className={buttonClass('main')}>
            {t.showDownloads}
          </Link>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={t.downloadTitle} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="font-semibold wrap-anywhere">{release.name}</p>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          <span className="font-bold tabular-nums">{size === null ? t.sizeUnknown : sizeText(size, lang)}</span>
          <PeersText peers={check?.peers ?? release.peers} />
        </div>
        {release.warnings.length > 0 && <Notice kind="warn">{release.warnings.map((warning) => t.warnings[warning]).join('. ')}.</Notice>}
        {failure !== null ? (
          <div>
            <p className="mb-2 text-muted">{t.checkFailed}</p>
            <Failure of={failure} />
          </div>
        ) : !check ? (
          <p role="status" className="text-muted">
            {t.checking}
          </p>
        ) : check.files === null ? (
          <p className="text-sm text-muted">{release.isPrivate ? t.filesPrivate : t.filesUnknown}</p>
        ) : (
          <div>
            <h3 className="font-semibold">{t.files(check.files.length)}</h3>
            <ul className="mt-1.5 max-h-56 divide-y divide-line overflow-y-auto rounded-xl bg-page px-4 text-sm" tabIndex={0}>
              {check.files.map((file) => (
                <li key={file.path} className="flex justify-between gap-4 py-2">
                  <span className="min-w-0 wrap-anywhere">{file.path}</span>
                  <span className="shrink-0 text-muted tabular-nums">{sizeText(file.size, lang)}</span>
                </li>
              ))}
            </ul>
            {check.subtitleFiles.length > 0 && <p className="mt-2 text-sm">{t.subtitlesInside(languageList(check.subtitleFiles, lang, t))}</p>}
          </div>
        )}
        <Failure of={action.failure} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button look="quiet" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button look="main" icon={Download} busy={action.busy} onClick={() => void action.run(() => api.post(`/releases/${release.id}/download?lang=${lang}`)).then((ok) => ok && setIsSent(true))}>
            {t.download}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function Releases({ kind }: { kind: Kind }) {
  const t = useTexts();
  const lang = useLang();
  const id = useParams()['id']!;
  const [params] = useSearchParams();
  const season = kind === 'tv' ? params.get('season') : null;
  const episode = kind === 'tv' ? params.get('episode') : null;
  const place = `${season !== null ? `&season=${encodeURIComponent(season)}` : ''}${episode !== null ? `&episode=${encodeURIComponent(episode)}` : ''}`;
  const title = useLoad<TitleDetail>(`/titles/${kind}/${encodeURIComponent(id)}?lang=${lang}`).data;
  const connections = useLoad<Connections>('/connections').data;
  const search = useReleases(`/releases?kind=${kind}&id=${encodeURIComponent(id)}&lang=${lang}${place}`);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [sort, setSort] = useState<Sort>('seeders');
  const [showsOthers, setShowsOthers] = useState(false);
  const [limit, setLimit] = useState(AT_ONCE);
  const [picked, setPicked] = useState<Release | null>(null);
  usePageTitle(title ? `${t.pick}: ${title.title}` : t.pick);

  const { releases, sources, answers, isDone, failure } = search;
  const fitting = useMemo(() => releases.filter((release) => !isOther(release)), [releases]);
  const others = releases.length - fitting.length;
  const offered = showsOthers ? releases : fitting;
  const shown = useMemo(
    () =>
      offered
        .filter(
          (release) =>
            (!filters.resolution || (release.resolution ?? 'none') === filters.resolution) &&
            (!filters.source || String(release.sourceId) === filters.source) &&
            (!filters.language || (filters.language === 'none' ? release.languages.length === 0 : release.languages.includes(filters.language))),
        )
        // Those that look like something else always come last.
        .sort((a, b) => Number(isOther(a)) - Number(isOther(b)) || SORTS[sort](a, b)),
    [offered, filters, sort],
  );

  const resolutions = [...RESOLUTIONS, 'none'].filter((value) => releases.some((release) => (release.resolution ?? 'none') === value));
  const languages = [...new Set(releases.flatMap((release) => release.languages))].sort((a, b) => languageText(a, lang, t).localeCompare(languageText(b, lang, t), lang));
  const waiting = sources?.filter((source) => !answers.has(source.id)) ?? [];
  const failed = sources?.flatMap((source) => (answers.get(source.id) ? [{ ...source, error: answers.get(source.id)! }] : [])) ?? [];
  const part = kind === 'tv' && season !== null ? partText({ seasons: [Number(season)], episodes: episode === null ? [] : [Number(episode)], complete: false }, t) : '';
  const settingsLink = (
    <Link to="/settings" className={buttonClass('normal', true)}>
      {t.openSettings}
    </Link>
  );

  return (
    <div className="pt-4 sm:pt-8">
      <Link to={`/${kind}/${id}`} className="inline-flex min-h-10 items-center gap-2 rounded-lg font-semibold text-muted hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden /> {title?.title ?? '…'}
      </Link>
      <h1 className="font-title text-3xl font-bold break-words">
        {t.pick}
        {part && <span className="block text-xl text-muted">{part}</span>}
      </h1>

      <div className="mt-5 flex flex-col gap-3 empty:hidden">
        {connections?.qbittorrent === null && <Notice kind="warn" action={settingsLink}>{describe(t, { code: 'qbittorrent-missing' })}</Notice>}
        {sources?.length === 0 && <Notice kind="warn" action={settingsLink}>{t.noSourcesOn}</Notice>}
        {failed.map(({ id: source, name, error }) => (
          <Notice key={source} kind="warn">
            <strong>{name}:</strong> {describe(t, error)}
          </Notice>
        ))}
        <Failure of={failure} retry={search.again} />
      </div>

      {!sources && !failure && <Loading />}
      {sources && sources.length > 0 && (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Field label={t.resolution}>
              {(props) => (
                <Select {...props} value={filters.resolution} onChange={(event) => setFilters({ ...filters, resolution: event.target.value })}>
                  <option value="">{t.all}</option>
                  {resolutions.map((value) => (
                    <option key={value} value={value}>
                      {value === 'none' ? t.unknown : value}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t.languageOf}>
              {(props) => (
                <Select {...props} value={filters.language} onChange={(event) => setFilters({ ...filters, language: event.target.value })}>
                  <option value="">{t.all}</option>
                  {languages.map((code) => (
                    <option key={code} value={code}>
                      {languageText(code, lang, t)}
                    </option>
                  ))}
                  <option value="none">{t.unknown}</option>
                </Select>
              )}
            </Field>
            <Field label={t.source}>
              {(props) => (
                <Select {...props} value={filters.source} onChange={(event) => setFilters({ ...filters, source: event.target.value })}>
                  <option value="">{t.all}</option>
                  {sources.map((source) => (
                    <option key={source.id} value={source.id}>
                      {source.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t.sortBy}>
              {(props) => (
                <Select {...props} value={sort} onChange={(event) => setSort(event.target.value as Sort)}>
                  {(Object.keys(SORTS) as Sort[]).map((value) => (
                    <option key={value} value={value}>
                      {t.sorts[value]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>

          <div className="mt-4 mb-3 flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p role="status" className="text-muted">
              {t.releases(shown.length)}. {waiting.length > 0 && !isDone ? t.asking(waiting.map((source) => source.name).join(', ')) : t.askedAll}
            </p>
            <Button small look="quiet" icon={RotateCw} onClick={search.again} busy={!isDone}>
              {t.searchAgain}
            </Button>
          </div>

          {shown.length > 0 ? (
            <ul className="flex flex-col gap-3">
              {shown.slice(0, limit).map((release) => (
                <ReleaseRow key={release.id} release={release} source={sources.find((source) => source.id === release.sourceId)?.name ?? ''} kind={kind} onPick={() => setPicked(release)} />
              ))}
            </ul>
          ) : waiting.length > 0 && !isDone ? (
            <Loading />
          ) : (
            <div className="flex flex-col items-start gap-4 rounded-2xl bg-panel px-5 py-8">
              <p className="font-semibold">{offered.length > 0 ? t.noneFit : others > 0 ? t.onlyOthers : t.noReleases}</p>
              {offered.length > 0 && <Button onClick={() => setFilters(NO_FILTERS)}>{t.clearFilters}</Button>}
            </div>
          )}
          <div className="mt-6 flex flex-col items-center gap-4 empty:hidden">
            {shown.length > limit && <Button onClick={() => setLimit(limit + AT_ONCE)}>{t.more}</Button>}
            {others > 0 && !showsOthers && (
              <Button look="quiet" className="h-auto py-2 whitespace-normal" onClick={() => setShowsOthers(true)}>
                {t.showOthers(others)}
              </Button>
            )}
          </div>
        </>
      )}
      {picked && <PickDialog release={picked} onClose={() => setPicked(null)} />}
    </div>
  );
}

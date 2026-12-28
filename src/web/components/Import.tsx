import { CircleAlert, CircleCheck, Clock, LoaderCircle, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { Download, DownloadImport, ImportChoice, ImportOptions, ImportState } from '../../shared/api.ts';
import { api, describe } from '../lib/api.ts';
import { languageList, sizeText } from '../lib/format.ts';
import { useAction, useLoad } from '../lib/hooks.ts';
import { useLang, useTexts } from '../lib/i18n.ts';
import { FetchedSubtitles, SubtitleButton } from './Subtitles.tsx';
import { Button, cx, Dialog, DialogForm, Failure, Field, LoadState, Notice, Select } from './ui.tsx';

const LOOKS: Record<ImportState, [LucideIcon, string]> = {
  waiting: [Clock, 'text-muted'],
  running: [LoaderCircle, 'text-main'],
  done: [CircleCheck, 'text-good'],
  choose: [CircleAlert, 'text-warn'],
  failed: [CircleAlert, 'text-bad'],
};

interface DialogProps {
  download: Download;
  onStarted: () => Promise<void>;
  onClose: () => void;
}

function ReplaceDialog({ download, onStarted, onClose }: DialogProps) {
  const t = useTexts();
  const action = useAction();
  return (
    <DialogForm
      title={t.replaceTitle}
      submit={t.replace}
      danger
      action={action}
      onClose={onClose}
      onSubmit={() => api.post(`/downloads/${download.id}/import`, { choices: null, replace: true }).then(onStarted)}
    >
      <p>{download.import?.error && describe(t, download.import.error)}</p>
      <p className="text-muted">{t.replaceText}</p>
    </DialogForm>
  );
}

type File = ImportOptions['files'][number];
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

function PickForm({ download, options, onStarted, onClose }: DialogProps & { options: ImportOptions }) {
  const t = useTexts();
  const lang = useLang();
  const action = useAction();
  const isMovie = download.kind === 'movie';
  const [files, setFiles] = useState<File[]>(options.files);
  // The biggest one is nearly always the film.
  const [movie, setMovie] = useState(() => [...options.files].sort((a, b) => b.size - a.size)[0]?.path ?? '');
  const [replace, setReplace] = useState(false);
  const existing = files.some((file) => file.existing);
  const change = (path: string, season: number | null, episodes: number[]) => setFiles(files.map((file) => (file.path === path ? { ...file, season, episodes } : file)));
  const numbers = (from: number, to: number) => Array.from({ length: Math.max(1, to - from + 1) }, (_, index) => from + index);
  /** A season without an episode would be left out without a word. */
  const isUnfinished = !isMovie && files.some((file) => file.season !== null && file.episodes.length === 0);
  const choices: ImportChoice[] = isMovie
    ? [{ path: movie, season: null, episodes: [] }]
    : files.filter((file) => file.season !== null && file.episodes.length > 0).map(({ path, season, episodes }) => ({ path, season, episodes }));
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(() => api.post(`/downloads/${download.id}/import`, { choices, replace }).then(onStarted)).then((ok) => ok && onClose());
      }}
    >
      <p className="text-muted">{isMovie ? t.pickMovieText : t.pickEpisodesText}</p>
      <ul className="flex flex-col divide-y divide-line">
        {files.map((file) => {
          const about = (
            <>
              <span className="block text-sm wrap-anywhere">{fileName(file.path)}</span>
              <span className="block text-sm text-muted">{[sizeText(file.size, lang), file.existing && t.replaces(fileName(file.existing))].filter(Boolean).join(', ')}</span>
            </>
          );
          if (isMovie)
            return (
              <li key={file.path}>
                <label className="flex items-center gap-3 py-3">
                  <input type="radio" name="film" className="size-5 shrink-0 accent-main" checked={movie === file.path} onChange={() => setMovie(file.path)} />
                  <span className="min-w-0">{about}</span>
                </label>
              </li>
            );
          const [first, last] = [file.episodes[0] ?? 1, file.episodes.at(-1) ?? 1];
          // Numbers can have gaps, the server checks what really exists.
          const count = Math.max(last, options.seasons.find((season) => season.number === file.season)?.episodes ?? 1);
          return (
            <li key={file.path} className="flex flex-col gap-2 py-3">
              <div>{about}</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <div className="col-span-2 sm:col-span-1">
                  <Field label={t.season}>
                    {(props) => (
                      <Select {...props} value={file.season ?? ''} onChange={(event) => change(file.path, event.target.value === '' ? null : Number(event.target.value), [])}>
                        <option value="">{t.skipFile}</option>
                        {options.seasons.map((season) => (
                          <option key={season.number} value={season.number}>
                            {t.seasonNumber(season.number)}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </div>
                {file.season !== null && (
                  <>
                    <Field label={t.episodeFrom}>
                      {(props) => (
                        <Select {...props} value={file.episodes[0] ?? ''} onChange={(event) => change(file.path, file.season, [Number(event.target.value)])}>
                          {file.episodes.length === 0 && <option value="">{t.chooseOne}</option>}
                          {numbers(Math.min(1, first), count).map((number) => (
                            <option key={number}>{number}</option>
                          ))}
                        </Select>
                      )}
                    </Field>
                    <Field label={t.episodeTo}>
                      {(props) => (
                        <Select {...props} disabled={file.episodes.length === 0} value={file.episodes.at(-1) ?? ''} onChange={(event) => change(file.path, file.season, numbers(first, Number(event.target.value)))}>
                          {file.episodes.length === 0 && <option value="" />}
                          {numbers(first, count).map((number) => (
                            <option key={number}>{number}</option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {(existing || action.failure !== null) && (
        <label className="flex min-h-10 items-center gap-3">
          <input type="checkbox" className="size-5 shrink-0 accent-main" checked={replace} onChange={(event) => setReplace(event.target.checked)} />
          <span>
            {t.replaceExisting}
            <span className="block text-sm text-muted">{t.replaceText}</span>
          </span>
        </label>
      )}
      <Failure of={action.failure} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button look="quiet" onClick={onClose}>
          {t.cancel}
        </Button>
        <Button type="submit" look="main" busy={action.busy} disabled={isMovie ? !movie : choices.length === 0 || isUnfinished}>
          {t.addToLibrary}
        </Button>
      </div>
    </form>
  );
}

function PickDialog(props: DialogProps) {
  const t = useTexts();
  const options = useLoad<ImportOptions>(`/downloads/${props.download.id}/files`);
  return (
    <Dialog title={t.pickTitle(props.download.title)} onClose={props.onClose}>
      {options.data ? <PickForm {...props} options={options.data} /> : <LoadState of={options} />}
    </Dialog>
  );
}

/** Every language once, no matter how many episodes have it. */
const languagesOf = (lists: (string[] | null)[]) => [...new Set(lists.flatMap((list) => list ?? []))];

export function ImportStatus({ download, state, reload }: { download: Download; state: DownloadImport; reload: () => Promise<void> }) {
  const t = useTexts();
  const lang = useLang();
  const again = useAction();
  const [dialog, setDialog] = useState<'pick' | 'replace' | null>(null);
  const [Icon, color] = LOOKS[state.state];
  const audio = languagesOf(state.files.map((file) => file.audio));
  const subtitles = languagesOf(state.files.map((file) => file.subtitles));
  const canChange = download.state !== 'missing' && download.state !== 'foreign' && (state.state === 'choose' || state.state === 'failed');
  const code = state.error?.code;
  const only = state.state === 'done' && state.files.length === 1 ? state.files[0]! : null;
  const episode = only && only.season !== null && only.episodes[0] !== undefined ? { season: only.season, number: only.episodes[0] } : null;
  const props = { download, onStarted: reload, onClose: () => setDialog(null) };
  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3">
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className={cx('inline-flex items-center gap-2 font-semibold', color)}>
          <Icon className={cx('size-4.5 shrink-0', state.state === 'running' && 'animate-spin motion-reduce:animate-none')} aria-hidden /> {t.imports[state.state]}
        </span>
        {state.state === 'done' && (
          <span className="text-sm text-muted">
            {[
              state.files.length > 1 && t.inLibraryFiles(state.files.length),
              audio.length > 0 && t.audioIn(languageList(audio, lang, t)),
              subtitles.length > 0 && t.subtitlesIn(languageList(subtitles, lang, t)),
            ]
              .filter(Boolean)
              .join(', ')}
          </span>
        )}
      </p>
      {state.files.length === 1 && <p className="text-sm wrap-anywhere text-muted">{state.files[0]!.path}</p>}
      {state.error && <p className="text-sm break-words">{describe(t, state.error)}</p>}
      {state.missing.length > 0 && <Notice kind="warn">{t.missingLanguages(languageList(state.missing, lang, t))}</Notice>}
      <FetchedSubtitles fetched={state.fetched} />
      {only && (download.kind === 'movie' || episode) && <SubtitleButton small className="mt-1 self-start" target={{ kind: download.kind, id: download.titleId, episode }} onChanged={reload} />}
      <Failure of={again.failure} />
      {canChange && (
        <div className="mt-1 flex flex-wrap gap-2">
          {code === 'import-exists' && (
            <Button small look="main" onClick={() => setDialog('replace')}>
              {t.replace}
            </Button>
          )}
          {code !== 'import-exists' && code !== 'import-unclear' && (
            <Button small busy={again.busy} onClick={() => void again.run(() => api.post(`/downloads/${download.id}/import`, { choices: null }).then(reload))}>
              {t.tryAgain}
            </Button>
          )}
          <Button small look={code === 'import-unclear' ? 'main' : 'normal'} onClick={() => setDialog('pick')}>
            {t.pickFiles}
          </Button>
        </div>
      )}
      {dialog === 'pick' && <PickDialog {...props} />}
      {dialog === 'replace' && <ReplaceDialog {...props} />}
    </div>
  );
}

/** For when the files stay with qBittorrent, because nobody has set the folders. */
export function NoLibrary() {
  const t = useTexts();
  return (
    <Notice
      action={
        <Link to="/settings" className="font-semibold text-main hover:underline">
          {t.setUp}
        </Link>
      }
    >
      {t.noLibraryYet}
    </Notice>
  );
}

import { CircleAlert, CircleCheck, CirclePause, Clock, Download as DownloadIcon, Trash2, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { Download, DownloadList, DownloadState } from '../../shared/api.ts';
import { ImportStatus, NoLibrary } from '../components/Import.tsx';
import { Poster } from '../components/Poster.tsx';
import { cx, DialogForm, IconButton, LoadState, Notice } from '../components/ui.tsx';
import { api, describe } from '../lib/api.ts';
import { agoText, partText, sizeText } from '../lib/format.ts';
import { useAction, useLoad, usePageTitle } from '../lib/hooks.ts';
import { useLang, useTexts } from '../lib/i18n.ts';

const EVERY_MS = 3000;

const LOOKS: Record<DownloadState, [LucideIcon, string]> = {
  waiting: [Clock, 'text-muted'],
  downloading: [DownloadIcon, 'text-main'],
  stalled: [Clock, 'text-warn'],
  paused: [CirclePause, 'text-muted'],
  done: [CircleCheck, 'text-good'],
  error: [CircleAlert, 'text-bad'],
  missing: [CircleAlert, 'text-warn'],
  foreign: [CircleAlert, 'text-warn'],
  unknown: [CircleAlert, 'text-muted'],
};
const isOurs = (state: DownloadState) => state !== 'missing' && state !== 'foreign';

function RemoveDialog({ download, name, onRemoved, onClose }: { download: Download; name: string; onRemoved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const action = useAction();
  const [deleteFiles, setDeleteFiles] = useState(false);
  const canDelete = isOurs(download.state);
  return (
    <DialogForm
      title={t.removeDownload(name)}
      submit={t.remove}
      danger
      action={action}
      onClose={onClose}
      onSubmit={() => api.delete(`/downloads/${download.id}?files=${canDelete && deleteFiles ? 1 : 0}`).then(onRemoved)}
    >
      <p className="text-muted">{canDelete ? t.removeDownloadText : t.removeListedText} {download.import?.state === 'done' && t.keepsLibrary}</p>
      {canDelete && (
        <label className="flex min-h-10 items-center gap-3">
          <input type="checkbox" className="size-5 accent-main" checked={deleteFiles} onChange={(event) => setDeleteFiles(event.target.checked)} />
          {t.deleteFiles}
        </label>
      )}
    </DialogForm>
  );
}

function DownloadRow({ download, reload }: { download: Download; reload: () => Promise<void> }) {
  const t = useTexts();
  const lang = useLang();
  const [isRemoving, setIsRemoving] = useState(false);
  const { state, progress, speed, secondsLeft, seeders, size } = download;
  const [Icon, color] = LOOKS[state];
  const part = download.kind === 'tv' ? partText(download, t) : '';
  const name = part ? `${download.title}, ${part}` : download.title;
  const isRunning = progress !== null && progress < 1 && isOurs(state);
  const live = isRunning
    ? [
        `${Math.floor(progress * 100)} %`,
        speed !== null && speed > 0 && `${sizeText(speed, lang)}/s`,
        state === 'downloading' && secondsLeft !== null && t.timeLeft(secondsLeft < 60 ? t.underMinute : t.minutes(Math.ceil(secondsLeft / 60))),
        seeders !== null && t.seeders(seeders.toLocaleString(lang)).toLocaleLowerCase(lang),
      ].filter(Boolean)
    : [];
  return (
    <li className="flex gap-4 rounded-2xl bg-panel p-4 sm:gap-5 sm:p-5">
      <Poster src={download.poster} title="" className="w-14 shrink-0 self-start rounded-lg sm:w-16" />
      <div className="min-w-0 flex-1">
        <h2 className="font-title text-lg leading-snug font-bold break-words">
          <Link to={`/${download.kind}/${download.titleId}`} className="hover:underline">
            {download.title}
          </Link>
          {part && <span className="block font-sans text-base font-semibold">{part}</span>}
        </h2>
        <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className={cx('inline-flex items-center gap-2 font-semibold', color)}>
            <Icon className="size-4.5 shrink-0" aria-hidden /> {t.states[state]}
          </span>
          {live.length > 0 && <span className="text-sm text-muted tabular-nums">{live.join(', ')}</span>}
        </p>
        {isRunning && (
          <div role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(progress * 100)} className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-raised-hover">
            <div className="h-full bg-main transition-[width]" style={{ width: `${progress * 100}%` }} />
          </div>
        )}
        <p className="mt-2.5 text-sm wrap-anywhere text-muted">{download.release}</p>
        <p className="mt-1 text-sm text-muted">{[size !== null && sizeText(size, lang), download.source, agoText(download.addedAt, lang), t.addedBy(download.addedBy)].filter(Boolean).join(', ')}</p>
        {download.import && <ImportStatus download={download} state={download.import} reload={reload} />}
      </div>
      <IconButton icon={Trash2} label={`${t.remove}: ${name}`} onClick={() => setIsRemoving(true)} className="-mt-1.5 -mr-1.5" />
      {isRemoving && <RemoveDialog download={download} name={name} onRemoved={reload} onClose={() => setIsRemoving(false)} />}
    </li>
  );
}

export function Downloads() {
  const t = useTexts();
  const list = useLoad<DownloadList>('/downloads');
  const { data, reload } = list;
  usePageTitle(t.downloads);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let isHere = true;
    // The next question waits for the answer to the last one.
    const next = () => {
      timer = setTimeout(() => void (document.hidden ? Promise.resolve() : reload()).finally(() => isHere && next()), EVERY_MS);
    };
    next();
    return () => {
      isHere = false;
      clearTimeout(timer);
    };
  }, [reload]);
  return (
    <div className="mx-auto max-w-4xl pt-4 sm:pt-8">
      <h1 className="mb-5 font-title text-3xl font-bold">{t.downloads}</h1>
      {!data ? (
        <LoadState of={list} />
      ) : (
        <div className="flex flex-col gap-3">
          {data.error && data.downloads.length > 0 && <Notice kind="warn">{describe(t, data.error)}</Notice>}
          {data.subtitlesError && <Notice kind="warn">{t.subtitlesPaused(describe(t, data.subtitlesError))}</Notice>}
          {data.downloads.some((download) => download.state === 'done' && !download.import) && <NoLibrary />}
          {data.downloads.length === 0 ? (
            <div className="rounded-2xl bg-panel px-5 py-8">
              <p className="font-semibold">{t.noDownloads}</p>
              <p className="mt-1 text-muted">{t.noDownloadsHint}</p>
            </div>
          ) : (
            <ul className="flex flex-col gap-3">
              {data.downloads.map((download) => (
                <DownloadRow key={download.id} download={download} reload={reload} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

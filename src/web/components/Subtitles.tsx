import { Captions, CircleCheck, Clock, SearchX } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { FetchedSubtitle, Kind, SubtitleOffer, SubtitleOffers } from '../../shared/api.ts';
import { api, ApiFailure } from '../lib/api.ts';
import { languageList, languageText } from '../lib/format.ts';
import { useAction, useLoad } from '../lib/hooks.ts';
import { useLang, useTexts } from '../lib/i18n.ts';
import { Button, Dialog, Failure, Field, LoadState, Notice, Select } from './ui.tsx';

export interface SubtitleTarget {
  kind: Kind;
  id: number;
  /** Null for a film. */
  episode: { season: number; number: number } | null;
}

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

function Offer({ offer, busy, disabled, isSaved, onPick }: { offer: SubtitleOffer; busy: boolean; disabled: boolean; isSaved: boolean; onPick: () => void }) {
  const t = useTexts();
  const lang = useLang();
  const facts = [
    offer.hearingImpaired && t.hearingImpaired,
    offer.foreignOnly && t.foreignOnly,
    offer.machine && t.machineTranslated,
    t.downloadedTimes(offer.downloads),
  ].filter(Boolean);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-56">
        <p className="flex flex-wrap items-baseline gap-x-3">
          <span className="font-semibold">{languageText(offer.language, lang, t)}</span>
          {offer.exact ? <span className="text-sm font-semibold text-good">{t.exactSubtitles}</span> : offer.sameOrigin && <span className="text-sm text-good">{t.fittingSubtitles}</span>}
        </p>
        <p className="text-sm wrap-anywhere">{offer.release || t.unnamedRelease}</p>
        <p className="text-sm text-muted">{facts.join(', ')}</p>
      </div>
      {isSaved ? (
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-good" role="status">
          <CircleCheck className="size-4" aria-hidden /> {t.subtitlesSaved}
        </span>
      ) : (
        <Button small busy={busy} disabled={disabled} onClick={onPick}>
          {t.addSubtitles}
        </Button>
      )}
    </li>
  );
}

function SubtitleDialog({ target: { kind, id, episode }, onChanged, onClose }: { target: SubtitleTarget; onChanged?: (() => Promise<void>) | undefined; onClose: () => void }) {
  const t = useTexts();
  const lang = useLang();
  const action = useAction();
  const [video, setVideo] = useState<string | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const place = episode ? { season: episode.season, episode: episode.number } : {};
  const query = new URLSearchParams({ ...(episode ? { season: String(episode.season), episode: String(episode.number) } : {}), ...(video === null ? {} : { video }) });
  const path = `/titles/${kind}/${id}/subtitles`;
  const found = useLoad<SubtitleOffers>(`${path}?${query}`);
  const { data } = found;
  const isOff = found.failure instanceof ApiFailure && found.failure.error?.code === 'opensubtitles-missing';
  const pick = (offer: SubtitleOffer) => {
    setPicked(offer.fileId);
    void action.run(() => api.post(path, { ...place, video: data!.video, fileId: offer.fileId, language: offer.language })).then((ok) => {
      if (!ok) return;
      setSaved(offer.fileId);
      void onChanged?.();
    });
  };
  return (
    <Dialog title={t.subtitlesTitle} onClose={onClose}>
      {isOff ? (
        <Notice
          action={
            <Link to="/settings" className="font-semibold text-main hover:underline">
              {t.setUp}
            </Link>
          }
        >
          {t.opensubtitlesFirst}
        </Notice>
      ) : !data ? (
        <LoadState of={found} />
      ) : (
        <div className="flex flex-col gap-4">
          {data.videos.length > 1 ? (
            <Field label={t.videoFile}>
              {(props) => (
                <Select {...props} value={data.video} disabled={action.busy} onChange={(event) => setVideo(event.target.value)}>
                  {data.videos.map((name) => (
                    <option key={name} value={name}>
                      {fileName(name)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : (
            <p className="text-sm wrap-anywhere text-muted">{fileName(data.video)}</p>
          )}
          <p>{data.present.length > 0 ? t.hasSubtitles(languageList(data.present, lang, t)) : t.hasNoSubtitles}</p>
          <Failure of={action.failure} />
          {data.offers.length === 0 ? (
            <Notice>{t.noSubtitlesFound}</Notice>
          ) : (
            <>
              <p className="text-sm text-muted">{t.subtitlesHint}</p>
              <ul className="divide-y divide-line border-t border-line">
                {data.offers.map((offer) => (
                  <Offer key={offer.fileId} offer={offer} busy={action.busy && picked === offer.fileId} disabled={action.busy} isSaved={saved === offer.fileId} onPick={() => pick(offer)} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** Opens the picking of subtitles. Without a label it is a round picture for lists. */
export function SubtitleButton({ target, label, small, className, onChanged }: { target: SubtitleTarget; label?: string; small?: boolean; className?: string; onChanged?: () => Promise<void> }) {
  const t = useTexts();
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      {label ? (
        <button
          type="button"
          title={label}
          aria-label={label}
          onClick={() => setOpen(true)}
          className="-my-1.5 inline-flex size-10 shrink-0 items-center justify-center rounded-full text-muted hover:bg-raised-hover hover:text-ink"
        >
          <Captions className="size-4.5" aria-hidden />
        </button>
      ) : (
        <Button icon={Captions} small={small ?? false} className={className} onClick={() => setOpen(true)}>
          {t.subtitlesTitle}
        </Button>
      )}
      {isOpen && <SubtitleDialog target={target} onChanged={onChanged} onClose={() => setOpen(false)} />}
    </>
  );
}

const STATES = [
  ['added', CircleCheck, 'text-good'],
  ['waiting', Clock, 'text-muted'],
  ['none', SearchX, 'text-warn'],
] as const;

/** What Stackr has done about missing subtitles. */
export function FetchedSubtitles({ fetched }: { fetched: FetchedSubtitle[] }) {
  const t = useTexts();
  const lang = useLang();
  return STATES.map(([state, Icon, color]) => {
    const counts = new Map<string, number>();
    for (const item of fetched) if (item.state === state) counts.set(item.language, (counts.get(item.language) ?? 0) + 1);
    if (counts.size === 0) return null;
    // With more files the number says how many of them it is about.
    const list = [...counts].map(([code, count]) => languageText(code, lang, t) + (count > 1 ? ` (${count})` : '')).join(', ');
    return (
      <p key={state} className="flex items-start gap-2 text-sm">
        <Icon className={`mt-0.5 size-4 shrink-0 ${color}`} aria-hidden />
        <span className="min-w-0 break-words">{t.fetchedSubtitles[state](list)}</span>
      </p>
    );
  });
}

import { Check, Clapperboard, Download, Star } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { DownloadStage, TitleCard } from '../../shared/api.ts';
import { useLang, useTexts } from '../lib/i18n.ts';
import { cx } from './ui.tsx';

/** The title is written on the poster when there is no picture or when it can't be loaded. */
export function Poster({ src, title, className }: { src: string | null; title: string; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className={cx('flex aspect-2/3 items-center justify-center overflow-hidden rounded-xl bg-panel', className)}>
      {src && broken !== src ? (
        <img src={src} alt="" loading="lazy" className="size-full object-cover" onError={() => setBroken(src)} />
      ) : (
        <span className="flex flex-col items-center gap-3 p-4 text-center text-sm text-muted">
          <Clapperboard className="size-7" aria-hidden />
          <span className="line-clamp-4">{title}</span>
        </span>
      )}
    </span>
  );
}

export function Rating({ value }: { value: number | null }) {
  const t = useTexts();
  const lang = useLang();
  if (value === null) return null;
  const text = value.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (
    <span className="inline-flex items-center gap-1 tabular-nums" title={t.rating(text)}>
      <Star className="size-3.5 fill-main text-main" aria-hidden />
      <span aria-hidden>{text}</span>
      <span className="sr-only">{t.rating(text)}</span>
    </span>
  );
}

export function InLibrary() {
  const t = useTexts();
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-good px-2.5 py-1 text-xs font-bold text-[#06281a]">
      <Check className="size-3.5" strokeWidth={3} aria-hidden /> {t.inLibrary}
    </span>
  );
}

/** Downloaded is not the same as in the library, Jellyfin doesn't have to know about it yet. */
export function Stage({ stage }: { stage: DownloadStage }) {
  const t = useTexts();
  const Icon = stage === 'done' ? Check : Download;
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold', stage === 'done' ? 'bg-ink text-page' : 'bg-main text-main-ink')}>
      <Icon className="size-3.5" strokeWidth={3} aria-hidden /> {t.states[stage]}
    </span>
  );
}

export function TitleTile({ card }: { card: TitleCard }) {
  const t = useTexts();
  return (
    <Link to={`/${card.kind}/${card.id}`} className="group flex min-w-0 flex-col rounded-xl">
      <span className="relative">
        <Poster src={card.poster} title={card.title} className="ring-main transition-shadow group-hover:ring-2" />
        <span className="absolute top-2 left-2 empty:hidden">{card.inLibrary ? <InLibrary /> : card.download && <Stage stage={card.download} />}</span>
      </span>
      <span className="mt-2.5 line-clamp-2 leading-snug font-semibold">{card.title}</span>
      <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-sm text-muted">
        <span>{card.kind === 'movie' ? t.movie : t.tv}</span>
        {card.year && <span className="tabular-nums">{card.year}</span>}
        <Rating value={card.rating} />
      </span>
    </Link>
  );
}

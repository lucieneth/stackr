import type { Lang } from '../../shared/api.ts';
import type { Texts } from './i18n.ts';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** Counted in 1024s, the same way as qBittorrent does. */
export function sizeText(bytes: number, lang: Lang): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString(lang, { maximumFractionDigits: unit > 2 && value < 100 ? 1 : 0 })} ${UNITS[unit]}`;
}

const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400],
  ['month', 30 * 86_400],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
];

export function agoText(at: number, lang: Lang): string {
  const seconds = Math.max(0, (Date.now() - at) / 1000);
  const [unit, length] = STEPS.find(([, step]) => seconds >= step) ?? ['minute', 60];
  return new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(-Math.floor(seconds / length), unit);
}

const languageNames = new Map<Lang, Intl.DisplayNames>();
export function languageText(code: string, lang: Lang, t: Texts): string {
  if (code === 'multi') return t.multi;
  if (code === 'und') return t.unknownLanguage;
  if (!languageNames.has(lang)) languageNames.set(lang, new Intl.DisplayNames(lang, { type: 'language' }));
  return languageNames.get(lang)!.of(code) ?? code;
}
export const languageList = (codes: string[], lang: Lang, t: Texts) => codes.map((code) => languageText(code, lang, t)).join(', ');

/** Which part of a series it is: "2. sezona, 3. díl". Empty for a film. */
export function partText({ seasons, episodes, complete }: { seasons: number[]; episodes: number[]; complete: boolean }, t: Texts): string {
  if (seasons.length === 0) return complete ? t.wholeSeries : '';
  const sorted = [...seasons].sort((a, b) => a - b);
  const season = sorted.length > 1 ? t.seasonNumbers(sorted[0]!, sorted.at(-1)!) : t.seasonNumber(sorted[0]!);
  return episodes.length > 0 ? `${season}, ${t.episodeNumbers([...episodes].sort((a, b) => a - b))}` : season;
}

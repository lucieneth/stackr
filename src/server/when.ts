/** Dates the way sites write them. Without a zone they are taken as UTC. */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const UNITS: [RegExp, number][] = [
  [/^y/, 365 * 86_400_000],
  [/^mo/, 30 * 86_400_000],
  [/^w/, 7 * 86_400_000],
  [/^d/, 86_400_000],
  [/^h/, 3_600_000],
  [/^m/, 60_000],
  [/^s/, 1000],
];

const PIECES: Record<string, string> = {
  yyyy: '(?<year>\\d{4})', yy: '(?<year>\\d{2})', MMMM: '(?<name>\\p{L}+)', MMM: '(?<name>\\p{L}{3})\\p{L}*', MM: '(?<month>\\d{2})', M: '(?<month>\\d{1,2})',
  dddd: '\\p{L}+', ddd: '\\p{L}+', dd: '(?<day>\\d{2})', d: '(?<day>\\d{1,2})', HH: '(?<hour>\\d{2})', H: '(?<hour>\\d{1,2})', hh: '(?<hour>\\d{2})', h: '(?<hour>\\d{1,2})',
  mm: '(?<minute>\\d{2})', m: '(?<minute>\\d{1,2})', ss: '(?<second>\\d{2})', s: '(?<second>\\d{1,2})', tt: '(?<half>[ap])m', t: '(?<half>[ap])', zzz: '(?<zone>[+-]\\d{1,2}:?\\d{2}|z)', zz: '(?<zone>[+-]\\d{1,2})', z: '(?<zone>[+-]\\d{1,2})',
};

/** Reads a date written in a .NET format, for example "dd/MM/yyyy HH:mm zzz". */
export function readDate(text: string, format: string, now = Date.now()): number | null {
  const source = format
    .match(/yyyy|yy|M{1,4}|d{1,4}|HH?|hh?|mm?|ss?|tt?|z{1,3}|f+|'[^']*'|\\.|\s+|./gsu)!
    .map((piece) => PIECES[piece] ?? (/^f+$/.test(piece) ? '\\d+' : /^\s/.test(piece) ? '\\s+' : piece.replace(/^'(.*)'$/s, '$1').replace(/^\\(.)$/s, '$1').replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')))
    .join('');
  let match: RegExpExecArray | null;
  try {
    match = new RegExp(`^\\s*${source}\\s*$`, 'iu').exec(text);
  } catch {
    return null;
  }
  const found = match?.groups;
  if (!found) return null;
  const today = new Date(now);
  const month = found['name'] ? MONTHS.indexOf(found['name'].slice(0, 3).toLowerCase()) : found['month'] ? Number(found['month']) - 1 : found['day'] ? 0 : today.getUTCMonth();
  if (month < 0 || month > 11) return null;
  const year = found['year'] ? Number(found['year']) + (found['year'].length === 2 ? 2000 : 0) : today.getUTCFullYear();
  const day = found['day'] ? Number(found['day']) : month === today.getUTCMonth() && !found['name'] && !found['month'] ? today.getUTCDate() : 1;
  let hour = Number(found['hour'] ?? 0);
  if (found['half']) hour = (hour % 12) + (found['half'].toLowerCase() === 'p' ? 12 : 0);
  const zone = /^([+-])(\d{1,2}):?(\d{2})?$/.exec(found['zone'] ?? '');
  const shift = zone ? (zone[1] === '-' ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3] ?? 0)) * 60_000 : 0;
  const time = Date.UTC(year, month, day, hour, Number(found['minute'] ?? 0), Number(found['second'] ?? 0)) - shift;
  // "Dec. 30" seen in January is from the last year.
  return !found['year'] && time > now + 2 * 86_400_000 ? Date.UTC(year - 1, month, day, hour, Number(found['minute'] ?? 0)) - shift : time;
}

/** "5h 3m ago", "Yesterday 12:25am", "now", seconds since 1970 or a usual date. */
export function readWhen(text: string, now = Date.now()): number | null {
  const value = text.trim().toLowerCase();
  if (!value) return null;
  if (/^\d{9,10}$/.test(value)) return Number(value) * 1000;
  if (/^\d{12,13}$/.test(value)) return Number(value);
  if (/^(just )?now\b/.test(value)) return now;
  const day = /^(today|yesterday)\b[\s,at]*(?:(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?)?/.exec(value);
  if (day) {
    const start = Math.floor(now / 86_400_000) * 86_400_000 - (day[1] === 'yesterday' ? 86_400_000 : 0);
    const hour = day[4] ? (Number(day[2]) % 12) + (day[4] === 'pm' ? 12 : 0) : Number(day[2] ?? 0);
    return start + hour * 3_600_000 + Number(day[3] ?? 0) * 60_000;
  }
  if (/\bago$/.test(value)) {
    const parts = [...value.matchAll(/(\d+(?:[.,]\d+)?|\ban?\b)\s*([a-z]+)/g)];
    const past = parts.reduce((sum, [, count, unit]) => sum + (Number(count!.replace(',', '.')) || 1) * (UNITS.find(([start]) => start.test(unit!))?.[1] ?? 0), 0);
    return parts.length > 0 ? now - past : null;
  }
  const time = Date.parse(/(z|gmt|utc|[+-]\d{2}:?\d{2})$/.test(value) ? text.trim() : `${text.trim()} UTC`);
  return Number.isNaN(time) ? null : time;
}

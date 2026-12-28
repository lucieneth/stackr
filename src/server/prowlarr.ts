import type { ProwlarrImport } from '../shared/api.ts';
import { AppError } from './errors.ts';
import { ask, OutsideError } from './outside.ts';
import { cleanAddress, type Sources } from './sources.ts';

interface RawIndexer {
  id: number;
  name: string;
  enable: boolean;
  protocol: string;
}

/** Without the page that was open in the browser when the address was copied. */
function baseOf(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) throw new AppError(400, 'prowlarr-url');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

/** Adds all the torrent sites from Prowlarr. It keeps signing in to them, Stackr only asks it. */
export async function importFromProwlarr(sources: Sources, address: string, apiKey: string): Promise<ProwlarrImport> {
  const base = baseOf(address);
  // The key must not follow a redirect to somewhere else.
  const answer = await ask(`${base}/api/v1/indexer`, { headers: { 'x-api-key': apiKey }, follow: false }).catch((error: unknown) => {
    throw error instanceof OutsideError ? new AppError(502, 'prowlarr-unreachable') : error;
  });
  if (answer.status === 401 || answer.status === 403) throw new AppError(400, 'prowlarr-key');
  if (answer.status !== 200) throw new AppError(502, 'prowlarr-error', String(answer.status));
  let indexers: RawIndexer[];
  try {
    indexers = JSON.parse(answer.text) as RawIndexer[];
  } catch {
    throw new AppError(400, 'prowlarr-url');
  }
  if (!Array.isArray(indexers)) throw new AppError(400, 'prowlarr-url');

  const known = new Set(sources.list().map((source) => source.address));
  const result: ProwlarrImport = { added: [], skipped: [] };
  const waiting = indexers.filter((indexer) => indexer.protocol === 'torrent' && Number.isInteger(indexer.id));
  const work = async () => {
    for (let indexer = waiting.shift(); indexer; indexer = waiting.shift()) {
      const name = String(indexer.name).trim().slice(0, 100) || `Prowlarr ${indexer.id}`;
      const input = { name, type: 'torznab' as const, url: `${base}/${indexer.id}/api`, apiKey, enabled: indexer.enable === true };
      if (known.has(cleanAddress(input).url)) {
        result.skipped.push(name);
        continue;
      }
      // One that doesn't answer right now stays too, with its error.
      const { enabled, error } = await sources.add(input, true);
      result.added.push({ name, enabled, error });
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  const byName = new Intl.Collator('cs').compare;
  result.added.sort((a, b) => byName(a.name, b.name));
  result.skipped.sort(byName);
  return result;
}

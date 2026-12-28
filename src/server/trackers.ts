import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { guardedGet, isHomeAddress } from './guarded.ts';
import { readBencode } from './torrent.ts';

export interface Counts {
  seeders: number;
  leechers: number;
}

export interface Shared {
  hash: string;
  trackers: string[];
}

const TIMEOUT_MS = 8000;
/** As many as fit in one packet or one address. */
const UDP_BATCH = 70;
const HTTP_BATCH = 30;
const TRACKERS_EACH = 5;
const TRACKERS_ALL = 20;

/**
 * Asks trackers how many people share the torrents. Only ever for public ones. `onCounts` can come several times
 * for one torrent, always with the best number so far: a tracker only knows its own part of the people.
 */
export async function askTrackers(torrents: Shared[], allowLocal: boolean, signal: AbortSignal, onCounts: (hash: string, counts: Counts) => void): Promise<void> {
  const byTracker = new Map<string, Set<string>>();
  for (const { hash, trackers } of torrents) {
    for (const tracker of trackers.slice(0, TRACKERS_EACH)) {
      if (!byTracker.has(tracker)) byTracker.set(tracker, new Set());
      byTracker.get(tracker)!.add(hash);
    }
  }
  const best = new Map<string, Counts>();
  const take = (hash: string, counts: Counts) => {
    const old = best.get(hash);
    // Zero from a tracker that doesn't know the torrent looks the same as zero from one that does.
    if (old && old.seeders + old.leechers >= counts.seeders + counts.leechers) return;
    best.set(hash, counts);
    onCounts(hash, counts);
  };
  const busiest = [...byTracker].sort((a, b) => b[1].size - a[1].size).slice(0, TRACKERS_ALL);
  await Promise.all(
    busiest.map(async ([tracker, hashes]) => {
      const all = [...hashes];
      try {
        const url = new URL(tracker);
        const isUdp = url.protocol === 'udp:';
        if (!isUdp && url.protocol !== 'http:' && url.protocol !== 'https:') return;
        const size = isUdp ? UDP_BATCH : HTTP_BATCH;
        for (let i = 0; i < all.length && !signal.aborted; i += size) {
          const batch = all.slice(i, i + size);
          const counts = isUdp ? await askUdp(url, batch, allowLocal, signal) : await askHttp(url, batch, allowLocal, signal);
          for (const [hash, count] of counts) take(hash, count);
        }
      } catch {
        // Many trackers are dead, that is nothing to report.
      }
    }),
  );
}

async function askUdp(url: URL, hashes: string[], allowLocal: boolean, signal: AbortSignal): Promise<Map<string, Counts>> {
  const { address, family } = await lookup(url.hostname.replace(/^\[|\]$/g, ''));
  if (!allowLocal && isHomeAddress(address)) throw new Error('home address');
  const socket = createSocket(family === 6 ? 'udp6' : 'udp4');
  return new Promise((resolve, reject) => {
    let message: Buffer = Buffer.alloc(0);
    let transaction = randomBytes(4);
    const send = () => socket.send(message, Number(url.port) || 80, address, (error) => error && end(error));
    // Packets get lost.
    const again = setInterval(send, TIMEOUT_MS / 3);
    const limit = setTimeout(() => end(new Error('timeout')), TIMEOUT_MS);
    const stop = () => end(new Error('stopped'));
    const end = (result: Error | Map<string, Counts>) => {
      clearInterval(again);
      clearTimeout(limit);
      signal.removeEventListener('abort', stop);
      try {
        socket.close();
      } catch {
        // Already closed.
      }
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    signal.addEventListener('abort', stop);
    socket.on('error', end);
    socket.on('message', (answer) => {
      if (answer.length < 8 || !answer.subarray(4, 8).equals(transaction)) return;
      const action = answer.readUInt32BE(0);
      if (action === 0 && answer.length >= 16) {
        transaction = randomBytes(4);
        message = Buffer.concat([answer.subarray(8, 16), Buffer.from([0, 0, 0, 2]), transaction, ...hashes.map((hash) => Buffer.from(hash, 'hex'))]);
        send();
      } else if (action === 2) {
        const result = new Map<string, Counts>();
        hashes.forEach((hash, i) => {
          const at = 8 + i * 12;
          if (at + 12 <= answer.length) result.set(hash, { seeders: answer.readUInt32BE(at), leechers: answer.readUInt32BE(at + 8) });
        });
        end(result);
      } else end(new Error('refused'));
    });
    message = Buffer.concat([Buffer.from('0000041727101980', 'hex'), Buffer.from([0, 0, 0, 0]), transaction]);
    if (signal.aborted) stop();
    else send();
  });
}

async function askHttp(url: URL, hashes: string[], allowLocal: boolean, signal: AbortSignal): Promise<Map<string, Counts>> {
  // The rule since ever: "announce" at the end becomes "scrape", other trackers can't be asked.
  const at = url.pathname.lastIndexOf('/') + 1;
  if (!url.pathname.startsWith('announce', at)) return new Map();
  const target = new URL(url);
  target.pathname = `${url.pathname.slice(0, at)}scrape${url.pathname.slice(at + 'announce'.length)}`;
  const query = hashes.map((hash) => `info_hash=${hash.replace(/../g, '%$&')}`).join('&');
  const answer = await guardedGet(`${target.origin}${target.pathname}${target.search ? `${target.search}&` : '?'}${query}`, { allowLocal, timeoutMs: TIMEOUT_MS, maxBytes: 1024 * 1024, signal });
  const result = new Map<string, Counts>();
  if (!('body' in answer) || answer.status !== 200) return result;
  const { value } = readBencode(answer.body);
  const files = typeof value === 'object' && 'files' in value ? value.files : null;
  if (typeof files !== 'object' || files === null || Array.isArray(files) || Buffer.isBuffer(files)) return result;
  for (const hash of hashes) {
    const file = files[Buffer.from(hash, 'hex').toString('latin1')];
    if (typeof file !== 'object' || Array.isArray(file) || Buffer.isBuffer(file)) continue;
    const { complete, incomplete } = file;
    if (typeof complete === 'number' && typeof incomplete === 'number') result.set(hash, { seeders: Math.max(0, complete), leechers: Math.max(0, incomplete) });
  }
  return result;
}

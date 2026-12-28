import { createHash } from 'node:crypto';
import { AppError } from './errors.ts';

export type Bencoded = number | Buffer | Bencoded[] | { [key: string]: Bencoded };

const isDict = (value: Bencoded | undefined): value is { [key: string]: Bencoded } => typeof value === 'object' && !Buffer.isBuffer(value) && !Array.isArray(value);

/** Reads the format of torrents and trackers. Also gives the exact bytes of "info", because the hash is made of them. */
export function readBencode(data: Buffer): { value: Bencoded; info: Buffer | null } {
  let at = 0;
  let info: Buffer | null = null;
  const bad = () => new AppError(400, 'torrent-invalid');
  const until = (end: number): string => {
    const stop = data.indexOf(end, at);
    if (stop < 0 || stop - at > 20) throw bad();
    const value = data.toString('latin1', at, stop);
    at = stop + 1;
    if (!/^-?\d+$/.test(value)) throw bad();
    return value;
  };
  const bytes = (): Buffer => {
    const length = Number(until(0x3a));
    if (length < 0 || at + length > data.length) throw bad();
    at += length;
    return data.subarray(at - length, at);
  };
  const read = (depth: number): Bencoded => {
    if (depth > 40) throw bad();
    const type = data[at];
    if (type === 0x69) {
      at++;
      return Number(until(0x65));
    }
    if (type === 0x6c) {
      at++;
      const items: Bencoded[] = [];
      while (data[at] !== 0x65) items.push(read(depth + 1));
      at++;
      return items;
    }
    if (type === 0x64) {
      at++;
      const dict = Object.create(null) as { [key: string]: Bencoded };
      while (data[at] !== 0x65) {
        const key = bytes().toString('latin1');
        const start = at;
        dict[key] = read(depth + 1);
        if (depth === 0 && key === 'info') info = data.subarray(start, at);
      }
      at++;
      return dict;
    }
    return bytes();
  };
  return { value: read(0), info };
}

export interface Torrent {
  /** The ones qBittorrent can know it by, always 40 characters. */
  hashes: string[];
  /** The one trackers know. */
  hash: string;
  trackers: string[];
  isPrivate: boolean;
  files: { path: string; size: number }[] | null;
  size: number | null;
}

const string = (value: Bencoded | undefined) => (Buffer.isBuffer(value) ? value.toString('utf8') : '');

export function readTorrent(data: Buffer): Torrent {
  const { value, info } = readBencode(data);
  if (!isDict(value) || !isDict(value['info']) || !info) throw new AppError(400, 'torrent-invalid');
  const inside = value['info'];
  const files: { path: string; size: number }[] = [];
  const hasV1 = Buffer.isBuffer(inside['pieces']);
  const hasV2 = inside['meta version'] === 2;
  if (!hasV1 && !hasV2) throw new AppError(400, 'torrent-invalid');

  const add = (parts: string[], size: Bencoded | undefined, padding = false) => {
    if (typeof size === 'number' && !padding) files.push({ path: parts.join('/'), size });
  };
  const list = inside['files'];
  if (Array.isArray(list)) {
    for (const file of list) {
      if (!isDict(file)) continue;
      const parts = Array.isArray(file['path']) ? file['path'].map(string) : [];
      add(parts, file['length'], string(file['attr']).includes('p') || parts[0] === '.pad');
    }
  } else if (hasV1) add([string(inside['name'])], inside['length']);
  else {
    const walk = (node: Bencoded | undefined, parts: string[]) => {
      if (!isDict(node)) return;
      for (const [name, next] of Object.entries(node)) {
        // An empty name holds the file itself.
        if (name === '' && isDict(next)) add(parts, next['length']);
        else walk(next, [...parts, Buffer.from(name, 'latin1').toString('utf8')]);
      }
    };
    walk(inside['file tree'], []);
  }

  const v1 = hasV1 ? createHash('sha1').update(info).digest('hex') : null;
  const v2 = hasV2 ? createHash('sha256').update(info).digest('hex').slice(0, 40) : null;
  const hashes = [v2, v1].filter((hash) => hash !== null);
  const tiers = Array.isArray(value['announce-list']) ? value['announce-list'].flatMap((tier) => (Array.isArray(tier) ? tier.map(string) : [])) : [];
  return {
    hashes,
    hash: v1 ?? v2!,
    trackers: [...new Set([string(value['announce']), ...tiers])].filter(Boolean),
    isPrivate: inside['private'] === 1,
    files,
    size: files.reduce((sum, file) => sum + file.size, 0),
  };
}

function fromBase32(value: string): string {
  let bits = '';
  for (const char of value.toUpperCase()) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0');
  return (bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2).toString(16).padStart(2, '0')).join('');
}

export function readMagnet(link: string): Torrent {
  const params = new URLSearchParams(link.slice(link.indexOf('?') + 1));
  let v1: string | null = null;
  let v2: string | null = null;
  for (const topic of params.getAll('xt')) {
    const old = /^urn:btih:([0-9a-f]{40}|[a-z2-7]{32})$/i.exec(topic);
    if (old) v1 = old[1]!.length === 40 ? old[1]!.toLowerCase() : fromBase32(old[1]!);
    // A multihash: 1220 says it is a sha256 of 32 bytes.
    const next = /^urn:btmh:1220([0-9a-f]{64})$/i.exec(topic);
    if (next) v2 = next[1]!.toLowerCase().slice(0, 40);
  }
  const hashes = [v2, v1].filter((hash) => hash !== null);
  if (hashes.length === 0) throw new AppError(400, 'torrent-invalid');
  const size = Number(params.get('xl'));
  return { hashes, hash: v1 ?? v2!, trackers: params.getAll('tr'), isPrivate: false, files: null, size: size > 0 ? size : null };
}

import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { OutsideError } from './outside.ts';

/**
 * Requests to addresses that come from a feed or a torrent. Strangers write those, so they must not be able
 * to send Stackr to a router or another service at home.
 */

const home = new BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) home.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16]] as const) home.addSubnet(address, bits, 'ipv6');

/** An IPv4 address inside an IPv6 one is checked too, BlockList does that itself. */
export function isHomeAddress(address: string): boolean {
  const version = isIP(address);
  return version === 0 || home.check(address, version === 6 ? 'ipv6' : 'ipv4');
}

export class HomeAddressError extends Error {}

/** Checked at the moment of connecting, so a name can't change its address in between. */
const guardedLookup: LookupFunction = (host, options, done) => {
  dnsLookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return done(error, '', 4);
    if (addresses.length === 0 || addresses.some((item) => isHomeAddress(item.address))) return done(new HomeAddressError(), '', 4);
    if (options.all) done(null, addresses);
    else done(null, addresses[0]!.address, addresses[0]!.family);
  });
};

interface Options {
  /** The one origin that may be at home: the source itself. */
  trusted?: string | undefined;
  allowLocal: boolean;
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal | undefined;
}

export type GuardedAnswer = { status: number; body: Buffer } | { magnet: string };

/** Redirects can end at a magnet link, then that is the answer. */
export async function guardedGet(address: string, options: Options): Promise<GuardedAnswer> {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  let url = address;
  try {
    for (let hop = 0; hop < 6; hop++) {
      if (/^magnet:\?/i.test(url)) return { magnet: url };
      const target = new URL(url);
      const answer = await guardedOnce(target, { free: options.allowLocal || target.origin === options.trusted, maxBytes: options.maxBytes, signal });
      if (answer.location === null) return { status: answer.status, body: answer.body };
      url = /^magnet:/i.test(answer.location) ? answer.location : new URL(answer.location, target).href;
    }
    throw new OutsideError('unreachable');
  } catch (error) {
    if (error instanceof OutsideError || error instanceof HomeAddressError) throw error;
    throw new OutsideError(timeout.aborted ? 'timeout' : 'unreachable');
  }
}

const unzip = promisify(zlib.unzip);
const unbrotli = promisify(zlib.brotliDecompress);

/** Some caches send a compressed page even when nobody asked for one. The limit counts for the unpacked size too. */
async function unpacked(body: Buffer, encoding: string | undefined, maxBytes: number): Promise<Buffer> {
  const unpack = /^\s*(x-)?(gzip|deflate)\s*$/i.test(encoding ?? '') ? unzip : /^\s*br\s*$/i.test(encoding ?? '') ? unbrotli : null;
  if (!unpack || body.length === 0) return body;
  try {
    return await unpack(body, { maxOutputLength: maxBytes });
  } catch (error) {
    throw new OutsideError((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? 'too-big' : 'unreachable');
  }
}

export interface OneAnswer {
  status: number;
  headers: http.IncomingHttpHeaders;
  /** Where a redirect goes. Its body isn't read. */
  location: string | null;
  body: Buffer;
}

/** One request without following redirects. `free` lets it go to an address at home. */
export async function guardedOnce(target: URL, options: { free: boolean; method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string | undefined; maxBytes: number; signal: AbortSignal }): Promise<OneAnswer> {
  const { free, method = 'GET', headers, body, maxBytes, signal } = options;
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new OutsideError('unreachable');
  // The lookup is skipped for addresses written as numbers.
  const literal = target.hostname.replace(/^\[|\]$/g, '');
  if (!free && isIP(literal) && isHomeAddress(literal)) throw new HomeAddressError();
  return new Promise((resolve, reject) => {
    const client = target.protocol === 'https:' ? https : http;
    // No shared connections: one that was opened for the source could be used to go around the check.
    const call = client.request(target, { agent: false, signal, method, headers: { 'user-agent': 'Stackr', ...headers }, ...(free ? {} : { lookup: guardedLookup }) }, (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.destroy();
        return resolve({ status, headers: response.headers, location: response.headers.location, body: Buffer.alloc(0) });
      }
      const parts: Buffer[] = [];
      let size = 0;
      response.on('data', (part: Buffer) => {
        size += part.length;
        if (size > maxBytes) response.destroy(new OutsideError('too-big'));
        else parts.push(part);
      });
      response.on('end', () => {
        unpacked(Buffer.concat(parts), response.headers['content-encoding'], maxBytes).then((whole) => resolve({ status, headers: response.headers, location: null, body: whole }), reject);
      });
      response.on('error', reject);
    });
    call.on('error', reject);
    call.end(body);
  });
}

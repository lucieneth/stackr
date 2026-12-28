import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { Resolution } from '../shared/api.ts';
import { languageOf } from './release.ts';

/** What a video really has inside. */
export interface Media {
  /** 'und' is a track that doesn't say its language. */
  audio: string[];
  subtitles: string[];
  resolution: Resolution | null;
}

/** Track lists are small. More than this means a damaged file. */
const MOST_BYTES = 64 * 1024 * 1024;

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

function resolutionOf(width: number, height: number): Resolution | null {
  if (!width || !height) return null;
  // Wide films have fewer lines and old ones fewer columns, so either is enough.
  if (width > 2600 || height > 1450) return '2160p';
  if (width > 1500 || height > 800) return '1080p';
  if (width > 1050 || height > 600) return '720p';
  return height > 500 ? '576p' : '480p';
}

const unique = (codes: string[]) => [...new Set(codes)];
const code = (tag: string) => languageOf(tag) ?? 'und';

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const TRACKS = 0x1654ae6b;
const TRACK = 0xae;

interface Element {
  id: number;
  /** Where the content starts and how long it is. Null when the file doesn't say. */
  start: number;
  size: number | null;
}

/** Matroska is made of elements: an ID, a size and the content. The first byte says how long the ID and size are. */
function element(buffer: Buffer, at: number): Element | null {
  const first = buffer[at];
  if (!first) return null;
  const idLength = Math.clz32(first) - 23;
  const sizeAt = at + idLength;
  const sizeFirst = buffer[sizeAt];
  if (idLength > 4 || !sizeFirst) return null;
  const sizeLength = Math.clz32(sizeFirst) - 23;
  const start = sizeAt + sizeLength;
  if (start > buffer.length) return null;
  let size = sizeFirst & (0xff >> sizeLength);
  let isUnknown = size === 0xff >> sizeLength;
  for (let i = sizeAt + 1; i < start; i++) {
    size = size * 256 + buffer[i]!;
    isUnknown &&= buffer[i] === 0xff;
  }
  return { id: buffer.readUIntBE(at, idLength), start, size: isUnknown ? null : size };
}

function* children(buffer: Buffer): Generator<{ id: number; data: Buffer }> {
  for (let at = 0; at < buffer.length; ) {
    const item = element(buffer, at);
    if (!item || item.size === null) return;
    yield { id: item.id, data: buffer.subarray(item.start, item.start + item.size) };
    at = item.start + item.size;
  }
}

const numberOf = (data: Buffer) => (data.length > 0 && data.length <= 6 ? data.readUIntBE(0, data.length) : 0);
const textOf = (data: Buffer) => data.toString('latin1').replace(/\0+$/, '');

async function readMatroska(file: FileHandle): Promise<Media | null> {
  let position = 0;
  for (let step = 0; step < 200; step++) {
    const item = element(await readAt(file, position, 12), 0);
    if (!item) return null;
    const start = position + item.start;
    if (item.id === SEGMENT) {
      position = start;
      continue;
    }
    // The tracks are always before the picture itself.
    if (item.id === CLUSTER || item.size === null) return null;
    if (item.id !== TRACKS) {
      position = start + item.size;
      continue;
    }
    if (item.size > MOST_BYTES) return null;
    const media: Media = { audio: [], subtitles: [], resolution: null };
    for (const track of children(await readAt(file, start, item.size))) {
      if (track.id !== TRACK) continue;
      let type = 0;
      // The format says that a missing language means English.
      let old = 'eng';
      let modern = '';
      let width = 0;
      let height = 0;
      let forced = false;
      for (const { id, data } of children(track.data)) {
        if (id === 0x55aa) forced = numberOf(data) === 1;
        else if (id === 0x83) type = numberOf(data);
        else if (id === 0x22b59c) old = textOf(data);
        else if (id === 0x22b59d) modern = textOf(data);
        else if (id === 0xe0)
          for (const part of children(data)) {
            if (part.id === 0xb0) width = numberOf(part.data);
            else if (part.id === 0xba) height = numberOf(part.data);
          }
      }
      if (type === 1) media.resolution ??= resolutionOf(width, height);
      else if (type === 2) media.audio.push(code(modern || old));
      // Forced ones cover only the parts in a foreign language.
      else if (type === 17 && !forced) media.subtitles.push(code(modern || old));
    }
    return media;
  }
  return null;
}

function* boxes(buffer: Buffer): Generator<{ type: string; data: Buffer }> {
  for (let at = 0; at + 8 <= buffer.length; ) {
    let size = buffer.readUInt32BE(at);
    let header = 8;
    if (size === 1 && at + 16 <= buffer.length) {
      size = Number(buffer.readBigUInt64BE(at + 8));
      header = 16;
    } else if (size === 0) size = buffer.length - at;
    if (size < header) return;
    yield { type: buffer.toString('latin1', at + 4, at + 8), data: buffer.subarray(at + header, at + size) };
    at += size;
  }
}

const inside = (buffer: Buffer, type: string): Buffer => [...boxes(buffer)].find((box) => box.type === type)?.data ?? Buffer.alloc(0);

async function readMp4(file: FileHandle, length: number): Promise<Media | null> {
  let position = 0;
  for (let step = 0; step < 200 && position + 8 <= length; step++) {
    const head = await readAt(file, position, 16);
    if (head.length < 8) return null;
    let size = head.readUInt32BE(0);
    if (size === 1 && head.length === 16) size = Number(head.readBigUInt64BE(8));
    else if (size === 0) size = length - position;
    if (size < 8) return null;
    if (head.toString('latin1', 4, 8) !== 'moov') {
      position += size;
      continue;
    }
    if (size > MOST_BYTES) return null;
    const media: Media = { audio: [], subtitles: [], resolution: null };
    for (const track of boxes((await readAt(file, position, size)).subarray(8))) {
      if (track.type !== 'trak') continue;
      const mdia = inside(track.data, 'mdia');
      const kind = inside(mdia, 'hdlr').toString('latin1', 8, 12);
      const mdhd = inside(mdia, 'mdhd');
      const at = mdhd[0] === 1 ? 32 : 20;
      const packed = mdhd.length >= at + 2 ? mdhd.readUInt16BE(at) : 0;
      const language = code(String.fromCharCode(...[10, 5, 0].map((shift) => ((packed >> shift) & 31) + 96)));
      const tkhd = inside(track.data, 'tkhd');
      if (kind === 'vide' && tkhd.length >= 8) media.resolution ??= resolutionOf(tkhd.readUInt32BE(tkhd.length - 8) >>> 16, tkhd.readUInt32BE(tkhd.length - 4) >>> 16);
      else if (kind === 'soun') media.audio.push(language);
      else if (kind === 'sbtl' || kind === 'subt') media.subtitles.push(language);
    }
    return media;
  }
  return null;
}

/** Null when the format is another one or the file is damaged. Nothing depends on it, it only says more. */
export async function readMedia(name: string): Promise<Media | null> {
  const isMatroska = /^\.(?:mkv|webm)$/i.test(path.extname(name));
  if (!isMatroska && !/^\.(?:mp4|m4v|mov)$/i.test(path.extname(name))) return null;
  let file: FileHandle | undefined;
  try {
    file = await open(name, 'r');
    if (isMatroska && (await readAt(file, 0, 4)).readUInt32BE(0) !== EBML) return null;
    const media = isMatroska ? await readMatroska(file) : await readMp4(file, (await file.stat()).size);
    return media && { ...media, audio: unique(media.audio), subtitles: unique(media.subtitles) };
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}

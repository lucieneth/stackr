import { load, type CheerioAPI } from 'cheerio';
import { Parser } from 'htmlparser2';
import { adapter } from 'parse5-htmlparser2-tree-adapter';
import { AppError } from './errors.ts';

/** Real pages have a few dozen levels. Reading gets extremely slow or crashes with tens of thousands, and a site could send that on purpose. */
const MAX_DEPTH = 1000;
/** Characters. Pages with results usually have well under one million. */
const MAX_LENGTH = 4_000_000;

type Parent = Parameters<typeof adapter.appendChild>[0];
type Child = Parameters<typeof adapter.appendChild>[1];

function tooMuch(): never {
  throw new AppError(400, 'source-nothing', 'page');
}

/** Reads a page somebody else wrote. */
export function readPage(text: string, isXml = false): CheerioAPI {
  if (text.length > MAX_LENGTH) tooMuch();
  if (isXml) {
    let depth = 0;
    const counter = new Parser({ onopentagname: () => void (++depth > MAX_DEPTH && tooMuch()), onclosetag: () => void depth-- }, { xmlMode: true });
    counter.end(text);
    return load(text, { xml: true });
  }
  const depths = new WeakMap<object, number>();
  const place = (parent: Parent, child: Child) => {
    const depth = (depths.get(parent) ?? 0) + 1;
    if (depth > MAX_DEPTH) tooMuch();
    depths.set(child, depth);
  };
  const treeAdapter: typeof adapter = {
    ...adapter,
    appendChild(parent, child) {
      place(parent, child);
      adapter.appendChild(parent, child);
    },
    insertBefore(parent, child, next) {
      place(parent, child);
      adapter.insertBefore(parent, child, next);
    },
  };
  return load(text, { treeAdapter } as Parameters<typeof load>[1]);
}

import { AppError } from './errors.ts';

/** The small template language of rule files: {{ if .Keywords }}search/{{ .Keywords }}{{ else }}latest{{ end }} */

export type Value = string | string[];
/** Knows a variable by its whole name, for example ".Config.sort". */
export type Scope = (name: string) => Value | undefined;

type Expression = { kind: 'text'; text: string } | { kind: 'variable'; name: string } | { kind: 'call'; name: string; args: Expression[] };
type Part =
  | { kind: 'text'; text: string }
  | { kind: 'show'; value: Expression }
  | { kind: 'if'; condition: Expression; yes: Part[]; no: Part[] }
  | { kind: 'range'; list: Expression; name: string; body: Part[] };

const unsupported = (what: string) => new AppError(400, 'rules-unsupported', what.trim().slice(0, 100));
const isFull = (value: Value) => value.length > 0;
const asText = (value: Value) => (typeof value === 'string' ? value : value.join(','));
const TRUE = 'True';

const FUNCTIONS: Record<string, (args: Value[]) => Value> = {
  and: (args) => args.find((value) => !isFull(value)) ?? args.at(-1) ?? '',
  or: (args) => args.find(isFull) ?? args.at(-1) ?? '',
  not: ([value = '']) => (isFull(value) ? '' : TRUE),
  eq: ([first = '', ...rest]) => (rest.some((value) => asText(value) === asText(first)) ? TRUE : ''),
  ne: ([first = '', second = '']) => (asText(first) === asText(second) ? '' : TRUE),
  join: ([list = '', separator = '']) => (typeof list === 'string' ? list : list.join(asText(separator))),
  re_replace: ([text = '', pattern = '', replacement = '']) => replaceAll(asText(text), asText(pattern), asText(replacement)),
};

function readExpression(source: string): Expression {
  const tokens = source.match(/"(?:\\.|[^"\\])*"|`[^`]*`|[()]|[^\s()"`]+/g) ?? [];
  let at = 0;
  const one = (): Expression => {
    const token = tokens[at++];
    if (token === undefined || token === ')') throw unsupported(`{{ ${source} }}`);
    if (token === '(') {
      const inner = call();
      if (tokens[at++] !== ')') throw unsupported(`{{ ${source} }}`);
      return inner;
    }
    if (token.startsWith('`')) return { kind: 'text', text: token.slice(1, -1) };
    if (token.startsWith('"')) return { kind: 'text', text: token.slice(1, -1).replace(/\\(.)/g, (_, char: string) => ({ n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' })[char] ?? `\\${char}`) };
    if (/^[.$]/.test(token)) return { kind: 'variable', name: token };
    if (/^-?\d+$/.test(token)) return { kind: 'text', text: token };
    if (Object.hasOwn(FUNCTIONS, token)) return { kind: 'call', name: token, args: [] };
    throw unsupported(`{{ ${source} }}`);
  };
  const call = (): Expression => {
    const first = one();
    if (first.kind !== 'call' || first.args.length > 0) return first;
    const args: Expression[] = [];
    while (at < tokens.length && tokens[at] !== ')') args.push(one());
    return { ...first, args };
  };
  const result = call();
  if (at < tokens.length) throw unsupported(`{{ ${source} }}`);
  return result;
}

function readTemplate(source: string): Part[] {
  const pieces = source.split(/\{\{-?\s*([\s\S]*?)\s*-?\}\}/);
  let at = 0;
  const block = (isInside: boolean): { parts: Part[]; end: string } => {
    const parts: Part[] = [];
    while (at < pieces.length) {
      const piece = pieces[at]!;
      if (at++ % 2 === 0) {
        if (piece) parts.push({ kind: 'text', text: piece });
        continue;
      }
      const [, word, rest = ''] = /^(\S+)\s*([\s\S]*)$/.exec(piece) ?? [];
      if (word === 'if') parts.push(readIf(rest));
      else if (word === 'range') {
        const [, name = '.', list] = /^(?:(?:\$\w+\s*,\s*)?(\$\w+)\s*:=\s*)?([\s\S]+)$/.exec(rest) ?? [];
        const body = block(true);
        if (!list || body.end !== 'end') throw unsupported(source);
        parts.push({ kind: 'range', list: readExpression(list), name, body: body.parts });
      } else if (word === 'else' || word === 'end') {
        if (!isInside) throw unsupported(source);
        return { parts, end: piece };
      } else parts.push({ kind: 'show', value: readExpression(piece) });
    }
    if (isInside) throw unsupported(source);
    return { parts, end: '' };
  };
  const readIf = (condition: string): Part => {
    const yes = block(true);
    let no: Part[] = [];
    if (yes.end.startsWith('else if ')) no = [readIf(yes.end.slice(8))];
    else if (yes.end !== 'end') no = block(true).parts;
    return { kind: 'if', condition: readExpression(condition), yes: yes.parts, no };
  };
  return block(false).parts;
}

const known = new Map<string, Part[]>();

function compile(source: string): Part[] {
  let parts = known.get(source);
  if (!parts) {
    parts = readTemplate(source);
    if (known.size > 5000) known.clear();
    known.set(source, parts);
  }
  return parts;
}

/** Throws when the template needs something Stackr doesn't know. */
export const checkTemplate = (source: string): void => void compile(source);

/** `encode` changes the values that are put in, but not the text around them. */
export function render(source: string, scope: Scope, encode: (value: string, name: string) => string = (value) => value): string {
  if (!source.includes('{{')) return source;
  const evaluate = (expression: Expression, inner: Scope): Value => {
    if (expression.kind === 'text') return expression.text;
    if (expression.kind === 'variable') return expression.name === '.True' ? TRUE : expression.name === '.False' ? '' : (inner(expression.name) ?? '');
    return FUNCTIONS[expression.name]!(expression.args.map((arg) => evaluate(arg, inner)));
  };
  const show = (parts: Part[], inner: Scope): string =>
    parts
      .map((part) => {
        if (part.kind === 'text') return part.text;
        if (part.kind === 'show') return encode(asText(evaluate(part.value, inner)), part.value.kind === 'variable' ? part.value.name : '');
        if (part.kind === 'if') return show(isFull(evaluate(part.condition, inner)) ? part.yes : part.no, inner);
        const list = evaluate(part.list, inner);
        return (typeof list === 'string' ? (list ? [list] : []) : list).map((item) => show(part.body, (name) => (name === part.name ? item : inner(name)))).join('');
      })
      .join('');
  return show(compile(source), scope);
}

const BLOCKS: Record<string, string> = { IsCJKUnifiedIdeographs: '\\u4e00-\\u9fff', IsHiragana: '\\u3040-\\u309f', IsKatakana: '\\u30a0-\\u30ff', IsHangulSyllables: '\\uac00-\\ud7af', IsCyrillic: '\\u0400-\\u04ff' };

/** Rule files are written for .NET, whose patterns are a little different. */
function translate(pattern: string): { source: string; flags: string } {
  const flags = new Set<string>();
  let source = '';
  let inClass = false;
  for (let at = 0; at < pattern.length; at++) {
    const rest = pattern.slice(at);
    const inline = inClass ? null : /^\(\?([ism]+)\)/.exec(rest);
    if (inline) {
      // For the whole pattern, even when it is in the middle.
      for (const flag of inline[1]!) flags.add(flag);
      at += inline[0].length - 1;
      continue;
    }
    const char = pattern[at]!;
    if (char === '[' && !inClass) {
      inClass = true;
      source += '[';
      if (pattern[at + 1] === '^') source += pattern[++at]!;
      // A bracket right at the start is an ordinary character.
      if (pattern[at + 1] === ']') {
        source += '\\]';
        at++;
      }
      continue;
    }
    if (char === '[' && inClass) {
      source += '\\[';
      continue;
    }
    if (char === ']') {
      source += inClass ? ']' : '\\]';
      inClass = false;
      continue;
    }
    if (!inClass && ((char === '{' && !/^\{\d+(,\d*)?\}/.test(rest)) || (char === '}' && !/\{\d+(,\d*)?$/.test(pattern.slice(0, at))))) {
      source += `\\${char}`;
      continue;
    }
    if (char !== '\\') {
      source += char;
      continue;
    }
    const block = /^\\([pP])\{(Is\w+)\}/.exec(rest);
    if (block) {
      const range = BLOCKS[block[2]!];
      if (!range || (block[1] === 'P' && inClass)) throw unsupported(block[0]);
      source += inClass ? range : `[${block[1] === 'P' ? '^' : ''}${range}]`;
      at += block[0].length - 1;
      continue;
    }
    const next = pattern[++at] ?? '';
    // In .NET these know letters like "č" too.
    if (next === 'w') source += inClass ? '\\p{L}\\p{M}\\p{N}_' : '[\\p{L}\\p{M}\\p{N}_]';
    else if (next === 'W' && !inClass) source += '[^\\p{L}\\p{M}\\p{N}_]';
    else if (next === 'A' && !inClass) source += '^';
    else if ((next === 'z' || next === 'Z') && !inClass) source += '$';
    else if (/[a-zA-Z0-9^$\\.*+?()[\]{}|/]/.test(next) || (next === '-' && inClass)) source += `\\${next}`;
    else source += next;
  }
  return { source, flags: [...flags].join('') };
}

const patterns = new Map<string, RegExp>();

export function toRegExp(pattern: string): RegExp {
  let regex = patterns.get(pattern);
  if (!regex) {
    const { source, flags } = translate(pattern);
    try {
      regex = new RegExp(source, `${flags}u`);
    } catch {
      throw unsupported(pattern);
    }
    if (patterns.size > 2000) patterns.clear();
    patterns.set(pattern, regex);
  }
  return regex;
}

export function replaceAll(text: string, pattern: string, replacement: string): string {
  const regex = toRegExp(pattern);
  return text.replace(new RegExp(regex.source, `${regex.flags}g`), replacement.replace(/\$0(?!\d)/g, '$$&').replace(/\$\{(\d+)\}/g, '$$$1').replace(/\$\{(\w+)\}/g, '$$<$1>'));
}

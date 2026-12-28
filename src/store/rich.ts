import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import type { Note } from './types';
import { check, validUrl } from './value';

type Child = DefaultTreeAdapterMap['childNode'];
type Marks = {
  bold?: boolean; italic?: boolean; underline?: true; strike?: true;
  code?: true; highlight?: true; mono?: true; color?: string; background?: string; href?: string;
  legacyHref?: string;
};
type LineTag = 'h1' | 'h2' | 'h3' | 'p' | 'pre';
type Box = 'ul' | 'ol' | 'li' | 'blockquote';
export type Style = 'p' | 'h1' | 'h2' | 'h3' | 'quote';
type Run = { text: string; marks: Marks };
type Line = { tag: LineTag; runs: (Run | null)[] };
/** A structural sequence: null is a hard break within a line. No executable markup in SQLite. */
export type Body = ({ open: Box } | { close: Box } | Line)[];

export const UNTITLED = 'Без названия';
export const COPY = ' — копия';

const blocked = new Set(['script', 'style', 'iframe', 'object', 'template', 'svg', 'math', 'noscript', 'textarea']);
const boxes = new Set(['ul', 'ol', 'li', 'blockquote']);
const lines = new Set(['h1', 'h2', 'h3', 'p', 'div', 'pre']);

function color(value?: string): string | undefined {
  if (!value) return;
  const css = value.toLowerCase().replace(/\s+/g, '');
  if (/^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/.test(css)) {
    const hex = css.length < 6 ? css.slice(1).replace(/./g, c => c + c) : css.slice(1);
    return '#' + (hex.endsWith('ff') && hex.length === 8 ? hex.slice(0, 6) : hex);
  }
  if (/^[a-z]{3,24}$/.test(css)) return css;
  const rgb = /^rgba?\((\d{1,3}),(\d{1,3}),(\d{1,3})(?:,([01]?\.?\d+))?\)$/.exec(css);
  if (!rgb) return;
  const channels = rgb.slice(1, 4).map(Number);
  const alpha = Number(rgb[4] ?? 1);
  if (channels.some(c => c > 255) || alpha > 1) return;
  if (alpha < 1) channels.push(Math.round(alpha * 255));
  return '#' + channels.map(c => c.toString(16).padStart(2, '0')).join('');
}

function marksOf(el: DefaultTreeAdapterMap['element'], parent: Marks): Marks {
  const v = { ...parent };
  const attr = (name: string) => el.attrs.find(a => a.name === name)?.value;
  switch (el.tagName) {
    case 'b': case 'strong': v.bold = true; break;
    case 'i': case 'em': v.italic = true; break;
    case 'u': v.underline = true; break;
    case 's': case 'del': case 'strike': v.strike = true; break;
    case 'code': v.code = true; break;
    case 'mark': v.highlight = true; break;
    case 'font':
      if (attr('face') === 'monospace') v.mono = true;
      if (color(attr('color'))) v.color = color(attr('color'));
      break;
    case 'a': {
      const href = attr('href');
      if (href && validUrl(href)) v.href = /^https?:\/\//i.test(href) ? href : 'https://' + href;
      else if (href && /^mailto:[^<>"\s]+$/i.test(href)) v.legacyHref = href;
      break;
    }
  }
  for (const pair of (attr('style') || '').toLowerCase().split(';')) {
    const [key, val] = pair.split(':').map(s => s.trim());
    if (!val) continue;
    switch (key) {
      case 'font-weight':
        if (/^(bold|[6-9]00)$/.test(val)) v.bold = true;
        if (/^(normal|400)$/.test(val)) v.bold = false;
        break;
      case 'font-style':
        if (val === 'normal' || val === 'italic') v.italic = val === 'italic';
        break;
      case 'text-decoration': case 'text-decoration-line':
        if (val.includes('underline')) v.underline = true;
        if (val.includes('line-through')) v.strike = true;
        break;
      case 'color': if (color(val)) v.color = color(val); break;
      case 'background': case 'background-color': if (color(val)) v.background = color(val); break;
      case 'font-family': if (val === 'monospace') v.mono = true; break;
    }
  }
  return v;
}

function append(line: Line, text: string, marks: Marks) {
  if (!text) return;
  const last = line.runs[line.runs.length - 1];
  if (last && inline('', last.marks) === inline('', marks)) last.text += text;
  else line.runs.push({ text, marks });
}

export function asText(value: string, style: Style = 'p'): Body {
  const result: Body = [];
  for (const text of value.split(/\r\n?|\n/)) {
    if (style === 'quote') result.push({ open: 'blockquote' });
    result.push({ tag: style === 'quote' ? 'p' : style, runs: text ? [{ text, marks: {} }] : [] });
    if (style === 'quote') result.push({ close: 'blockquote' });
  }
  return result;
}

export function decodeRich(html: string, style: Style = 'p'): Body {
  // Most plain sheets have no attributes, escapes or nested markup. Avoid a
  // full HTML tokenizer for this exact grammar, especially during bulk import.
  if (style === 'p') {
    const simple: Body = [];
    const atom = /<(h[123]|p)>([^<&\n\r\u0000]*)<\/\1>/g;
    let offset = 0;
    for (let match = atom.exec(html); match && match.index === offset; match = atom.exec(html)) {
      const text = match[2]!;
      simple.push({ tag: match[1] as LineTag, runs: text ? [{ text, marks: {} }] : [] });
      offset = atom.lastIndex;
    }
    if (offset === html.length) return simple;
  }
  const body: Body = [];
  let active: Line | undefined;
  let quote = false;
  function end() {
    if (active && active.runs.length === 1 && active.runs[0] === null) active.runs = [];
    if (quote) body.push({ close: 'blockquote' });
    quote = false;
    active = undefined;
  }
  function begin(tag: Style | 'pre') {
    if (tag === 'quote') {
      body.push({ open: 'blockquote' });
      quote = true;
    }
    active = { tag: tag === 'quote' ? 'p' : tag, runs: [] };
    body.push(active);
    return active;
  }
  function walk(nodes: Child[], marks: Marks, base: Style, depth: number) {
    check(depth < 256, 'Слишком глубокая вложенность в оформлении текста.');
    for (const node of nodes) {
      if ('value' in node) {
        if (!active && !node.value.trim()) continue;
        const line = active ?? begin(base);
        const parts = node.value.split('\n');
        parts.forEach((s, i) => {
          if (i) line.runs.push(null);
          append(line, s, line.tag === 'pre' ? {} : marks);
        });
        continue;
      }
      if (!('tagName' in node)) continue;
      const tag = node.tagName;
      if (blocked.has(tag)) continue;
      const next = marksOf(node, marks);
      if (tag === 'br') {
        if (depth === 0) { if (!active) begin(base); end(); }
        else (active ?? begin(base)).runs.push(null);
      } else if (boxes.has(tag)) {
        end();
        body.push({ open: tag as Box });
        walk(node.childNodes, next, 'p', depth + 1);
        end();
        body.push({ close: tag as Box });
      } else if (lines.has(tag)) {
        end();
        const nested = node.childNodes.some(c => 'tagName' in c && (lines.has(c.tagName) || boxes.has(c.tagName)));
        if (!nested) begin(tag === 'p' || tag === 'div' ? base : tag as LineTag);
        walk(node.childNodes, next, base, depth + 1);
        end();
      } else walk(node.childNodes, next, base, depth + 1);
    }
  }
  walk(parseFragment(html).childNodes, {}, style, 0);
  end();
  return body;
}

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function inline(value: string, marks: Marks): string {
  let text = escape(value);
  function wrap(tag: string, attrs = '') { text = '<' + tag + attrs + '>' + text + '</' + tag + '>'; }
  if (marks.bold) wrap('strong');
  if (marks.italic) wrap('em');
  if (marks.underline) wrap('u');
  if (marks.strike) wrap('s');
  if (marks.code) wrap('code');
  if (marks.highlight) wrap('mark');
  if (marks.bold === false) wrap('span', ' style="font-weight: normal;"');
  if (marks.italic === false) wrap('span', ' style="font-style: normal;"');
  if (marks.mono) wrap('span', ' style="font-family: monospace;"');
  if (marks.color && color(marks.color)) wrap('span', ' style="color: ' + color(marks.color) + ';"');
  if (marks.background && color(marks.background)) wrap('span', ' style="background-color: ' + color(marks.background) + ';"');
  if (marks.href && validUrl(marks.href)) wrap('a', ' href="' + escape(marks.href) + '"');
  else if (marks.legacyHref && /^mailto:[^<>"\s]+$/i.test(marks.legacyHref))
    wrap('a', ' href="' + escape(marks.legacyHref) + '"');
  return text;
}

export function encodeRich(body: Body): string {
  return body.map(node => {
    if ('open' in node || 'close' in node) {
      const tag = 'open' in node ? node.open : node.close;
      check(boxes.has(tag), 'Неизвестный тип списка.');
      return ('open' in node ? '<' : '</') + tag + '>';
    }
    const { tag, runs } = node;
    check(lines.has(tag), 'Неизвестный стиль абзаца.');
    const content = runs.map(run => run === null ? (tag === 'pre' ? '\n' : '<br>') : inline(run.text, run.marks)).join('');
    return '<' + tag + '>' + (tag === 'pre' && content.startsWith('\n') ? '\n' : '') + content + '</' + tag + '>';
  }).join('');
}

export function plain(body: Body): string {
  return body.flatMap(line => 'runs' in line ? [line.runs.map(r => r?.text ?? '\n').join('')] : []).join('\n');
}

function first(body: Body) {
  for (const line of body) {
    if (!('runs' in line)) continue;
    let start = 0;
    for (let i = 0; i <= line.runs.length; i++) {
      if (line.runs[i]) continue;
      const text = line.runs.slice(start, i).map(r => r!.text).join('').trim();
      if (text) return { text, line, start, end: i };
      start = i + 1;
    }
  }
}

export function fullTitle(note: Note): string {
  if (note.mode === 'builder') return note.title.trim() || UNTITLED;
  return first(decodeRich(note.html))?.text || UNTITLED;
}

export function bodyTitle(body: Body): string {
  const title = first(body)?.text || UNTITLED;
  if (title.length <= 80) return title;
  const suffix = title.match(/ — копия(?: [0-9]+)?$/)?.[0] ?? '';
  return Array.from(title.slice(0, title.length - suffix.length)).slice(0, 80 - suffix.length).join('') + suffix;
}

export function titleOf(note: Note): string {
  return note.mode === 'sheet' ? bodyTitle(decodeRich(note.html)) : fullTitle(note);
}

export function renameNote(note: Note, replacement?: string, suffix = COPY): Note {
  const name = replacement ?? fullTitle(note) + suffix;
  if (note.mode === 'builder') return { ...note, title: name };
  const body = decodeRich(note.html);
  const found = first(body);
  if (found) {
    const { text, line, start, end } = found;
    if (name === text) return note;
    if (replacement !== undefined) line.runs.splice(start, end - start, { text: name, marks: {} });
    else line.runs.splice(end, 0, { text: suffix, marks: {} });
  } else body.unshift(...asText(name, 'h1'));
  const renamed = { ...note, html: encodeRich(body) };
  return { ...renamed, title: titleOf(renamed) };
}

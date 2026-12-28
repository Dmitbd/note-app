import type { Block, Cell, Color, Column, FolderId, Item, Note, Row, TableBlock } from './types';
import { asText, decodeRich, encodeRich, plain, bodyTitle, UNTITLED, type Body } from './rich';
import { check, parseNumber, StoreError, validDate } from './value';

export type RecordValue = Record<string, unknown>;
export type Source = 'archive' | 'draft' | 'save' | 'read';
const INVALID = 'Проверь структуру файла. В нём есть повреждённые или неизвестные данные.';
const INCOMPLETE_NUMBER = 'Закончи ввод числа или очисти ячейку.';

export function record(value: unknown, keys?: string): RecordValue {
  check(value !== null && typeof value === 'object' && !Array.isArray(value), INVALID);
  if (keys !== undefined) {
    const allowed = keys.split(' ');
    check(Object.keys(value).every(k => allowed.includes(k)), INVALID);
  }
  return value as RecordValue;
}
export function str(value: unknown): string {
  check(typeof value === 'string', INVALID);
  return value;
}
function flag(value: unknown = false): boolean {
  check(typeof value === 'boolean', INVALID);
  return value;
}
export function id(value: unknown): string {
  check(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(value) &&
    !Object.prototype.hasOwnProperty.call(Object.prototype, value), 'Неверный идентификатор.');
  return value;
}
export function folderId(value: unknown): FolderId {
  return value === null ? null : id(value);
}
export function sequence(value: unknown): (RecordValue & { id: string })[] {
  check(Array.isArray(value), INVALID);
  const seen = new Set<string>();
  for (const item of value) {
    const key = id(record(item).id);
    check(!seen.has(key), 'В файле есть повторяющиеся идентификаторы.');
    seen.add(key);
  }
  return value;
}

function oneOf<const T extends readonly string[]>(value: unknown, choices: T): T[number] {
  check(choices.includes(str(value)), INVALID);
  return value as T[number];
}

function date(value: unknown): string {
  check(value === '' || (typeof value === 'string' && validDate(value)), 'Проверь дату.');
  return value;
}

function rating(value: unknown): number | '' {
  check(value === '' || (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5),
    'Проверь оценку. Она должна быть от 1 до 5.');
  return value;
}

function item(input: RecordValue, source: Source): Item {
  const { id: key, text, checked, link = '', detail = '', date: day = '', rating: score = '' } =
    record(input, 'id text checked detail link date rating');
  return {
    id: id(key), text: str(text), checked: flag(checked), link: str(link), detail: str(detail),
    date: date(day), rating: score === 0 && source !== 'archive' ? 0 : rating(score) || 0,
  };
}

function column(input: RecordValue): Column {
  const { id: key, name, type, width = 'auto' } = record(input, 'id type name width');
  return {
    id: id(key), name: str(name), type: oneOf(type, ['text', 'link', 'checkbox', 'number', 'date', 'rating']),
    width: oneOf(width, ['auto', 'wide', 'normal', 'compact']),
  };
}

function cell(value: unknown, type: Column['type'], source: Source): Cell {
  switch (type) {
    case 'checkbox': check(typeof value === 'boolean', INVALID); return value;
    case 'date': return date(value);
    case 'rating': return rating(value);
    case 'link': case 'text': return str(value);
    case 'number': {
      if (value === '' || (typeof value === 'number' && Number.isFinite(value))) return value;
      check(typeof value === 'string' && (source === 'draft' || source === 'save'), INVALID);
      if (source === 'draft') return value;
      const parsed = parseNumber(value);
      check(parsed !== null, INCOMPLETE_NUMBER);
      return parsed;
    }
  }
}

function row(input: RecordValue, index: number, columns: Column[], source: Source): Row {
  record(input, 'id values');
  const data = record(input.values);
  const values: Record<string, Cell> = {};
  check(Object.keys(data).length === columns.length, 'Количество ячеек не совпадает с количеством столбцов.');
  for (const [i, col] of columns.entries()) {
    try {
      values[col.id] = cell(data[col.id], col.type, source);
    } catch (e) {
      if (e instanceof StoreError && source !== 'archive') throw e;
      throw new StoreError('Проверь значение в таблице. Строка ' + (index + 1) + ', столбец ' + (i + 1) + '.');
    }
  }
  return { id: id(input.id), values };
}

function block(b: RecordValue, source: Source): Block {
  const key = id(b.id);
  const color: Color = oneOf(b.color, ['none', 'peach', 'blue', 'sage', 'lavender']);
  const common = 'id type color ';
  switch (b.type) {
    case 'text': {
      const { align = 'left', style = 'p', text, html = '' } = record(b, common + 'align style text html');
      const base = oneOf(style, ['p', 'h1', 'h2', 'h3', 'quote']);
      str(text);
      const body = str(html).trim() ? decodeRich(str(html), base) : asText(str(text), base);
      return {
        id: key, type: 'text', color, align: oneOf(align, ['left', 'center', 'right']),
        html: encodeRich(body), text: plain(body),
      };
    }
    case 'list': {
      const { title = '', checkboxes, numbered, details, links, dates, rating: stars } =
        record(b, common + 'title checkboxes numbered details links dates rating items');
      const items = sequence(b.items).map(i => item(i, source));
      return {
        id: key, type: 'list', color, title: (str(title).trim() || source === 'draft') ? str(title) : '',
        checkboxes: flag(checkboxes), numbered: flag(numbered) && !checkboxes, details: flag(details),
        links: flag(links), dates: flag(dates), rating: flag(stars),
        items: source === 'save' ? items.filter(i => i.text.trim() || i.detail.trim() || i.link.trim() ||
          i.date || i.checked || i.rating) : items,
      };
    }
    case 'table': {
      record(b, common + 'columns rows pinFirst');
      const columns = sequence(b.columns).map(column);
      const rows = sequence(b.rows);
      check(columns.length || !rows.length, 'В таблице со строками нужны столбцы.');
      return {
        id: key, type: 'table', color, columns, pinFirst: flag(b.pinFirst),
        rows: rows.map((r, i) => row(r, i, columns, source)),
      };
    }
    default: throw new StoreError('В файле есть неизвестный тип блока.');
  }
}

/** All external v1 data, editor snapshots and committed values cross the same boundary. */
export function normalize(input: unknown, source: Source): Note {
  const n = record(input);
  const shared = { id: id(n.id), folderId: folderId(n.folderId) };
  const title = str(n.title);
  if (source === 'archive') check(title.trim(), 'В файле нет названия заметки.');
  const subtitle = source === 'archive' && n.subtitle !== undefined ? str(n.subtitle) : '';
  const common = 'id title folderId mode ' + (source === 'archive' ? 'subtitle ' : '');
  if (n.mode === 'sheet') {
    record(n, common + (source === 'archive' ? 'html autoTitle' : 'html'));
    const body = decodeRich(str(n.html));
    if (subtitle.trim()) body.unshift(...asText(subtitle));
    if (source === 'archive' && !flag(n.autoTitle)) body.unshift(...asText(title, 'h1'));
    return { ...shared, mode: 'sheet', html: encodeRich(body), title: bodyTitle(body) };
  }
  check(n.mode === 'builder', 'Неизвестный формат заметки.');
  record(n, common + 'blocks');
  const blocks = sequence(n.blocks).map(b => block(b, source));
  if (subtitle.trim()) {
    const occupied = new Set(blocks.map(b => b.id));
    let i = 1;
    while (occupied.has('subtitle' + i)) i++;
    blocks.unshift({
      id: 'subtitle' + i, color: 'none', type: 'text', align: 'left',
      text: subtitle, html: encodeRich(asText(subtitle)),
    });
  }
  // Only an explicit edit normalizes the title. Import, immediate marks and
  // opening a saved document must not rename a legacy builder.
  return { ...shared, mode: 'builder', title: source === 'save' ? title.trim() || UNTITLED : title, blocks };
}

/** Internal document v1. Live numeric input is isolated in the envelope of a draft. */
interface Pending { blockId: string; rowId: string; columnId: string; raw: string }
export function encodeDocument(note: Note, pending?: Pending[]) {
  if (note.mode === 'sheet') return { version: 1, kind: note.mode, body: decodeRich(note.html) };
  const blocks = note.blocks.map(b => {
    if (b.type === 'text') return { id: b.id, type: b.type, color: b.color, align: b.align, body: decodeRich(b.html) };
    if (b.type === 'list') return b;
    return mapTable(b, (v, r, c) => {
      if (pending && c.type === 'number' && typeof v === 'string' && v) {
        pending.push({ blockId: b.id, rowId: r.id, columnId: c.id, raw: v });
        return null;
      }
      return v === '' && nullable(c) ? null : v;
    });
  });
  return { version: 1, kind: note.mode, title: note.title, blocks };
}

function nullable(c: Column) {
  return c.type === 'rating' || c.type === 'number' || c.type === 'date';
}

function mapTable(b: TableBlock, convert: (v: Cell, r: Row, c: Column) => Cell | null) {
  return { ...b, rows: b.rows.map(r => {
    const values: Record<string, Cell | null> = {};
    for (const c of b.columns) values[c.id] = convert(r.values[c.id]!, r, c);
    return { id: r.id, values };
  }) };
}

export function snapshot(note: Note): string {
  const pendingNumbers: Pending[] = [];
  return JSON.stringify({ version: 1, document: encodeDocument(note, pendingNumbers), pendingNumbers });
}

export function decodeDocument(key: string, parent: FolderId, json: string, draft = false): Note {
  const root = record(JSON.parse(json));
  const doc = draft ? record(root.document) : root;
  check(root.version === 1 && doc.version === 1 && (doc.kind === 'sheet' || doc.kind === 'builder'),
    'Эта версия документа пока не поддерживается.');
  const shared = { id: key, folderId: parent, mode: doc.kind };
  if (doc.kind === 'sheet') {
    return normalize({ ...shared, html: encodeRich(doc.body as Body), title: '' }, 'read');
  }
  const pending = new Map<string, string>();
  if (draft) {
    check(Array.isArray(root.pendingNumbers), INVALID);
    for (const p of root.pendingNumbers as Pending[]) {
      const k = [id(p.blockId), id(p.rowId), id(p.columnId)].join('/');
      check(!pending.has(k), INVALID);
      pending.set(k, str(p.raw));
    }
  }
  const blocks = sequence(doc.blocks).map(b => {
    if (b.type === 'text') {
      const { body, ...fields } = b;
      return { ...fields, html: encodeRich(body as Body), text: plain(body as Body) };
    }
    if (b.type === 'table') return mapTable(b as unknown as TableBlock, (v, r, c) => {
      const k = [b.id, r.id, c.id].join('/');
      if (c.type === 'number' && pending.has(k)) {
        const raw = pending.get(k)!;
        pending.delete(k);
        return raw;
      }
      return v === null && nullable(c) ? '' : v;
    });
    return b;
  });
  check(pending.size === 0, INVALID);
  return normalize({ ...shared, title: doc.title, blocks }, draft ? 'draft' : 'read');
}

export function searchable(note: Note): string {
  if (note.mode === 'sheet') return plain(decodeRich(note.html));
  const fields: string[] = [];
  for (const b of note.blocks) {
    if (b.type === 'text') fields.push(b.text);
    if (b.type === 'list') {
      fields.push(b.title);
      for (const i of b.items) {
        fields.push(i.text);
        if (b.details) fields.push(i.detail);
        if (b.links) fields.push(i.link);
        if (b.dates) fields.push(i.date);
        if (b.rating && i.rating) fields.push(String(i.rating));
      }
    }
    if (b.type === 'table') {
      for (const c of b.columns) fields.push(c.name);
      for (const r of b.rows) {
        for (const c of b.columns) if (c.type !== 'checkbox') fields.push(String(r.values[c.id]));
      }
    }
  }
  return fields.join(' ');
}

/** Copies never share technical IDs or table keys with their source. */
export function rekey(note: Note, next: () => string): Note {
  if (note.mode === 'sheet') return { ...note, id: next() };
  return {
    ...note, id: next(), blocks: note.blocks.map((b): Block => {
      const key = next();
      if (b.type === 'list') return { ...b, id: key, items: b.items.map(i => ({ ...i, id: next() })) };
      if (b.type === 'text') return { ...b, id: key };
      const columns = b.columns.map(c => ({ ...c, id: next() }));
      return {
        ...b, id: key, columns, rows: b.rows.map(r => {
          const values: Record<string, Cell> = {};
          columns.forEach((c, i) => { values[c.id] = r.values[b.columns[i]!.id]!; });
          return { id: next(), values };
        }),
      };
    }),
  };
}

/** Canonical notes have ordered fields and HTML, with only table keys needing remapping. */
export function comparable(note: Note): string {
  if (note.mode === 'sheet') return JSON.stringify(['sheet', note.title, note.html]);
  const blocks = note.blocks.map(b => {
    if (b.type === 'table') return [b.type, b.color, b.pinFirst, b.columns.map(c => [c.name, c.type, c.width]),
      b.rows.map(r => b.columns.map(c => r.values[c.id]))];
    if (b.type === 'text') return [b.type, b.color, b.align, b.html];
    return [b.type, b.color, b.title, b.checkboxes, b.numbered, b.details, b.links, b.dates, b.rating,
      b.items.map(i => [i.text, i.checked, i.detail, i.link, i.date, i.rating])];
  });
  return JSON.stringify(['builder', note.title, blocks]);
}

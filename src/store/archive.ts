import { comparable, folderId, normalize, record, rekey, sequence, str } from './document';
import type { Archive, FolderTree, Plan } from './api';
import type { Folder, FolderId, Note, NoteInfo } from './types';
import { check, nameKey, StoreError } from './value';

/** JSON.parse applies last-wins for duplicate properties. Scan object keys
 * separately so an untrusted file cannot override a previously valid value. */
function strictJson(input: string): unknown {
  const json = input.replace(/^\uFEFF/, '');
  check(json.trim(), 'Файл пуст. Выбери другой файл JSON.');
  let value: unknown;
  try { value = JSON.parse(json); }
  catch { throw new StoreError('Файл содержит некорректный JSON. Попробуй экспортировать его заново.'); }
  const keys: Set<string>[] = [];
  let depth = 0;
  for (let i = 0; i < json.length; i++) {
    switch (json[i]) {
      case '[': depth++; break;
      case ']': depth--; break;
      case '{': depth++; keys.push(new Set()); break;
      case '}': depth--; keys.pop(); break;
      case '"': {
        const start = i;
        while (json[++i] !== '"') if (json[i] === '\\') i++;
        const end = i + 1;
        while (i + 1 < json.length && /\s/.test(json[i+1]!)) i++;
        if (json[i+1] === ':') {
          const key = JSON.parse(json.slice(start, end)) as string;
          const current = keys[keys.length - 1]!;
          check(!current.has(key), 'В JSON повторяется ключ объекта.');
          current.add(key);
        }
        break;
      }
    }
    check(depth < 100, 'Слишком глубокая вложенность JSON.');
  }
  return value;
}

function exportable(note: Note) {
  if (note.mode === 'sheet') return { ...note, subtitle: '', autoTitle: true };
  return {
    ...note, subtitle: '', blocks: note.blocks.map(b => b.type !== 'list' ? b : {
      ...b, items: b.items.map(i => ({ ...i, rating: i.rating || '' })),
    }),
  };
}

export function parseArchive(input: string): Archive {
  const raw = record(strictJson(input), 'format version exportedAt cardOrder notes folders');
  check(raw.format === 'quiet-notes', 'Нужен JSON, созданный через экспорт в «Заметках».');
  check(raw.version === 1, 'Эта версия файла пока не поддерживается.');
  if (raw.exportedAt !== undefined) str(raw.exportedAt);
  const folders = sequence(raw.folders).map(f => {
    record(f, 'id title parentId');
    const title = str(f.title).trim();
    check(title, 'В файле есть папка без имени.');
    return { id: f.id, title, parentId: folderId(f.parentId) };
  });
  const byId = new Map(folders.map(f => [f.id, f]));
  const done = new Set<string>();
  const ordered: Folder[] = [];
  // Iterative to allow flat arrays describing deeply nested trees.
  for (const f of folders) {
    const path = new Set<string>();
    const branch: Folder[] = [];
    let item: Folder | undefined = f;
    while (item && !done.has(item.id)) {
      check(!path.has(item.id), 'В файле обнаружен цикл вложенных папок.');
      path.add(item.id);
      branch.push(item);
      if (item.parentId === null) break;
      item = byId.get(item.parentId);
      check(item, 'В файле отсутствует родительская папка.');
    }
    for (const part of branch.reverse()) {
      ordered.push(part);
      done.add(part.id);
    }
  }

  const notes = sequence(raw.notes).map((n, i) => {
    try {
      const note = normalize(n, 'archive');
      check(note.folderId === null || byId.has(note.folderId), 'Для заметки не найдена папка.');
      // Prove a single converted legacy record can be written and read back.
      const roundTrip = normalize(JSON.parse(JSON.stringify(exportable(note))), 'archive');
      check(comparable(roundTrip) === comparable(note), 'Невозможно перенести оформление без потерь.');
      return note;
    } catch (e) {
      throw new StoreError('Заметка №' + (i + 1) + '. ' +
        (e instanceof StoreError ? e.message : 'Не удалось прочитать данные.'));
    }
  });
  check(folders.length + notes.length > 0, 'В файле нет заметок или папок.');
  const order: unknown = raw.cardOrder === undefined ? notes.map((_, i) => i) : raw.cardOrder;
  check(Array.isArray(order) && order.length === notes.length && new Set(order).size === notes.length &&
    order.every(n => Number.isInteger(n) && n >= 0 && n < notes.length),
  'Проверь порядок карточек в файле. Каждая заметка должна встречаться в нём один раз.');
  return { folders: ordered, notes, cardOrder: order };
}

/** The tree UI expands a folder selection into its selected descendants.
 * Ancestors are inferred from the final set, including directly selected empty folders. */
export function includeParents(tree: FolderTree, selection?: ReadonlySet<string>): FolderTree {
  if (!selection) return tree;
  const parents = new Map(tree.folders.map(f => [f.id, f.parentId]));
  const included = new Set<string>();
  function visit(key: FolderId) {
    while (key !== null && !included.has(key)) {
      included.add(key);
      key = parents.get(key) ?? null;
    }
  }
  const notes = tree.notes.filter(n => selection.has(n.id));
  for (const n of notes) visit(n.folderId);
  for (const f of tree.folders) if (selection.has(f.id)) visit(f.id);
  return { folders: tree.folders.filter(f => included.has(f.id)), notes };
}

export function encodeArchive(tree: FolderTree, read: (id: string) => Note): string {
  const { folders, notes } = tree;
  check(folders.length + notes.length > 0, 'Ничего не выбрано.');
  const cardOrder = notes.map((_, i) => i).sort((a, b) => notes[b]!.cardSeq - notes[a]!.cardSeq);
  const result = {
    format: 'quiet-notes', version: 1, exportedAt: new Date().toISOString(),
    cardOrder: cardOrder.some((v, i) => i !== v) ? cardOrder : undefined,
    folders, notes: notes.map(info => exportable(read(info.id))),
  };
  return JSON.stringify(result);
}

function path(parent: FolderId, title: string) {
  return JSON.stringify([parent, title]);
}

export function planArchive(
  archive: Archive, destination: FolderId, revision: number, tree: FolderTree,
  read: (id: string) => Note, next: () => string,
): Plan {
  const folders: Folder[] = [];
  const notes: Note[] = [];
  const mapped = new Map<FolderId, FolderId>([[null, destination]]);
  const paths = new Map(tree.folders.map(f => [path(f.parentId, nameKey(f.title)), f.id]));
  for (const f of archive.folders) {
    const parentId = mapped.get(f.parentId)!;
    const k = path(parentId, nameKey(f.title));
    let target = paths.get(k);
    if (!target) {
      target = next();
      paths.set(k, target);
      folders.push({ id: target, parentId, title: f.title });
    }
    mapped.set(f.id, target);
  }

  // Group by final folder + title. Read full local documents only where
  // a candidate exists. Keep counters across the entire file, not per chunk.
  const candidates = new Map<string, NoteInfo[]>();
  for (const info of tree.notes) {
    const k = path(info.folderId, info.title);
    if (!candidates.has(k)) candidates.set(k, []);
    candidates.get(k)!.push(info);
  }
  const groups = new Map<string, Map<string, number>>();
  const positions = new Map<number, number>();
  let conflicts = 0;
  for (const [pos, n] of archive.notes.entries()) {
    const folderId = mapped.get(n.folderId)!;
    const titleKey = path(folderId, n.title);
    const matches = candidates.get(titleKey);
    if (matches) {
      let counts = groups.get(titleKey);
      if (!counts) {
        counts = new Map();
        for (const info of matches) {
          const key = comparable(read(info.id));
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        groups.set(titleKey, counts);
      }
      const key = comparable(n);
      const left = counts.get(key) ?? 0;
      if (left > 0) {
        counts.set(key, left - 1);
        continue;
      }
      if (!counts.has(key)) conflicts++;
    }
    positions.set(pos, notes.length);
    notes.push(rekey({ ...n, folderId }, next));
  }
  const cardOrder = archive.cardOrder.filter(i => positions.has(i)).map(i => positions.get(i)!);
  return { revision, destination, folders, notes, conflicts, skipped: archive.notes.length - notes.length, cardOrder };
}

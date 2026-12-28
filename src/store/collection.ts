import { Database, HAS_DRAFT, NO_FOLDER, OBSOLETE } from './database';
import { decodeDocument, normalize, rekey, searchable, snapshot } from './document';
import type { Draft, DraftInfo, DraftKind, Folder, FolderId, Note, NoteInfo } from './types';
import type { FolderTree, Hit, Restore, Trash } from './api';
import { COPY, renameNote, titleOf, UNTITLED } from './rich';
import { check, nameKey, searchKey } from './value';

const FOLDERS = 'id, title, parent_id AS parentId';
const NOTES = 'id, title, folder_id AS folderId, revision, card_seq AS cardSeq';
const DRAFTS = `d.target_id AS id, d.kind, d.base_revision AS baseRevision, d.title,
                d.folder_id AS folderId, d.edit_seq AS seq, d.saved_at_ms AS savedAt`;
const BRANCH = `WITH RECURSIVE branch(id) AS (
  SELECT id FROM active_folders WHERE id=?
  UNION ALL SELECT f.id FROM active_folders f JOIN branch b ON f.parent_id=b.id
)`;
const TAKEN = 'В этом разделе уже есть папка с таким названием.';
const CYCLE = 'Папку нельзя переместить в себя или собственную подпапку.';

type TrashRecord = Pick<Trash, 'id' | 'deletedAt' | 'oldParentId' | 'title' | 'rootId'> & {
  isFolder: number; oldPath: string;
};

/** Keep offsets of the normalized match in the original spelling, including repeated spaces. */
function highlight(raw: string, query: string, snippet: boolean) {
  const clean = raw.normalize('NFC');
  const collapsed = clean.replace(/\s+/g, ' ');
  const index = collapsed.toLowerCase().replace(/ё/g, 'е').indexOf(query);
  if (index === -1) return { text: clean, start: 0, end: 0 };
  let start = index, end = index + query.length;
  if (clean.length !== collapsed.length) {
    for (const match of clean.matchAll(/\s+/g)) {
      if (match.index >= end) break;
      end += match[0].length - 1;
      if (match.index < start) start += match[0].length - 1;
    }
  }
  if (!snippet) return { text: clean, start, end };
  const from = Math.max(start - 36, 0), to = Math.min(end + 55, clean.length);
  const beginning = from > 0 ? '…' : '';
  return { text: beginning + clean.slice(from, to) + (to < clean.length ? '…' : ''),
    start: start - from + beginning.length, end: end - from + beginning.length };
}

export class Collection extends Database {
  tree(): FolderTree {
    return {
      folders: this.all<Folder>('SELECT ' + FOLDERS + ' FROM active_folders ORDER BY tree_seq'),
      notes: this.all<NoteInfo>('SELECT ' + NOTES + ' FROM active_notes ORDER BY tree_seq'),
    };
  }

  search(input: string): Hit[] {
    const key = searchKey(input);
    if (!key) return [];
    const results = this.all<Pick<Hit, 'id' | 'title' | 'folderId'> & {priority: number}>(`
      SELECT id, title, parent_id AS folderId, 0 AS priority, tree_seq FROM active_folders WHERE instr(search_title, ?)
      UNION ALL
      SELECT id, title, folder_id AS folderId, CASE WHEN instr(search_title, ?) THEN 1 ELSE 2 END, tree_seq
      FROM active_notes WHERE instr(search_title, ?) OR instr(search_body, ?) ORDER BY priority, tree_seq
    `, key, key, key, key);
    return results.map(({ id, title, folderId, priority }) => {
      const by = priority === 0 ? 'folder' : priority === 1 ? 'title' : 'body';
      const text = by === 'body' ? searchable(this.note(id)) : title;
      return { id, title, folderId, by, ...highlight(text, key, by === 'body') };
    });
  }

  note(id: string, trashId?: string): Note {
    const result = this.get<{folder_id: FolderId; document_json: string}>(
      'SELECT folder_id, document_json FROM ' + (trashId ? 'notes WHERE id=? AND trash_id=?' : 'active_notes WHERE id=?'),
      id, ...(trashId ? [trashId] : []));
    check(result, OBSOLETE);
    return decodeDocument(id, result.folder_id, result.document_json);
  }

  drafts() {
    return this.all<DraftInfo>('SELECT ' + DRAFTS + ' FROM drafts d ORDER BY d.write_seq DESC');
  }

  draft(id: string): Draft | null {
    const row = this.get<DraftInfo & { snapshot_json: string }>(
      'SELECT ' + DRAFTS + ', d.snapshot_json FROM drafts d WHERE d.target_id=?', id);
    if (!row) return null;
    const { snapshot_json, ...info } = row;
    return { ...info, note: decodeDocument(info.id, info.folderId, snapshot_json, true) };
  }

  related(id: string) {
    return this.all<DraftInfo>(BRANCH + `
      SELECT ${DRAFTS} FROM drafts d LEFT JOIN active_notes n ON n.id=d.edit_id
      WHERE d.target_id=? OR d.folder_id IN (SELECT id FROM branch) OR n.folder_id IN (SELECT id FROM branch)
      ORDER BY d.write_seq DESC`, id, id);
  }

  private sameFolder(title: string, parent: FolderId, except = '') {
    return !!this.get('SELECT 1 FROM active_folders WHERE parent_id IS ? AND name_key=? AND id<>?',
      parent, nameKey(title), except);
  }

  createFolder(title: string, parentId: FolderId = null): Folder {
    return this.write(() => {
      check(title.trim(), 'Введи название папки.');
      this.requireParent(parentId);
      check(!this.sameFolder(title, parentId), TAKEN);
      const folder = { id: this.generate(), title: title.trim(), parentId };
      this.insertFolder(folder, this.maxima().folder + 1);
      return folder;
    });
  }

  private folder(id: string) {
    return this.get<Folder>('SELECT ' + FOLDERS + ' FROM active_folders WHERE id=?', id);
  }

  private requireNote(id: string) {
    check(!this.get('SELECT 1 FROM drafts WHERE target_id=?', id), HAS_DRAFT);
    const row = this.get<NoteInfo>('SELECT ' + NOTES + ' FROM active_notes WHERE id=?', id);
    check(row, OBSOLETE);
    return row;
  }

  rename(id: string, title: string) {
    this.write(() => {
      const name = title.trim();
      check(name, 'Введи название.');
      const folder = this.folder(id);
      if (folder) {
        check(!this.sameFolder(name, folder.parentId, id), TAKEN);
        this.run('UPDATE folders SET title=?, name_key=?, search_title=? WHERE id=?',
          name, nameKey(name), searchKey(name), id);
      } else {
        const { revision } = this.requireNote(id);
        const renamed = renameNote(this.note(id), name);
        this.replace(renamed, revision);
      }
    });
  }

  move(id: string, parentId: FolderId) {
    this.write(() => {
      this.requireParent(parentId);
      const folder = this.folder(id);
      if (!folder) {
        this.requireNote(id);
        this.run('UPDATE notes SET folder_id=?, revision=revision+1 WHERE id=?', parentId, id);
        return;
      }
      check(!this.get(BRANCH + ' SELECT 1 FROM branch WHERE id=?', id, parentId), CYCLE);
      check(!this.sameFolder(folder.title, parentId, id), TAKEN);
      this.run('UPDATE folders SET parent_id=? WHERE id=?', parentId, id);
    });
  }

  create(mode: Note['mode'], folderId: FolderId = null): Note {
    this.requireParent(folderId);
    const shared = { id: this.generate(), folderId };
    return mode === 'sheet' ? { ...shared, title: UNTITLED, mode, html: '<h1></h1>' }
      : { ...shared, title: '', mode, blocks: [] };
  }

  copy(id: string): Note {
    const original = this.note(id);
    const used = new Set(this.all<{title: string}>('SELECT title FROM active_notes WHERE folder_id IS ?',
      original.folderId).map(n => n.title));
    let copied = renameNote(original);
    for (let i = 2; used.has(copied.title); i++) copied = renameNote(original, undefined, COPY + ' ' + i);
    return rekey(copied, this.ids());
  }

  checkpoint(note: Note, kind: DraftKind, baseRevision: number | null, seq: number) {
    const draft = normalize(note, 'draft');
    const json = snapshot(draft);
    this.write(() => {
      this.requireParent(draft.folderId);
      const changed = this.run(`
        INSERT INTO drafts(target_id,kind,base_revision,folder_id,title,edit_seq,saved_at_ms,write_seq,snapshot_json)
        SELECT ?,?,?,?,?,?,?,last_draft_seq+1,? FROM meta WHERE id=1
        ON CONFLICT(target_id) DO UPDATE SET folder_id=excluded.folder_id, title=excluded.title,
          edit_seq=excluded.edit_seq, saved_at_ms=excluded.saved_at_ms,
          write_seq=excluded.write_seq, snapshot_json=excluded.snapshot_json
        WHERE excluded.edit_seq > drafts.edit_seq AND excluded.kind=drafts.kind
          AND excluded.base_revision IS drafts.base_revision`,
        draft.id, kind, baseRevision, draft.folderId, titleOf(draft), seq, Date.now(), json);
      if (changed) this.run('UPDATE meta SET last_draft_seq=last_draft_seq+1 WHERE id=1');
    }, false);
  }

  discard(id: string, seq?: number) {
    this.write(() => {
      const changed = this.run('DELETE FROM drafts WHERE target_id=? AND (? IS NULL OR edit_seq=?)',
        id, seq ?? null, seq ?? null);
      check(changed || !this.get('SELECT 1 FROM drafts WHERE target_id=?', id), OBSOLETE);
    }, false);
  }

  private replace(note: Note, expected: number) {
    check(this.run(`UPDATE notes SET folder_id=?, title=?, search_title=?, search_body=?, document_json=?,
      revision=revision+1 WHERE id=? AND revision=? AND trash_id IS NULL`,
      note.folderId, ...this.fields(note), note.id, expected) === 1, OBSOLETE);
  }

  save(note: Note, baseRevision: number | null): Note {
    const saved = normalize(note, 'save');
    return this.write(() => {
      this.requireParent(saved.folderId);
      this.run('DELETE FROM drafts WHERE target_id=? AND base_revision IS ?', saved.id, baseRevision);
      if (baseRevision === null) {
        const { tree, card } = this.maxima();
        this.insertNote(saved, tree + 1, card + 1);
      } else {
        this.requireNote(saved.id);
        this.replace(saved, baseRevision);
      }
      return saved;
    });
  }

  mark(note: Note, revision: number): Note {
    const value = normalize(note, 'read');
    return this.write(() => {
      const data = this.requireNote(value.id);
      check(data.folderId === value.folderId && value.mode === 'builder', OBSOLETE);
      this.replace(value, revision);
      return value;
    });
  }

  private path(id: FolderId) {
    const path: string[] = [];
    while (id !== null) {
      const parent = this.folder(id);
      check(parent, NO_FOLDER);
      path.push(parent.title);
      id = parent.parentId;
    }
    return path.reverse();
  }

  remove(id: string) {
    this.write(() => {
      check(!this.related(id).length, HAS_DRAFT);
      const folder = this.folder(id);
      const parent = folder ? folder.parentId : this.requireNote(id).folderId;
      const trashId = this.generate();
      this.run(`INSERT INTO trash_entries (id,root_folder_id,root_note_id,old_parent_id,parent_path_json,deleted_at_ms,deleted_seq)
        SELECT ?,?,?,?,?,?,coalesce(max(deleted_seq),0)+1 FROM trash_entries`,
        trashId, folder ? id : null, folder ? null : id, parent, JSON.stringify(this.path(parent)), Date.now());
      if (folder) {
        this.run(BRANCH + ` UPDATE notes SET trash_id=?, revision=revision+1
          WHERE trash_id IS NULL AND folder_id IN (SELECT id FROM branch)`, id, trashId);
        this.run(BRANCH + ` UPDATE folders SET trash_id=?, parent_id=CASE WHEN id=? THEN NULL ELSE parent_id END
          WHERE id IN (SELECT id FROM branch)`, id, trashId, id);
      } else this.run('UPDATE notes SET trash_id=?, folder_id=NULL, revision=revision+1 WHERE id=?', trashId, id);
    });
  }

  private records(id?: string) {
    return this.all<TrashRecord>(`SELECT t.id, t.old_parent_id AS oldParentId, t.parent_path_json AS oldPath,
      t.deleted_at_ms AS deletedAt, coalesce(t.root_folder_id,t.root_note_id) AS rootId,
      t.root_folder_id IS NOT NULL AS isFolder, coalesce(f.title,n.title) AS title
      FROM trash_entries t LEFT JOIN folders f ON t.root_folder_id=f.id LEFT JOIN notes n ON t.root_note_id=n.id
      WHERE (? IS NULL OR t.id=?) ORDER BY t.deleted_seq DESC`, id ?? null, id ?? null);
  }

  trash(): Trash[] {
    const entries = new Map<string, Trash>();
    for (const { isFolder, oldPath, ...entry } of this.records()) {
      entries.set(entry.id, { ...entry, oldPath: JSON.parse(oldPath), folder: !!isFolder, folders: [], notes: [] });
    }
    if (!entries.size) return [];
    for (const { tid, ...folder } of this.all<Folder & {tid: string}>(
      'SELECT ' + FOLDERS + ', trash_id AS tid FROM folders WHERE trash_id IS NOT NULL ORDER BY tree_seq')) {
      entries.get(tid)!.folders.push(folder);
    }
    for (const { tid, ...note } of this.all<NoteInfo & {tid: string}>(
      'SELECT ' + NOTES + ', trash_id AS tid FROM notes WHERE trash_id IS NOT NULL ORDER BY tree_seq')) {
      entries.get(tid)!.notes.push(note);
    }
    return [...entries.values()];
  }

  previewRestore(trashId: string): Restore {
    const entry = this.records(trashId)[0];
    check(entry, OBSOLETE);
    const missing = entry.oldParentId !== null && !this.folder(entry.oldParentId);
    const parentId = missing ? null : entry.oldParentId;
    let title = entry.title;
    if (entry.isFolder) {
      for (let i = 2; this.sameFolder(title, parentId); i++) title = entry.title + ' (' + i + ')';
    }
    return { parentId, title, missing };
  }

  restore(trashId: string, preview?: Restore) {
    this.write(() => {
      const { title, parentId, missing } = this.previewRestore(trashId);
      check(!preview || (preview.title === title && preview.parentId === parentId && preview.missing === missing),
        'Место восстановления изменилось. Проверь его ещё раз.');
      const entry = this.records(trashId)[0]!;
      if (entry.isFolder) {
        this.run(`UPDATE folders SET parent_id=?, title=?, name_key=?, search_title=? WHERE id=?`,
          parentId, title, nameKey(title), searchKey(title), entry.rootId);
        this.run('UPDATE folders SET trash_id=NULL WHERE trash_id=?', trashId);
      } else this.run('UPDATE notes SET folder_id=? WHERE id=?', parentId, entry.rootId);
      this.run('UPDATE notes SET trash_id=NULL, revision=revision+1 WHERE trash_id=?', trashId);
      check(this.run('DELETE FROM trash_entries WHERE id=?', trashId) === 1, OBSOLETE);
    });
  }

  purge(trashId: string) {
    this.write(() => {
      this.run('DELETE FROM notes WHERE trash_id=?', trashId);
      this.run('DELETE FROM folders WHERE trash_id=?', trashId);
      check(this.run('DELETE FROM trash_entries WHERE id=?', trashId) === 1, OBSOLETE);
    });
  }
}

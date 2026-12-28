import { schema } from './schema';
import type { FolderId, Folder, Note } from './types';
import { id, encodeDocument, searchable } from './document';
import { check, nameKey, searchKey, StoreError } from './value';

type Param = string | number | null;
export interface Connection {
  execSync(sql: string): void;
  runSync(sql: string, ...args: Param[]): { changes: number };
  getFirstSync<T>(sql: string, ...args: Param[]): T | null;
  getAllSync<T>(sql: string, ...args: Param[]): T[];
}

export const OBSOLETE = 'Данные уже изменились. Открой запись заново.';
export const NO_FOLDER = 'Папка больше недоступна. Выбери другую папку.';
export const HAS_DRAFT = 'Сначала разбери незавершённые правки.';
const INVALID_DB = 'Не удалось открыть хранилище. База оставлена без изменений.';

/**
 * One JS thread and one connection. Commands complete synchronously between
 * events, so no unrelated task can enter an open transaction. Import yields
 * between transactions, with normal writes locked until publish or rollback.
 */
export class Database {
  protected locked = false;
  private broken = false;

  constructor(protected readonly db: Connection, private readonly uuid: () => string) {
    const version = this.get<{ user_version: number }>('PRAGMA user_version')!.user_version;
    check(version === 0 || version === 1, 'Нужна более новая версия приложения для этой базы.');
    if (version === 0) check(!this.get("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1"), INVALID_DB);
    db.execSync('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    check(this.get<{foreign_keys: number}>('PRAGMA foreign_keys')?.foreign_keys === 1 &&
      this.get<{synchronous: number}>('PRAGMA synchronous')?.synchronous === 2 &&
      ['wal', 'memory'].includes(this.get<{journal_mode: string}>('PRAGMA journal_mode')!.journal_mode) &&
      this.get<{ok: number}>("SELECT json_valid('{}') AS ok")?.ok === 1, INVALID_DB);
    if (!version) this.transaction(() => {
      db.execSync(schema);
      check(!this.get('PRAGMA foreign_key_check') &&
        this.get<{integrity_check: string}>('PRAGMA integrity_check')?.integrity_check === 'ok', INVALID_DB);
    });
    if (this.get('SELECT 1 FROM import_pending LIMIT 1')) this.clearPending();
  }

  protected get<T>(sql: string, ...args: Param[]) { return this.db.getFirstSync<T>(sql, ...args); }
  protected all<T>(sql: string, ...args: Param[]) { return this.db.getAllSync<T>(sql, ...args); }
  protected run(sql: string, ...args: Param[]) { return this.db.runSync(sql, ...args).changes; }

  protected transaction<T>(action: () => T, bumpRevision = false): T {
    check(!this.broken, INVALID_DB);
    this.db.execSync('BEGIN IMMEDIATE');
    try {
      const result = action();
      if (bumpRevision) this.run('UPDATE meta SET collection_revision = collection_revision + 1 WHERE id=1');
      this.db.execSync('COMMIT');
      return result;
    } catch (e) {
      // SQLITE_FULL may already have rolled back this transaction.
      try { this.db.execSync('ROLLBACK'); } catch (err) {
        if (!/no transaction is active/i.test(String(err))) this.broken = true;
      }
      throw e;
    }
  }

  protected write<T>(action: () => T, bumpRevision = true): T {
    check(!this.locked, 'Заверши импорт перед внесением изменений.');
    return this.transaction(action, bumpRevision);
  }

  protected revision() {
    return this.get<{n: number}>('SELECT collection_revision AS n FROM meta WHERE id=1')!.n;
  }

  protected clearPending() {
    this.transaction(() => {
      this.run('DELETE FROM notes WHERE id IN (SELECT note_id FROM import_pending WHERE note_id IS NOT NULL)');
      this.run('DELETE FROM folders WHERE id IN (SELECT folder_id FROM import_pending WHERE folder_id IS NOT NULL)');
      check(!this.get('SELECT 1 FROM import_pending LIMIT 1'), INVALID_DB);
    });
  }

  protected requireParent(parent: FolderId) {
    if (parent !== null) check(this.get('SELECT 1 FROM active_folders WHERE id=?', parent), NO_FOLDER);
  }

  protected generate(allocated?: Set<string>): string {
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate = id(this.uuid());
      const unavailable = allocated ? allocated.has(candidate)
        : this.get('SELECT 1 FROM reserved_ids WHERE id=? LIMIT 1', candidate);
      if (!unavailable) {
        allocated?.add(candidate);
        return candidate;
      }
    }
    throw new StoreError('Не удалось создать уникальную запись.');
  }

  protected ids() {
    const reserved = new Set(this.all<{id: string}>('SELECT id FROM reserved_ids').map(v => v.id));
    return () => this.generate(reserved);
  }

  protected maxima() {
    return this.get<{folder: number; tree: number; card: number}>(`
      SELECT coalesce((SELECT max(tree_seq) FROM folders),0) AS folder,
             coalesce((SELECT max(tree_seq) FROM notes),0) AS tree,
             coalesce((SELECT max(card_seq) FROM notes),0) AS card`)!;
  }

  protected insertFolder(folder: Folder, seq: number) {
    this.run(`INSERT INTO folders (id, parent_id, title, tree_seq, name_key, search_title)
              VALUES (?,?,?,?,?,?)`, folder.id, folder.parentId, folder.title, seq,
      nameKey(folder.title), searchKey(folder.title));
  }

  protected fields(note: Note) {
    return [note.title, searchKey(note.title), searchKey(searchable(note)), JSON.stringify(encodeDocument(note))];
  }

  protected insertNote(note: Note, seq: number, card: number) {
    this.run(`INSERT INTO notes (id, folder_id, revision, tree_seq, card_seq, title, search_title, search_body, document_json)
              VALUES (?,?,1,?,?,?,?,?,?)`, note.id, note.folderId, seq, card, ...this.fields(note));
  }
}

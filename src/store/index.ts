import { Collection } from './collection';
import { OBSOLETE } from './database';
import { encodeArchive, includeParents, parseArchive, planArchive } from './archive';
import { check, messageOf } from './value';
import type { Archive, ImportResult, Interrupted, Plan, StoreApi } from './api';
import type { Folder, FolderId, Note, NoteInfo } from './types';

export * from './api';
export * from './types';
export type { Connection } from './database';
export { isFull, messageOf, validUrl, validDate, parseNumber, searchKey, nameKey, StoreError } from './value';
export { fullTitle, titleOf } from './rich';
export { includeParents } from './archive';

interface Attempt {
  id: string;
  plan: Plan;
  next: number;
  folders: Map<string, { folder: Folder; seq: number }>;
  staged: Set<string>;
  card: number[];
  tree: number;
  interrupted: boolean;
}

export class Store extends Collection implements StoreApi {
  private attempt?: Attempt;

  exportJson(selection?: ReadonlySet<string>) {
    return encodeArchive(includeParents(this.tree(), selection), key => this.note(key));
  }

  parse(json: string) { return parseArchive(json); }

  plan(archive: Archive, destination: FolderId = null) {
    this.requireParent(destination);
    return planArchive(archive, destination, this.revision(), this.tree(), key => this.note(key), this.ids());
  }

  private stagePath(a: Attempt, destination: FolderId, added: Set<string>) {
    const path: { folder: Folder; seq: number }[] = [];
    let id = destination;
    while (id && !a.staged.has(id) && !added.has(id)) {
      const row = a.folders.get(id);
      if (!row) break;
      path.push(row);
      id = row.folder.parentId;
    }
    for (const { folder, seq } of path.reverse()) {
      this.insertFolder(folder, seq);
      this.run('INSERT INTO import_pending(attempt_id,folder_id) VALUES(?,?)', a.id, folder.id);
      added.add(folder.id);
    }
  }

  /** A note and any new parent folders always commit or roll back together. */
  private stage(a: Attempt, note: Note) {
    const added = new Set<string>();
    this.transaction(() => {
      this.stagePath(a, note.folderId, added);
      this.insertNote(note, a.tree + a.next + 1, a.card[a.next]!);
      this.run('INSERT INTO import_pending(attempt_id,note_id) VALUES(?,?)', a.id, note.id);
    });
    for (const key of added) a.staged.add(key);
    a.next++;
  }

  private counts(a: Attempt) {
    return this.get<{notes: number; folders: number}>(
      'SELECT count(note_id) AS notes, count(folder_id) AS folders FROM import_pending WHERE attempt_id=?', a.id)!;
  }

  /** Publish by deleting membership markers, never by rewriting imported documents. */
  private publish(a: Attempt, complete: boolean): ImportResult {
    const result = this.transaction(() => {
      check(this.revision() === a.plan.revision, OBSOLETE);
      const added = new Set<string>();
      if (complete) {
        for (const folder of a.plan.folders) this.stagePath(a, folder.id, added);
      }
      const { notes, folders } = this.counts(a);
      check(notes === a.next && folders === a.staged.size + added.size, OBSOLETE);
      const included = this.all<NoteInfo>(`SELECT id, folder_id AS folderId, title, revision, card_seq AS cardSeq
        FROM notes WHERE id IN (SELECT note_id FROM import_pending WHERE attempt_id=?) ORDER BY tree_seq`, a.id);
      const parents = this.all<Folder>(`SELECT id, parent_id AS parentId, title
        FROM folders WHERE id IN (SELECT folder_id FROM import_pending WHERE attempt_id=?) ORDER BY tree_seq`, a.id);
      check(this.run('DELETE FROM import_pending WHERE attempt_id=?', a.id) === folders + notes, OBSOLETE);
      return { notes: included, folders: parents, remaining: a.plan.notes.length - notes,
        remainingFolders: a.plan.folders.length - folders, destination: a.plan.destination };
    }, true);
    this.attempt = undefined;
    this.locked = false;
    return result;
  }

  async import(plan: Plan, progress?: (done: number) => void): Promise<ImportResult | Interrupted> {
    check(!this.locked && this.revision() === plan.revision, OBSOLETE);
    check(plan.notes.length || plan.folders.length, 'Все записи уже есть в этой папке.');
    this.requireParent(plan.destination);
    const max = this.maxima();
    const card: number[] = [];
    plan.cardOrder.forEach((i, rank) => { card[i] = max.card + plan.notes.length - rank; });
    const a: Attempt = {
      id: this.generate(), plan, card, tree: max.tree, staged: new Set(), next: 0, interrupted: false,
      folders: new Map(plan.folders.map((folder, i) => [folder.id, { folder, seq: max.folder + i + 1 }])),
    };
    this.attempt = a;
    this.locked = true;
    try {
      let lastPaint = Date.now();
      for (const note of plan.notes) {
        this.stage(a, note);
        progress?.(a.next);
        if (Date.now() - lastPaint > 32) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          lastPaint = Date.now();
        }
      }
      return this.publish(a, true);
    } catch (error) {
      a.interrupted = true;
      const written = this.counts(a).notes;
      if (!written) {
        this.cancel();
        throw error;
      }
      return { interrupted: true, written, message: messageOf(error) };
    }
  }

  keep() {
    check(this.attempt?.interrupted && this.attempt.next > 0, OBSOLETE);
    return this.publish(this.attempt, false);
  }

  cancel() {
    if (!this.attempt) return;
    check(this.attempt.interrupted, 'Дождись завершения импорта.');
    this.clearPending();
    this.attempt = undefined;
    this.locked = false;
  }
}

import type { Draft, DraftInfo, DraftKind, Folder, FolderId, Note, NoteInfo } from './types';

export type FolderTree = { folders: Folder[]; notes: NoteInfo[] };
export interface Trash extends FolderTree {
  id: string; title: string; folder: boolean; oldParentId: FolderId;
  oldPath: string[]; deletedAt: number; rootId: string;
}
export interface Restore { title: string; parentId: FolderId; missing: boolean }
export interface Hit {
  id: string; title: string; folderId: FolderId; by: 'folder' | 'title' | 'body';
  /** Title or snippet with match interval in UTF-16. */
  text: string; start: number; end: number;
}
export interface Archive { folders: Folder[]; notes: Note[]; cardOrder: number[] }
export interface Plan {
  destination: FolderId; revision: number;
  folders: Folder[]; notes: Note[]; skipped: number; conflicts: number;
  cardOrder: number[];
}
export interface ImportResult extends FolderTree {
  remaining: number; remainingFolders: number; destination: FolderId;
}
export interface Interrupted { interrupted: true; written: number; message: string }
export interface StoreApi {
  // All synchronous. Failed writes throw. Use messageOf(error) and isFull(error).
  tree(): FolderTree; // Notes in tree order. For cards, sort copy by cardSeq desc.
  search(query: string): Hit[];
  note(id: string, trashId?: string): Note;
  drafts(): DraftInfo[];
  draft(id: string): Draft | null;
  related(id: string): DraftInfo[]; // note or folder ID
  createFolder(title: string, parentId?: FolderId): Folder;
  rename(id: string, title: string): void; // note or folder
  move(id: string, parentId: FolderId): void;
  create(mode: Note['mode'], folderId?: FolderId): Note; // in memory
  copy(id: string): Note; // in memory
  checkpoint(note: Note, kind: DraftKind, baseRevision: number | null, seq: number): void;
  discard(id: string, seq?: number): void;
  save(note: Note, baseRevision: number | null): Note; // drops related draft
  mark(note: Note, revision: number): Note; // write changes made in read mode
  trash(): Trash[];
  remove(id: string): void; // to trash (note or folder)
  previewRestore(trashId: string): Restore;
  restore(trashId: string, preview?: Restore): void;
  purge(trashId: string): void;
  exportJson(selection?: ReadonlySet<string>): string; // omit for all. Exact selected IDs + implicit ancestors.
  parse(json: string): Archive;
  plan(archive: Archive, destination?: FolderId): Plan;
  import(plan: Plan, progress?: (done: number) => void): Promise<ImportResult | Interrupted>;
  keep(): ImportResult;
  cancel(): void;
}

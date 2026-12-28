export type FolderId = string | null;
export interface Folder { id: string; parentId: FolderId; title: string }
export interface NoteInfo { id: string; folderId: FolderId; title: string; revision: number; cardSeq: number }
export interface Sheet extends Omit<NoteInfo, 'revision' | 'cardSeq'> { mode: 'sheet'; html: string }
export interface Builder extends Omit<NoteInfo, 'revision' | 'cardSeq'> { mode: 'builder'; blocks: Block[] }
export type Note = Sheet | Builder;
export type Color = 'none' | 'sage' | 'peach' | 'lavender' | 'blue';
export type Align = 'left' | 'center' | 'right';
interface BaseBlock { id: string; color: Color }
export interface TextBlock extends BaseBlock { type: 'text'; html: string; text: string; align: Align }
export interface ListBlock extends BaseBlock {
  type: 'list'; title: string; checkboxes: boolean; numbered: boolean;
  details: boolean; links: boolean; dates: boolean; rating: boolean; items: Item[];
}
export interface Item {
  id: string; text: string; checked: boolean; detail: string; link: string; date: string;
  /** 0 means unrated. */
  rating: number;
}
export interface TableBlock extends BaseBlock { type: 'table'; pinFirst: boolean; columns: Column[]; rows: Row[] }
export type ColumnType = 'text' | 'link' | 'date' | 'rating' | 'number' | 'checkbox';
export type Width = 'auto' | 'compact' | 'normal' | 'wide';
export interface Column { id: string; type: ColumnType; name: string; width: Width }
/** '' for empty date, number and rating. Numbers may be raw strings while editing. */
export type Cell = string | boolean | number;
export interface Row { id: string; values: Record<string, Cell> }
export type Block = TextBlock | ListBlock | TableBlock;
export type DraftKind = 'new' | 'copy' | 'edit';
export interface DraftInfo {
  id: string; kind: DraftKind; folderId: FolderId; title: string; savedAt: number;
  baseRevision: number | null; seq: number;
}
export interface Draft extends DraftInfo { note: Note }

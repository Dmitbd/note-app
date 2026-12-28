import type { FolderTree } from './store/api.ts';
import type { FolderId } from './store/types.ts';

export interface Row {
  id: string;
  title: string;
  parent: FolderId;
  folder: boolean;
  depth: number;
  count: number;
  end: number;
}
export class Tree {
  rows: Row[] = [];
  byId = new Map<string, Row>();
  constructor(readonly data: FolderTree) {
    const map = new Map<FolderId, Row[]>();
    const put = (id: string, title: string, parent: FolderId, folder: boolean) => {
      const row = { id, title, parent, folder, depth: 0, count: 0, end: 0 };
      this.byId.set(id, row);
      const group = map.get(parent) ?? [];
      group.push(row);
      map.set(parent, group);
    };
    for (const n of data.notes) put(n.id, n.title, n.folderId, false);
    for (const f of data.folders) put(f.id, f.title, f.parentId, true);
    // Do not limit imported nesting to the depth of the JavaScript call stack.
    const stack = [...(map.get(null) ?? [])].reverse();
    while (stack.length) {
      const row = stack.pop()!;
      row.depth = row.parent ? (this.byId.get(row.parent)?.depth ?? -1) + 1 : 0;
      this.rows.push(row);
      const children = map.get(row.id);
      if (children) for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
    }
    for (let i = this.rows.length - 1; i >= 0; i--) {
      const row = this.rows[i]!;
      row.end = Math.max(row.end, i + 1);
      if (!row.folder) row.count = 1;
      const parent = row.parent && this.byId.get(row.parent);
      if (parent) {
        parent.count += row.count;
        parent.end = Math.max(parent.end, row.end);
      }
    }
  }
  ancestors(id: FolderId): Row[] {
    const result: Row[] = [];
    while (id) {
      const row = this.byId.get(id);
      if (!row) break;
      result.push(row);
      id = row.parent;
    }
    return result.reverse();
  }
  path(id: FolderId, root = 'Без папки') {
    return (
      this.ancestors(id)
        .map((f) => f.title)
        .join(' / ') || root
    );
  }
  branch(id: string) {
    const row = this.byId.get(id);
    return row ? this.rows.slice(this.rows.indexOf(row), row.end) : [];
  }
  visible(open: Set<string>) {
    const rows: Row[] = [];
    for (let i = 0; i < this.rows.length; ) {
      const row = this.rows[i]!;
      rows.push(row);
      i = row.folder && !open.has(row.id) ? row.end : i + 1;
    }
    return rows;
  }
  // Selection stores leaves (notes or empty folders). Ancestors are derived.
  selected(leaves: Set<string>) {
    const marked = new Set<string>(),
      partial = new Set<string>();
    for (let i = this.rows.length - 1; i >= 0; i--) {
      const row = this.rows[i]!;
      if (row.end === i + 1 && leaves.has(row.id)) marked.add(row.id);
      if (row.parent) {
        if (marked.has(row.id)) marked.add(row.parent);
        if (!marked.has(row.id) || partial.has(row.id)) partial.add(row.parent);
      }
    }
    const ids = new Set<string>();
    const states = this.rows.map((row) => {
      if (!marked.has(row.id)) return false;
      ids.add(row.id);
      return partial.has(row.id) ? ('mixed' as const) : true;
    });
    return { ids, states };
  }
  toggle(leaves: Set<string>, row?: Row) {
    const next = new Set(leaves);
    const start = row ? this.rows.indexOf(row) : 0;
    const group = this.rows.slice(start, row?.end).filter((r, i) => r.end === start + i + 1);
    const remove = group.every((r) => leaves.has(r.id));
    for (const r of group)
      if (remove) next.delete(r.id);
      else next.add(r.id);
    return next;
  }
}

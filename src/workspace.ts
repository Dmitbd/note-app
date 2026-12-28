import { createRef } from 'react';
import { Keyboard } from 'react-native';
import type { StoreApi, Trash } from './store/api';
import type { Draft, DraftInfo, FolderId, Note, DraftKind } from './store/types';
import { fullTitle, titleOf, isFull, messageOf } from './store';
import type { EditorHandle } from './editor/NoteEditor';
import { Session } from './session';
import { Tree, type Row } from './tree';
import type { Section, MenuState, CardPosition } from './ui/Collection';

export type Route =
  | { screen: Section }
  | { screen: 'view'; id: string; origin: Origin }
  | { screen: 'edit'; session: Session; origin: Origin; previous: Route; fromMenu: boolean };
type Origin =
  | { kind: 'menu'; query: string; offset: number; reveal?: string }
  | { kind: 'route'; route: Route };
export type Popup =
  | { kind: 'type'; parent: FolderId }
  | { kind: 'folder'; parent: FolderId }
  | { kind: 'rename' | 'move' | 'entry'; row: Row; editing?: boolean }
  | { kind: 'header' }
  | { kind: 'recover'; draft: Draft; action: () => void; reason: string }
  | { kind: 'remove' | 'related'; row: Row }
  | { kind: 'exit'; menu: boolean }
  | { kind: 'purge'; trash: Trash };
export class Workspace {
  route: Route = { screen: 'home' };
  menu = false;
  menuState: MenuState = { query: '', open: new Set(), offset: 0 };
  cards: CardPosition = { offset: 0 };
  tree!: Tree;
  drafts: DraftInfo[] = [];
  bins: Trash[] = [];
  trashItem?: Trash;
  trashNote?: Note;
  trashOffset = 0;
  locked = false;
  popup?: Popup;
  positions = new Map<string, string>();
  editor = createRef<EditorHandle>();
  toastMessage = '';
  timer?: ReturnType<typeof setTimeout>;
  bar = 0;
  editorKey = 0;
  constructor(
    readonly db: StoreApi,
    readonly render: () => void,
  ) {
    this.reload();
  }
  reload() {
    this.tree = new Tree(this.db.tree());
    this.bins = this.db.trash();
    this.drafts = this.db.drafts();
  }
  get edit() {
    return this.route.screen === 'edit' ? this.route.session : undefined;
  }
  get active() {
    return this.route.screen === 'view' ? this.route.id : this.edit?.latest.id;
  }
  get current() {
    return this.edit?.latest ?? (this.route.screen === 'view' ? this.db.note(this.route.id) : undefined);
  }
  get title() {
    if (this.edit) return titleOf(this.edit.latest) || 'Без названия';
    if (this.route.screen === 'view') return this.tree.byId.get(this.route.id)?.title || 'Без названия';
    return (
      this.trashNote?.title ??
      this.trashItem?.title ??
      { home: 'Заметки', all: 'Все заметки', transfer: 'Импорт и экспорт', trash: 'Корзина', edit: '' }[
        this.route.screen
      ]
    );
  }
  toast = (msg: string) => {
    clearTimeout(this.timer);
    this.toastMessage = msg;
    this.render();
    this.timer = setTimeout(() => {
      this.toastMessage = '';
      this.render();
    }, 3000);
  };
  error = (e: unknown) =>
    this.toast(this.locked && isFull(e) ? 'Нет места на устройстве. Ввод приостановлен' : messageOf(e));
  run = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      this.error(e);
    }
  };
  show = (popup?: Popup) => {
    this.popup = popup;
    this.render();
  };
  close = () => {
    if (this.popup?.kind === 'exit') {
      this.edit?.resume();
      this.editor.current?.resume();
    }
    this.show();
  };
  expand(id: FolderId) {
    for (const a of this.tree.ancestors(id)) this.menuState.open.add(a.id);
  }
  origin(): Origin {
    const { query, offset } = this.menuState;
    return this.menu ? { kind: 'menu', query, offset } : { kind: 'route', route: this.route };
  }
  navigate(route: Route, menu = false) {
    Keyboard.dismiss();
    // A parent of a copy may have been moved to the bin from the sidebar.
    while (route.screen === 'view' && !this.tree.byId.has(route.id)) {
      const source: Origin = route.origin;
      if (source.kind === 'menu') {
        Object.assign(this.menuState, { query: source.query, offset: source.offset });
        menu = true;
        route = { screen: 'home' };
      } else route = source.route;
    }
    if (this.edit && this.edit.phase !== 'closed' && route !== this.route) this.edit.retire();
    this.menu = menu;
    this.popup = undefined;
    this.locked = false;
    this.bar = 0;
    if (route.screen !== 'trash') this.trashItem = this.trashNote = undefined;
    this.route = route;
    this.editorKey++;
    this.render();
  }
  select = (screen: Section) => {
    this.menuState.query = '';
    this.menuState.offset = 0;
    this.cards = { offset: 0 };
    this.trashItem = this.trashNote = undefined;
    this.trashOffset = 0;
    this.navigate({ screen });
  };
  toggleMenu = () => {
    if (!this.menu && this.edit) {
      void this.exit('menu');
      return;
    }
    Keyboard.dismiss();
    if (!this.menu) {
      try {
        this.reload();
      } catch {
        this.toast('Не удалось обновить список. Открой меню ещё раз.');
        return;
      }
      const origin = this.route.screen === 'view' ? this.route.origin : null;
      if (origin?.kind !== 'menu') this.menuState.query = '';
    }
    this.menu = !this.menu;
    this.render();
  };
  back = () => {
    if (this.popup) {
      this.close();
      return true;
    }
    if (this.menu) {
      this.toggleMenu();
      return true;
    }
    if (this.route.screen === 'edit') {
      void this.exit('cancel');
      return true;
    }
    if (this.route.screen === 'view') {
      const origin = this.route.origin;
      if (origin.kind === 'menu') {
        Object.assign(this.menuState, {
          query: origin.query,
          offset: origin.offset,
          reveal: origin.reveal,
        });
        this.menu = true;
        this.render();
      } else this.navigate(origin.route);
      return true;
    }
    if (this.trashNote) {
      this.trashNote = undefined;
      if (!this.trashItem?.folder) this.trashItem = undefined;
      this.render();
      return true;
    }
    if (this.trashItem) {
      this.trashItem = undefined;
      this.render();
      return true;
    }
    if (this.route.screen !== 'home') {
      this.select('home');
      return true;
    }
    return false;
  };
  guard(id: string, reason: string, action: () => void) {
    this.run(() => {
      const draft = this.db.draft(id);
      if (draft) this.show({ kind: 'recover', draft, action, reason });
      else action();
    });
  }
  discard(d: DraftInfo, then?: () => void) {
    this.run(() => {
      this.db.discard(d.id, d.seq);
      this.reload();
      if (then) {
        this.popup = undefined;
        then();
      }
      if (this.popup?.kind === 'related' && !this.db.related(this.popup.row.id).length)
        this.popup = undefined;
      this.render();
    });
  }
  read = (id: string) => {
    if (this.edit?.latest.id === id) {
      this.menu = false;
      this.render();
      return;
    }
    this.guard(id, 'откроется сохранённая версия', () => {
      const note = this.db.note(id);
      this.expand(note.folderId);
      this.positions.delete(id);
      this.navigate({ screen: 'view', id, origin: this.origin() });
    });
  };
  resume = (id: string) =>
    this.run(() => {
      const draft = this.db.draft(id);
      if (draft) this.begin(draft.note, draft.kind, draft);
    });
  start = (mode: Note['mode'], parent: FolderId) =>
    this.run(() => this.begin(this.db.create(mode, parent), 'new'));
  copy = (id: string) => this.run(() => this.begin(this.db.copy(id), 'copy'));
  begin(note: Note, kind: DraftKind, draft?: Draft) {
    const base =
      draft?.baseRevision ??
      (kind === 'edit' ? this.tree.data.notes.find((n) => n.id === note.id)!.revision : null);
    const session = new Session(
      note,
      kind,
      base,
      this.db,
      (e) => {
        if (this.edit !== session) return;
        if (isFull(e)) this.locked = true;
        this.error(e);
      },
      draft?.seq,
        () => {
          if (this.edit !== session || !this.locked) return;
          this.locked = false;
          clearTimeout(this.timer);
          this.toastMessage = '';
          this.render();
        },
    );
    const origin =
      kind === 'edit' && !this.menu && this.route.screen === 'view' ? this.route.origin : this.origin();
    const previous = this.route.screen === 'edit' ? this.route.previous : this.route;
    this.navigate({ screen: 'edit', session, origin, previous, fromMenu: this.menu });
  }
  change = (session: Session, note: Note) => {
    if (this.edit !== session) return;
    const title = session.latest.title;
    session.change(note);
    if (title !== session.latest.title) this.render();
  };
  commit = (note: Note) => {
    if (this.route.screen !== 'view' || this.route.id !== note.id) return false;
    try {
      const info = this.tree.data.notes.find((n) => n.id === note.id)!;
      this.db.mark(note, info.revision);
      info.revision++;
      return true;
    } catch (e) {
      this.error(e);
      return false;
    }
  };
  async exit(intent: 'cancel' | 'save' | 'menu') {
    const session = this.edit;
    if (!session) return;
    try {
      if (!(await session.prepare(() => this.editor.current!.flush())) || this.edit !== session) return;
    } catch {
      if (this.edit === session) this.toast('Не удалось получить последнюю правку. Повтори попытку.');
      return;
    }
    if (intent === 'menu' && !session.dirty) {
      session.resume();
      Keyboard.dismiss();
      this.reload();
      this.menu = true;
      this.render();
      return;
    }
    if (intent === 'save' || !session.dirty) this.finish(intent === 'save', false);
    else this.show({ kind: 'exit', menu: intent === 'menu' });
  }
  finish(save: boolean, menu: boolean) {
    if (this.route.screen !== 'edit') return;
    const { session, origin, previous, fromMenu } = this.route;
    if (session.phase !== 'confirming') return;
    this.popup = undefined;
    let finished = false;
    try {
      const result = session.finish(save);
      finished = true;
      const id = session.initial.id;
      this.reload();
      if (result || session.kind === 'edit') {
        const path = this.tree.byId.get(id)?.parent ?? null;
        this.expand(path);
        let back = origin;
        if (session.kind !== 'edit' && fromMenu) {
          this.menuState.query = '';
          this.menuState.reveal = id;
          back = { kind: 'menu', query: '', offset: 0, reveal: id };
        }
        this.navigate({ screen: 'view', id, origin: back }, menu);
      } else this.navigate(previous, menu || fromMenu);
    } catch (e) {
      // The write may already be durable when the subsequent list read fails.
      // Do not invite another edit or duplicate write in a retired session.
      if (finished) {
        this.navigate({ screen: 'home' });
        this.toast('Не удалось обновить список. Открой меню ещё раз.');
        return;
      }
      if (isFull(e)) this.locked = true;
      this.error(e);
      if (!isFull(e) && save) this.editor.current?.focusError();
    }
  }
  name(row: Row) {
    return row.folder ? row.title : fullTitle(this.db.note(row.id)) || row.title;
  }
  form(kind: 'move' | 'rename', row: Row) {
    const open = () => this.show({ kind, row });
    if (row.folder) open();
    else
      this.guard(
        row.id,
        kind === 'move' ? 'можно будет переместить заметку' : 'можно будет переименовать заметку',
        open,
      );
  }
  refreshRow(row: Row) {
    this.reload();
    const updated = this.tree.byId.get(row.id);
    if (updated) this.expand(updated.parent);
    if (row.id === this.active) {
      if (this.edit) {
        this.begin(this.db.note(row.id), 'edit');
        this.menu = true;
      } else this.editorKey++;
    }
    this.close();
  }
  remove(row: Row, confirmed = false) {
    this.run(() => {
      if (this.db.related(row.id).length) {
        this.show({ kind: 'related', row });
        return;
      }
      if (!confirmed && this.tree.branch(row.id).length > 1) {
        this.show({ kind: 'remove', row });
        return;
      }
      const affected = this.tree
        .branch(row.id)
        .some((r) => r.id === this.active || (r.folder && r.id === this.edit?.latest.folderId));
      this.db.remove(row.id);
      this.reload();
      if (affected) this.navigate({ screen: 'home' }, true);
      else this.close();
      this.toast('Перемещено в корзину');
    });
  }
  restore(bin: Trash) {
    this.run(() => {
      const preview = this.db.previewRestore(bin.id);
      this.db.restore(bin.id, preview);
      this.reload();
      this.expand(bin.folder ? bin.rootId : preview.parentId);
      this.toast('Восстановлено');
    });
  }
  purge(bin: Trash) {
    this.run(() => {
      this.db.purge(bin.id);
      this.reload();
      this.close();
      this.toast('Удалено навсегда');
    });
  }
}

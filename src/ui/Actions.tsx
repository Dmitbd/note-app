import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Popup, Workspace } from '../workspace';
import { fullTitle, messageOf } from '../store';
import { Button, Dialog, Field, Icon, SelectFolder, color, counts, s, when } from './kit';

export function Actions({ w, p }: { w: Workspace; p: Popup }) {
  const close = w.close;
  const [name, setName] = useState(() => (p.kind === 'rename' ? w.name(p.row) : ''));
  const [folder, setFolder] = useState(() => (p.kind === 'move' ? p.row.parent : null));
  const [error, setError] = useState('');
  switch (p.kind) {
    case 'type':
      return (
        <Dialog title="Новая заметка" close={close}>
          {(['sheet', 'builder'] as const).map((mode) => {
            const sheet = mode === 'sheet';
            return (
              <Pressable
                key={mode}
                accessibilityRole="button"
                onPress={() => w.start(mode, p.parent)}
                style={({ pressed }) => [
                  s.box,
                  s.row,
                  {
                    gap: 12,
                    padding: 14,
                    minHeight: 92,
                    borderColor: pressed ? color.focus : color.line,
                    backgroundColor: pressed ? color.chosen : color.paper,
                  },
                ]}
              >
                <View
                  style={{
                    width: 50,
                    height: 50,
                    borderRadius: 12,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: sheet ? '#e6f0e3' : '#ecf0f7',
                  }}
                >
                  <Icon
                    name={sheet ? 'file' : 'builder'}
                    size={32}
                    tint={sheet ? color.accent : '#48648b'}
                  />
                </View>
                <View style={[s.flex, { gap: 4 }]}>
                  <Text style={s.name}>{sheet ? 'Лист' : 'Конструктор'}</Text>
                  <Text style={s.label}>
                    {sheet ? 'Свободный текст с форматированием' : 'Текст, списки и таблицы из блоков'}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </Dialog>
      );
    case 'folder':
    case 'rename': {
      const isFolder = p.kind === 'folder' || p.row.folder;
      const submit = () => {
        try {
          if (p.kind === 'folder') {
            const f = w.db.createFolder(name, p.parent);
            w.reload();
            w.expand(f.parentId);
            w.menuState.query = '';
            w.menuState.reveal = f.id;
            w.close();
          } else {
            w.db.rename(p.row.id, name);
            w.refreshRow(p.row);
          }
        } catch (e) {
          setError(messageOf(e));
        }
      };
      return (
        <Dialog
          title={
            p.kind === 'folder'
              ? p.parent
                ? 'Новая подпапка'
                : 'Новая папка'
              : isFolder
                ? 'Переименовать папку'
                : 'Переименовать заметку'
          }
          close={close}
          footer={
            <Button
              kind="main"
              text={p.kind === 'folder' ? 'Создать папку' : 'Сохранить'}
              onPress={submit}
            />
          }
        >
          {p.kind === 'folder' && p.parent && <Text style={s.label}>{w.tree.path(p.parent)}</Text>}
          <Field
            value={name}
            onChange={(v) => {
              setName(v);
              setError('');
            }}
            error={error}
            folder={isFolder}
            submit={submit}
          />
        </Dialog>
      );
    }
    case 'move': {
      const row = p.row;
      const move = () => {
        try {
          if (p.editing) {
            w.editor.current?.move(folder);
            w.close();
          } else {
            w.db.move(row.id, folder);
            w.refreshRow(row);
          }
          w.expand(folder);
        } catch (e) {
          setError(messageOf(e));
        }
      };
      return (
        <Dialog
          title={row.folder ? 'Переместить папку' : 'Переместить заметку'}
          close={close}
          footer={<Button kind="main" text="Переместить" disabled={folder === row.parent} onPress={move} />}
        >
          <Text style={s.label}>
            {row.folder ? w.tree.path(row.id) : p.editing ? w.title : w.name(row)}
          </Text>
          <SelectFolder
            label={row.folder ? 'Родительская папка' : 'Папка'}
            root={row.folder ? 'Верхний уровень' : 'Без папки'}
            tree={w.tree}
            selected={folder}
            exclude={row.folder ? row.id : undefined}
            change={(v) => {
              setError('');
              setFolder(v);
            }}
          />
          {row.folder && (
            <Text style={s.label}>
              {folder ? w.tree.path(folder) + ' / ' : ''}
              {row.title}
            </Text>
          )}
          {!!error && (
            <Text accessibilityLiveRegion="polite" style={s.error}>
              {error}
            </Text>
          )}
        </Dialog>
      );
    }
    case 'entry': {
      const r = p.row;
      return (
        <Dialog title={w.name(r)} position="bottom" close={close}>
          <Text style={s.label}>{w.tree.path(r.parent, r.folder ? 'Верхний уровень' : 'Без папки')}</Text>
          {r.folder ? (
            <>
              <Button
                kind="row"
                icon="plus"
                text="Создать заметку"
                onPress={() => w.show({ kind: 'type', parent: r.id })}
              />
              <Button
                kind="row"
                icon="folderAdd"
                text="Создать подпапку"
                onPress={() => w.show({ kind: 'folder', parent: r.id })}
              />
              <View style={s.divider} />
            </>
          ) : (
            <Button kind="row" icon="copy" text="Создать копию" onPress={() => w.copy(r.id)} />
          )}
          <Button kind="row" text="Переименовать" icon="edit" onPress={() => w.form('rename', r)} />
          <Button
            kind="row"
            text={r.folder ? 'Переместить папку' : 'Переместить заметку'}
            icon="folder"
            onPress={() => w.form('move', r)}
          />
          <View style={s.divider} />
          <Button
            style={{ justifyContent: 'flex-start', paddingHorizontal: 10 }}
            kind="danger"
            text="В корзину"
            icon="trash"
            onPress={() => w.remove(r)}
          />
        </Dialog>
      );
    }
    case 'header': {
      const note = w.current!,
        row = w.tree.byId.get(note.id);
      return (
        <Dialog title={fullTitle(note)} close={close} position="top">
          <Text style={s.label}>{w.tree.path(note.folderId)}</Text>
          {!w.edit && (
            <>
              <Button kind="row" text="Редактировать" icon="edit" onPress={() => w.begin(note, 'edit')} />
              <Button kind="row" text="Копировать" icon="copy" onPress={() => w.copy(note.id)} />
            </>
          )}
          {row && (
            <Button
              kind="row"
              text="Переместить"
              icon="folder"
              disabled={w.locked}
              onPress={() =>
                w.show({ kind: 'move', row: { ...row, parent: note.folderId }, editing: !!w.edit })
              }
            />
          )}
        </Dialog>
      );
    }
    case 'recover':
      return (
        <Dialog title="Восстановить изменения?" close={close}>
          <Text style={s.body}>
            В заметке «{p.draft.title}» остались правки от {when(p.draft.savedAt)}. Если их отбросить,{' '}
            {p.reason}.
          </Text>
          <Button kind="main" text="Продолжить" onPress={() => w.resume(p.draft.id)} />
          <Button kind="danger" text="Отбросить" onPress={() => w.discard(p.draft, p.action)} />
        </Dialog>
      );
    case 'exit':
      return (
        <Dialog title="Сохранить изменения?" close={close} closeLabel="Продолжить редактирование">
          <Button kind="main" text="Сохранить" onPress={() => w.finish(true, p.menu)} />
          <Button kind="danger" text="Уйти" onPress={() => w.finish(false, p.menu)} />
        </Dialog>
      );
    case 'related':
      return (
        <Dialog title="Есть незавершённые правки" close={close}>
          <Text style={s.body}>Сохрани или отбрось эти черновики. Затем снова выбери «В корзину».</Text>
          {w.db.related(p.row.id).map((d) => (
            <View key={d.id} style={[s.box, { padding: 10 }]}>
              <Text style={s.name}>{d.title}</Text>
              <Text style={s.label}>
                {when(d.savedAt)} · {w.tree.path(d.folderId)}
              </Text>
              <View style={s.row}>
                <Button text="Продолжить" onPress={() => w.resume(d.id)} />
                <Button kind="danger" text="Отбросить" onPress={() => w.discard(d)} />
              </View>
            </View>
          ))}
        </Dialog>
      );
    case 'remove':
    case 'purge': {
      const purge = p.kind === 'purge';
      const label = purge ? p.trash.title : p.row.title;
      const n = purge ? p.trash.notes.length : p.row.count;
      const f = purge ? Math.max(0, p.trash.folders.length - 1) : w.tree.branch(p.row.id).length - 1 - n;
      return (
        <Dialog title={purge ? 'Удалить навсегда?' : 'Переместить в корзину?'} close={close}>
          <Text style={s.name}>{label}</Text>
          <Text style={s.label}>{counts(n, f)}</Text>
          <Text style={s.body}>
            {purge
              ? 'Восстановить содержимое после удаления не получится.'
              : 'Папка переместится вместе со всем содержимым.'}
          </Text>
          <Button kind="outline" text="Отмена" onPress={close} />
          <Button
            kind="delete"
            text={purge ? 'Удалить навсегда' : 'В корзину'}
            onPress={() => (purge ? w.purge(p.trash) : w.remove(p.row, true))}
          />
        </Dialog>
      );
    }
  }
}

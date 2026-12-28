import { ScrollView, Text, View, Pressable } from 'react-native';
import type { Trash } from '../store';
import type { Workspace } from '../workspace';
import { Tree } from '../tree';
import { Button, Icon, Empty, counts, s, color } from './kit';

export function Recycle({ w }: { w: Workspace }) {
  if (!w.bins.length) return <Empty icon="trash" text="Корзина пуста" />;
  function open(t: Trash, id?: string) {
    w.run(() => {
      const note = id || !t.folder ? w.db.note(id ?? t.rootId, t.id) : undefined;
      w.trashItem = t;
      w.trashNote = note;
      w.render();
    });
  }
  const bin = w.trashItem;
  if (bin) {
    const tree = new Tree({
      notes: bin.notes,
      folders: bin.folders.map((f) => (f.id === bin.rootId ? { ...f, parentId: null } : f)),
    });
    return (
      <ScrollView contentContainerStyle={s.page}>
        <Text style={s.label}>{counts(bin.notes.length, bin.folders.length - 1)}</Text>
        {tree.rows
          .filter((r) => r.id !== bin.rootId)
          .map((r) => (
            <Pressable
              disabled={r.folder}
              key={r.id}
              accessibilityRole={r.folder ? 'header' : 'button'}
              onPress={() => open(bin, r.id)}
              style={({ pressed }) => [
                s.row,
                s.gap,
                { minHeight: 54, padding: 8, backgroundColor: pressed ? color.chosen : color.paper },
              ]}
            >
              <Icon name={r.folder ? 'folder' : 'file'} />
              <View style={s.flex}>
                <Text style={s.name}>{r.title}</Text>
                <Text style={s.label}>{tree.path(r.parent)}</Text>
              </View>
              {!r.folder && <Icon name="next" />}
            </Pressable>
          ))}
      </ScrollView>
    );
  }
  return (
    <ScrollView
      contentContainerStyle={s.page}
      contentOffset={{ x: 0, y: w.trashOffset }}
      onScroll={(e) => {
        w.trashOffset = e.nativeEvent.contentOffset.y;
      }}
      scrollEventThrottle={32}
    >
      {w.bins.map((t) => {
        const preview = w.db.previewRestore(t.id);
        return (
          <View style={[s.box, { padding: 12, gap: 6 }]} key={t.id}>
            <Pressable
              onPress={() => open(t)}
              accessibilityRole="button"
              style={({ pressed }) => [
                s.row,
                s.gap,
                { minHeight: 54, backgroundColor: pressed ? color.chosen : color.paper },
              ]}
            >
              <Icon name={t.folder ? 'folder' : 'file'} />
              <View style={s.flex}>
                <Text style={s.name}>{t.title}</Text>
                <Text style={s.label}>
                  {t.oldPath.join(' / ') || (t.folder ? 'Верхний уровень' : 'Без папки')}
                </Text>
              </View>
              <Icon name="next" />
            </Pressable>
            <Text style={s.label}>
              {new Date(t.deletedAt).toLocaleDateString('ru-RU')}
              {t.folder ? '   ·   ' + counts(t.notes.length, t.folders.length - 1) : ''}
            </Text>
            {preview.missing && (
              <Text style={s.body}>
                Прежней папки нет. Место восстановления — {t.folder ? 'верхний уровень' : '«Без папки»'}.
              </Text>
            )}
            {preview.title !== t.title && (
              <Text style={s.body}>После восстановления — «{preview.title}»</Text>
            )}
            <Button text="Восстановить" kind="outline" onPress={() => w.restore(t)} />
            <Button
              text="Удалить навсегда"
              kind="danger"
              onPress={() => w.show({ kind: 'purge', trash: t })}
            />
          </View>
        );
      })}
    </ScrollView>
  );
}

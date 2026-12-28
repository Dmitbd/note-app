import { useState } from 'react';
import { requireNativeModule } from 'expo';
import { ActivityIndicator, FlatList, Pressable, ScrollView, Text, View } from 'react-native';
import type { Workspace } from '../workspace';
import {
  messageOf,
  StoreError,
  type Archive,
  type Plan,
  type Interrupted,
  type ImportResult,
  type FolderId,
} from '../store';
import { Button, Icon, Dialog, SelectFolder, counts, s, color } from './kit';

const files = requireNativeModule<{
  pick: (name: string | null, content: string | null) => Promise<{ name: string; content: string } | null>;
}>('TransferFiles');
type Preview = { archive: Archive; name: string; plan: Plan };
function remainder({ remaining, remainingFolders }: ImportResult) {
  function amount(n: number, one: string, few: string, many: string) {
    if (!n) return '';
    const last = n % 10;
    const teen = n % 100 >= 11 && n % 100 <= 14;
    const noun = teen ? many : last === 1 ? one : last >= 2 && last <= 4 ? few : many;
    return n + ' ' + noun;
  }
  return [
    amount(remaining, 'заметку', 'заметки', 'заметок'),
    amount(remainingFolders, 'папку', 'папки', 'папок'),
  ].filter(Boolean).join(' и ');
}
const labelOf = (e: unknown) =>
  e instanceof StoreError
    ? messageOf(e)
    : typeof e === 'object' &&
        e &&
        'code' in e &&
        /^E_(READ|WRITE|EXTENSION|URI|PICK|RAM|BUSY)$/.test(String(e.code)) &&
        e instanceof Error
      ? e.message
      : messageOf(e);

export function Transfer({ w }: { w: Workspace }) {
  const { tree, db } = w;
  const [manual, setManual] = useState(false),
    [leaves, setLeaves] = useState(new Set<string>());
  const [busy, setBusy] = useState(''),
    [inputError, setInputError] = useState(''),
    [outputError, setOutputError] = useState('');
  const [preview, setPreview] = useState<Preview>(),
    [issue, setIssue] = useState<Interrupted>(),
    [result, setResult] = useState<ImportResult>();
  const selection = tree.selected(leaves);
  const n = manual ? tree.data.notes.filter((t) => selection.ids.has(t.id)).length : tree.data.notes.length;
  const f = manual ? selection.ids.size - n : tree.data.folders.length;
  async function pick() {
    if (busy) return;
    setInputError('');
    setBusy('Проверка файла');
    try {
      const data = await files.pick(null, null);
      if (data) {
        const archive = db.parse(data.content);
        setPreview({ name: data.name, archive, plan: db.plan(archive) });
      }
    } catch (e) {
      setInputError(labelOf(e));
    } finally {
      setBusy('');
    }
  }
  async function save() {
    if (busy) return;
    setOutputError('');
    setBusy('Выгрузка заметок');
    try {
      const today = new Date();
      const day = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      const json = db.exportJson(manual ? leaves : undefined);
      const saved = await files.pick('Заметки-' + day + '.json', json);
      if (saved) w.toast('Файл сохранён');
    } catch (e) {
      setOutputError(labelOf(e));
    } finally {
      setBusy('');
    }
  }
  function choose(id: FolderId) {
    if (preview) w.run(() => setPreview({ ...preview, plan: db.plan(preview.archive, id) }));
  }
  function complete(out: ImportResult) {
    setResult(out);
    setIssue(undefined);
    setPreview(undefined);
    w.reload();
    w.expand(out.destination);
    w.render();
  }
  async function start() {
    if (!preview || busy) return;
    setBusy('Импорт');
    try {
      const out = await db.import(preview.plan, (count) =>
        setBusy('Импорт · ' + count + ' из ' + preview.plan.notes.length),
      );
      if ('interrupted' in out) setIssue(out);
      else complete(out);
    } catch (e) {
      setPreview(undefined);
      setInputError(labelOf(e));
    } finally {
      setBusy('');
    }
  }
  function cancel() {
    w.run(() => {
      db.cancel();
      setIssue(undefined);
      setPreview(undefined);
    });
  }
  const p = preview?.plan;
  const root = 'Верхний уровень';
  const all = selection.ids.size === tree.rows.length;
  return (
    <>
      <ScrollView
        contentContainerStyle={[s.page, { paddingBottom: 30 }]}
        importantForAccessibility={busy || preview || result ? 'no-hide-descendants' : 'auto'}
      >
        <Text style={s.heading}>Импорт</Text>
        <Text style={s.body}>
          Перенеси заметки из файла JSON. Перед добавлением можно проверить состав и выбрать папку.
        </Text>
        <Button text="Выбрать файл" icon="upload" kind="outline" onPress={pick} />
        {!!inputError && (
          <Text style={s.error} accessibilityLiveRegion="polite">
            {inputError}
          </Text>
        )}
        <View style={s.divider} />
        <Text style={s.heading}>Экспорт</Text>
        <Text style={s.label}>Что экспортировать?</Text>
        <View>
          {[false, true].map((value) => (
            <Pressable
              key={String(value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: manual === value }}
              onPress={() => setManual(value)}
              style={({ pressed }) => [
                s.row,
                { minHeight: 48, gap: 10, backgroundColor: pressed ? color.chosen : color.paper },
              ]}
            >
              <View
                style={{
                  borderRadius: 10,
                  height: 20,
                  width: 20,
                  borderWidth: manual === value ? 6 : 1,
                  borderColor: color.accent,
                }}
              />
              <Text style={s.body}>{value ? 'Только выбранные' : 'Все заметки'}</Text>
            </Pressable>
          ))}
        </View>
        {manual && (
          <View style={[s.box, { overflow: 'hidden' }]}>
            <View style={[s.row, { justifyContent: 'space-between', backgroundColor: color.canvas }]}>
              <Button disabled={all} text="Выбрать все" onPress={() => setLeaves(tree.toggle(leaves))} />
              <Button text="Снять выбор" disabled={!leaves.size} onPress={() => setLeaves(new Set())} />
            </View>
            <ScrollView nestedScrollEnabled style={{ maxHeight: 236 }}>
              {tree.rows.map((r, i) => {
                const checked = selection.states[i]!;
                return (
                  <Pressable
                    key={r.id}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked }}
                    onPress={() => setLeaves(tree.toggle(leaves, r))}
                    style={({ pressed }) => [
                      s.row,
                      {
                        paddingHorizontal: 10,
                        paddingLeft: 12 + Math.min(70, r.depth * 14),
                        gap: 8,
                        minHeight: 48,
                        backgroundColor: pressed || checked ? color.chosen : color.paper,
                      },
                    ]}
                  >
                    <View
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 4,
                        borderColor: color.accent,
                        borderWidth: 1,
                        justifyContent: 'center',
                        alignItems: 'center',
                        backgroundColor: checked ? color.accent : color.paper,
                      }}
                    >
                      {!!checked && (
                        <Icon name={checked === 'mixed' ? 'minus' : 'check'} size={16} tint="#fff" />
                      )}
                    </View>
                    <Icon name={r.folder ? 'folder' : 'file'} size={17} />
                    <Text style={[s.body, s.flex]}>{r.title}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        )}
        <Text style={s.label}>
          Структура папок сохранится. Корзина и черновики в файл не входят. Файл можно прочитать без пароля.
        </Text>
        <Text style={s.label}>{n + f ? counts(n, f) : 'Ничего не выбрано'}</Text>
        <Button text="Скачать JSON" kind="main" icon="download" disabled={!n && !f} onPress={save} />
        {!!outputError && (
          <Text style={s.error} accessibilityLiveRegion="polite">
            {outputError}
          </Text>
        )}
      </ScrollView>
      {busy ? (
        <Dialog title={busy} blocking close={() => {}}>
          <ActivityIndicator color={color.accent} />
        </Dialog>
      ) : issue && p ? (
        <Dialog title="Импорт прерван" close={cancel}>
          <Text style={s.body}>{issue.message}</Text>
          <Text style={s.body}>
            Перенесено {issue.written} из {p.notes.length}. Куда — {tree.path(p.destination, root)}. Уже
            было совпадений — {p.skipped}.
          </Text>
          <Button
            kind="main"
            text={'Сохранить ' + issue.written}
            onPress={() => w.run(() => complete(db.keep()))}
          />
          <Button text="Отменить импорт" onPress={cancel} />
        </Dialog>
      ) : preview && p ? (
        <Dialog
          title="Куда импортировать?"
          close={cancel}
          footer={
            <Button
              kind="main"
              text="Импортировать"
              onPress={start}
              disabled={!p.notes.length && !p.folders.length}
            />
          }
        >
          <Text style={s.name}>{preview.name}</Text>
          <Text style={s.label}>
            {counts(preview.archive.notes.length, preview.archive.folders.length)}
          </Text>
          <SelectFolder
            label="Папка назначения"
            root={root}
            tree={tree}
            selected={p.destination}
            change={choose}
          />
          <Text style={s.name}>Будет добавлено</Text>
          <Text style={s.body}>{counts(p.notes.length, p.folders.length)}</Text>
          <Text style={s.body}>Уже есть — {p.skipped}. Совпавшие записи будут пропущены.</Text>
          {!!p.conflicts && (
            <Text style={s.body}>
              Версий с одинаковым названием — {p.conflicts}. Они сохранятся отдельно.
            </Text>
          )}
          <Button text="Отмена" onPress={cancel} />
        </Dialog>
      ) : result ? (
        <Dialog
          title={result.remaining ? 'Часть заметок сохранена' : result.remainingFolders ? 'Не все папки добавлены' : 'Импорт завершён'}
          close={() => setResult(undefined)}
          footer={<Button text="Готово" kind="main" onPress={() => setResult(undefined)} />}
        >
          <Text style={s.body}>{counts(result.notes.length, result.folders.length)}</Text>
          {!!(result.remaining || result.remainingFolders) && (
            <Text style={s.body}>
              Осталось добавить {remainder(result)}. Импортируй этот файл ещё раз в то же место —{' '}
              {tree.path(result.destination, root)}.
            </Text>
          )}
          <View
            style={{
              height: Math.min(330, Math.max(64, (result.notes.length + result.folders.length) * 68)),
            }}
          >
            <FlatList
              nestedScrollEnabled
              data={[...result.folders, ...result.notes]}
              keyExtractor={(n) => n.id}
              renderItem={({ item }) =>
                'parentId' in item ? (
                  <Text style={[s.label, { paddingVertical: 12 }]}>{tree.path(item.id)}</Text>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setResult(undefined);
                      w.read(item.id);
                    }}
                    style={{ minHeight: 60, paddingVertical: 8 }}
                  >
                    <Text style={s.name}>{item.title}</Text>
                    <Text style={s.label}>{tree.path(item.folderId)}</Text>
                  </Pressable>
                )
              }
            />
          </View>
        </Dialog>
      ) : null}
    </>
  );
}

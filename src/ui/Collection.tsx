import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Keyboard, Pressable, Text, TextInput, View } from 'react-native';
import type { DraftInfo, NoteInfo } from '../store/types';
import type { Hit } from '../store/api';
import type { Row, Tree } from '../tree';
import { Button, color, Empty, Icon, s, when, type IconName } from './kit';

export type MenuState = { query: string; offset: number; open: Set<string>; reveal?: string };
export type Section = 'home' | 'all' | 'transfer' | 'trash';
type MenuProps = {
  covered: boolean;
  state: MenuState;
  tree: Tree;
  drafts: DraftInfo[];
  trashCount: number;
  active?: string;
  section: string;
  close: () => void;
  select: (section: Section) => void;
  create: () => void;
  folder: () => void;
  entry: (item: Row) => void;
  read: (id: string) => void;
  resume: (id: string) => void;
  find: (q: string) => Hit[];
};
function RowButton({
  title,
  icon,
  end,
  selected,
  press,
}: {
  title: string;
  icon: IconName;
  end?: string;
  selected?: boolean;
  press: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={press}
      style={({ pressed }) => [
        s.action,
        { paddingHorizontal: 10, backgroundColor: pressed || selected ? color.chosen : 'transparent' },
      ]}
    >
      <Icon name={icon} />
      <Text numberOfLines={1} style={[s.body, s.flex]}>
        {title}
      </Text>
      {!!end && <Text style={s.label}>{end}</Text>}
    </Pressable>
  );
}
function Caption({ text }: { text: string }) {
  return (
    <Text
      style={{
        paddingHorizontal: 10,
        paddingTop: 16,
        paddingBottom: 6,
        color: color.muted,
        fontWeight: '700',
        letterSpacing: 1.2,
        fontSize: 11,
      }}
    >
      {text}
    </Text>
  );
}
function Match({ hit }: { hit: Hit }) {
  return (
    <>
      {hit.text.slice(0, hit.start)}
      <Text style={{ backgroundColor: '#d1e6c6', color: color.ink }}>
        {hit.text.slice(hit.start, hit.end)}
      </Text>
      {hit.text.slice(hit.end)}
    </>
  );
}
export function Sidebar({
  covered,
  state,
  tree,
  drafts,
  trashCount,
  active,
  section,
  close,
  select,
  create,
  folder,
  entry,
  read,
  resume,
  find,
}: MenuProps) {
  const input = useRef<React.ComponentRef<typeof TextInput>>(null),
    list = useRef<FlatList<Row | Hit>>(null);
  const opened = useRef<string | null>(null);
  const [focus, setFocus] = useState(false),
    [query, setQuery] = useState(state.query);
  const [, render] = useState(0);
  const searching = !!query.trim();
  const items: (Row | Hit)[] = searching ? find(query) : tree.visible(state.open);
  const [treeRevision, resetList] = useState(0);
  const ready = useRef(false),
    header = useRef(0);
  function restore() {
    // A one-row search result can report its final height after the user
    // selects a folder. Only the expanded tree can consume that target.
    if (state.reveal && (searching || !header.current)) return;
    if (ready.current && !state.reveal) return;
    const i = items.findIndex((v) => v.id === state.reveal);
    const target = i < 0 ? state.offset : Math.max(0, header.current + 48 * i - 150);
    if (target) list.current?.scrollToOffset({ animated: false, offset: target });
    ready.current = true;
  }
  function search(text: string) {
    state.reveal = undefined;
    state.query = text;
    state.offset = 0;
    setQuery(text);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }
  function toggle(row: Row) {
    if (state.open.has(row.id)) state.open.delete(row.id);
    else state.open.add(row.id);
    render((v) => v + 1);
  }
  function choose(hit: Hit) {
    Keyboard.dismiss();
    if (hit.by !== 'folder') return read(hit.id);
    for (const r of tree.ancestors(hit.id)) state.open.add(r.id);
    // Drop the input's native scroll anchor before measuring the tree.
    resetList((n) => n + 1);
    state.reveal = hit.id;
    state.query = '';
    state.offset = 0;
    setQuery('');
    ready.current = false;
  }
  const firstFolder = items.findIndex((v) => 'folder' in v && v.folder);
  useEffect(() => {
    if (query !== state.query) setQuery(state.query);
    if (state.reveal && !searching) {
      ready.current = false;
      const target = state.reveal;
      const settle = () => {
        if (state.reveal !== target) return;
        restore();
        state.reveal = undefined;
      };
      // The IME resize and the tree's first content-size event can arrive
      // in either order. Reapply the target after both layout passes.
      const ime = Keyboard.addListener('keyboardDidHide', restore);
      const timer = setTimeout(settle, 400);
      return () => {
        ime.remove();
        clearTimeout(timer);
      };
    }
  }, [query, state.query, state.reveal, tree]);
  const row = (item: Row, index: number) => (
    <>
      {index === firstFolder && <Caption text="ПАПКИ" />}
      <View
        style={[
          s.row,
          {
            marginLeft: Math.min(item.depth * 14, 94),
            borderRadius: 8,
            backgroundColor: item.id === active ? color.chosen : 'transparent',
          },
        ]}
      >
        <Pressable
          onPress={() => (item.folder ? toggle(item) : read(item.id))}
          accessibilityRole="button"
          accessibilityLabel={item.title}
          accessibilityState={
            item.folder ? { expanded: state.open.has(item.id) } : { selected: item.id === active }
          }
          style={({ pressed }) => [
            s.row,
            s.flex,
            {
              minHeight: 48,
              gap: 7,
              borderRadius: 8,
              paddingLeft: item.folder ? 4 : 10,
              backgroundColor: pressed ? color.chosen : 'transparent',
            },
          ]}
        >
          {item.folder && <Icon name={state.open.has(item.id) ? 'down' : 'next'} size={13} />}
          <Icon name={item.folder ? 'folder' : 'file'} size={18} />
          <Text numberOfLines={1} style={[s.body, s.flex]}>
            {item.title}
          </Text>
          {item.folder && <Text style={s.label}>{item.count}</Text>}
        </Pressable>
        <Button
          icon="more"
          label={'Действия · ' + item.title}
          covered={covered && opened.current === item.id}
          onPress={() => {
            opened.current = item.id;
            entry(item);
          }}
        />
      </View>
    </>
  );
  const result = (hit: Hit) => (
    <Pressable
      accessibilityRole="button"
      onPress={() => choose(hit)}
      style={({ pressed }) => [
        s.row,
        s.gap,
        {
          padding: 10,
          borderRadius: 8,
          alignItems: 'flex-start',
          backgroundColor: pressed || active === hit.id ? color.chosen : 'transparent',
        },
      ]}
    >
      <Icon name={hit.by === 'folder' ? 'folder' : 'file'} size={18} />
      <View style={[s.flex, { gap: 4 }]}>
        <Text numberOfLines={1} style={s.name}>
          {hit.by === 'body' ? hit.title : <Match hit={hit} />}
        </Text>
        {hit.by === 'body' && (
          <Text style={s.label}>
            <Match hit={hit} />
          </Text>
        )}
        <Text style={s.label}>
          {tree.path(hit.folderId, hit.by === 'folder' ? 'Верхний уровень' : 'Без папки')}
        </Text>
      </View>
    </Pressable>
  );
  return (
    <View
      style={{ position: 'absolute', inset: 0, backgroundColor: color.canvas }}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
      accessibilityViewIsModal
    >
      <View
        style={[
          s.row,
          {
            paddingHorizontal: 16,
            gap: 10,
            height: 64,
            borderBottomColor: color.line,
            borderBottomWidth: 1,
          },
        ]}
      >
        <View
          style={{
            width: 32,
            height: 32,
            borderRadius: 9,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: color.accent,
          }}
        >
          <Icon name="file" tint="#fff" />
        </View>
        <Text style={[s.heading, s.flex, { fontSize: 18 }]}>Заметки</Text>
        <Button label="Закрыть меню" icon="close" onPress={close} />
      </View>
      <FlatList
        key={treeRevision}
        ref={list}
        data={items}
        extraData={active}
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 22 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={Math.max(16, Math.min(items.length, Math.ceil(state.offset / 48) + 12))}
        onContentSizeChange={restore}
        onLayout={() => {
          if (state.reveal) restore();
        }}
        onScrollBeginDrag={() => {
          state.reveal = undefined;
        }}
        onScroll={(e) => {
          if (ready.current) state.offset = e.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={32}
        ListHeaderComponent={
          <View
            onLayout={(e) => {
              header.current = e.nativeEvent.layout.height;
              if (state.reveal) restore();
            }}
          >
            {!!drafts.length && (
              <>
                <Caption text="ЧЕРНОВИКИ" />
                {drafts.map((d) => (
                  <RowButton
                    key={d.id}
                    title={d.title || 'Без названия'}
                    icon="edit"
                    end={when(d.savedAt)}
                    press={() => resume(d.id)}
                  />
                ))}
                <View style={s.divider} />
              </>
            )}
            <View style={{ gap: 8, marginTop: 12 }}>
              <Button text="Создать заметку" kind="main" icon="plus" onPress={create} />
              <Button text="Создать папку" kind="outline" icon="folderAdd" onPress={folder} />
            </View>
            <View
              style={[
                s.row,
                s.box,
                {
                  height: 48,
                  borderRadius: 8,
                  marginVertical: 12,
                  borderColor: focus ? color.focus : color.line,
                },
              ]}
            >
              <Pressable
                accessible={false}
                onPress={() => input.current?.focus()}
                style={[s.row, s.flex, { height: 48, gap: 8, paddingLeft: 12 }]}
              >
                <Icon name="search" />
                <TextInput
                  ref={input}
                  placeholder="Поиск"
                  accessibilityLabel="Поиск"
                  placeholderTextColor={color.muted}
                  returnKeyType="search"
                  autoCorrect={false}
                  value={query}
                  onChangeText={search}
                  onSubmitEditing={() => {
                    const first = items[0];
                    if (first && 'by' in first) choose(first);
                  }}
                  onFocus={() => setFocus(true)}
                  onBlur={() => setFocus(false)}
                  style={[s.body, s.flex, { height: 48, padding: 0 }]}
                />
              </Pressable>
              {!!query && (
                <Button
                  icon="close"
                  label="Очистить поиск"
                  onPress={() => {
                    search('');
                    input.current?.focus();
                  }}
                />
              )}
            </View>
            {searching ? (
              <Text accessibilityLiveRegion="polite" style={[s.label, { margin: 9 }]}>
                {items.length ? 'Найдено · ' + items.length : 'Ничего не найдено'}
              </Text>
            ) : (
              <>
                <RowButton
                  title="Все заметки"
                  selected={section === 'all'}
                  icon="grid"
                  end={String(tree.data.notes.length)}
                  press={() => select('all')}
                />
                {!!items.length && firstFolder !== 0 && <Caption text="БЕЗ ПАПКИ" />}
              </>
            )}
          </View>
        }
        keyExtractor={(v) => v.id}
        renderItem={({ item, index }) => ('by' in item ? result(item) : row(item, index))}
        ListFooterComponent={
          <>
            <View style={s.divider} />
            <RowButton
              title="Импорт и экспорт"
              icon="transfer"
              selected={section === 'transfer'}
              press={() => select('transfer')}
            />
            <RowButton
              title="Корзина"
              icon="trash"
              selected={section === 'trash'}
              end={trashCount ? String(trashCount) : ''}
              press={() => select('trash')}
            />
          </>
        }
      />
    </View>
  );
}

export type CardPosition = { offset: number; id?: string; index?: number };
export function Cards({
  tree,
  read,
  position,
}: {
  tree: Tree;
  read: (id: string) => void;
  position: CardPosition;
}) {
  const ref = useRef<FlatList<NoteInfo>>(null);
  const ready = useRef(false);
  const notes = [...tree.data.notes].sort((a, b) => b.cardSeq - a.cardSeq);
  if (!notes.length)
    return <Empty icon="file" text="Пока нет заметок. Открой меню и нажми «Создать заметку»." />;
  const shift = position.id
    ? Math.max(0, notes.findIndex((n) => n.id === position.id) - (position.index ?? 0))
    : 0;
  return (
    <FlatList
      ref={ref}
      data={notes}
      keyExtractor={(n) => n.id}
      contentContainerStyle={{ padding: 16, gap: 10 }}
      initialNumToRender={Math.max(12, (position.index ?? 0) + shift + 8)}
      onContentSizeChange={() => {
        if (!ready.current) {
          ref.current?.scrollToOffset({ offset: position.offset + shift * 94, animated: false });
          ready.current = true;
        }
      }}
      onScroll={(e) => {
        if (ready.current) position.offset = e.nativeEvent.contentOffset.y;
      }}
      scrollEventThrottle={16}
      renderItem={({ item, index }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            position.id = item.id;
            position.index = index;
            read(item.id);
          }}
          style={({ pressed }) => [
            s.box,
            {
              minHeight: 84,
              padding: 16,
              justifyContent: 'center',
              gap: 6,
              backgroundColor: pressed ? color.chosen : color.paper,
            },
          ]}
        >
          <Text style={s.name}>{item.title}</Text>
          <Text style={s.label}>{tree.path(item.folderId)}</Text>
        </Pressable>
      )}
    />
  );
}

import { useEffect, useReducer, useState } from 'react';
import { AppState, StatusBar, Text, View, KeyboardAvoidingView } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { registerRootComponent } from 'expo';
import { randomUUID } from 'expo-crypto';
import { openDatabaseSync } from 'expo-sqlite';
import { Store, messageOf } from './src/store';
import { Button, Empty, s, color, useBack } from './src/ui/kit';
import { Sidebar, Cards } from './src/ui/Collection';
import { Actions } from './src/ui/Actions';
import { Transfer } from './src/ui/Transfer';
import { Recycle } from './src/ui/Trash';
import { NoteEditor } from './src/editor/NoteEditor';
import { Workspace } from './src/workspace';

function Header({ w }: { w: Workspace }) {
  const detail = w.trashItem;
  const search =
    w.route.screen === 'view' && w.route.origin.kind === 'menu' && !!w.route.origin.query.trim();
  const status = detail
    ? 'В корзине'
    : w.edit
      ? w.locked
        ? 'Ввод приостановлен'
        : 'Редактирование'
      : w.route.screen === 'view'
        ? 'Просмотр'
        : '';
  return (
    <View style={[s.row, { minHeight: 56, paddingHorizontal: 12, gap: 6 }]}>
      {(detail || search) && (
        <Button
          icon="back"
          label={detail ? (w.trashNote && detail.folder ? 'К папке' : 'К корзине') : 'Назад к поиску'}
          onPress={w.back}
        />
      )}
      <Button icon="menu" label="Открыть папки" onPress={w.toggleMenu} covered={w.menu} />
      <View style={s.flex}>
        <Text style={s.name} accessibilityRole="header" numberOfLines={1}>
          {w.title}
        </Text>
        {!!status && (
          <Text accessibilityLiveRegion="polite" style={[s.label, w.locked && { color: color.danger }]}>
            {status}
          </Text>
        )}
      </View>
      {!!w.active && (
        <Button
          icon="more"
          label="Действия заметки"
          covered={!w.menu && (w.popup?.kind === 'header' || w.popup?.kind === 'move')}
          onPress={() => w.show({ kind: 'header' })}
        />
      )}
    </View>
  );
}
function Screen({ w }: { w: Workspace }) {
  const route = w.route;
  const note = w.trashNote ?? w.current;
  const session = w.edit;
  if (note)
    return (
      <>
        {!!session && (
          <View
            style={[
              s.row,
              { justifyContent: 'flex-end', gap: 4, paddingHorizontal: 16, paddingVertical: 4 },
            ]}
          >
            <Button text="Отмена" onPress={() => w.exit('cancel')} />
            <Button text="Сохранить" kind="main" onPress={() => w.exit('save')} />
          </View>
        )}
        <NoteEditor
          key={note.id + '-' + w.editorKey}
          ref={w.editor}
          note={note}
          mode={session ? 'edit' : w.trashNote ? 'trash' : 'view'}
          locked={w.locked}
          autoFocus={!!session && (session.kind === 'new' || !!session.restored)}
          onChange={(next) => {
            if (session) w.change(session, next);
          }}
          onCommit={w.commit}
          position={w.positions.get(note.id)}
          onPosition={(value) => w.positions.set(note.id, value)}
          onBarHeight={(h) => {
            if (w.bar !== h && w.route === route) {
              w.bar = h;
              w.render();
            }
          }}
          toast={w.toast}
        />
      </>
    );
  switch (route.screen) {
    case 'trash':
      return <Recycle w={w} />;
    case 'transfer':
      return <Transfer w={w} />;
    case 'all':
      return <Cards tree={w.tree} read={w.read} position={w.cards} />;
    default:
      return (
        <Empty
          icon="copy"
          text={
            w.tree.data.notes.length
              ? 'Выбери заметку в боковом меню'
              : 'Открой меню и нажми «Создать заметку»'
          }
        />
      );
  }
}

function Shell({ w }: { w: Workspace }) {
  useBack(w.back);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && !w.locked) w.edit?.checkpoint();
      if (state === 'active' && w.locked) w.edit?.checkpoint();
    });
    return () => {
      sub.remove();
      clearTimeout(w.timer);
      w.edit?.checkpoint();
    };
  }, [w]);
  return (
    <>
      <View style={s.flex} importantForAccessibility={w.menu || w.popup ? 'no-hide-descendants' : 'auto'}>
        <Header w={w} />
        <Screen w={w} />
      </View>
      {w.menu && (
        <Sidebar
          covered={!!w.popup}
          state={w.menuState}
          section={w.route.screen}
          tree={w.tree}
          drafts={w.drafts}
          trashCount={w.bins.length}
          close={w.toggleMenu}
          active={w.active}
          select={w.select}
          create={() => w.show({ kind: 'type', parent: null })}
          folder={() => w.show({ kind: 'folder', parent: null })}
          entry={(row) => w.show({ kind: 'entry', row })}
          read={w.read}
          resume={w.resume}
          find={(query) => w.db.search(query)}
        />
      )}
      {w.popup && <Actions w={w} p={w.popup} key={w.popup.kind} />}
      {!!w.toastMessage && (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: 14,
            right: 14,
            bottom: w.bar && !w.menu ? 8 + w.bar : 12,
            alignItems: 'center',
            elevation: 10,
          }}
        >
          <Text
            accessibilityLiveRegion="polite"
            style={{
              backgroundColor: '#30382f',
              color: '#fff',
              fontSize: 14,
              lineHeight: 20,
              paddingHorizontal: 16,
              paddingVertical: 12,
              borderRadius: 10,
            }}
          >
            {w.toastMessage}
          </Text>
        </View>
      )}
    </>
  );
}
function App() {
  const [, render] = useReducer((v) => v + 1, 0);
  function init() {
    try {
      return new Workspace(new Store(openDatabaseSync('notes.db'), randomUUID), render);
    } catch (error) {
      return messageOf(error);
    }
  }
  const [app, setApp] = useState(init);
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={{ flex: 1, backgroundColor: color.paper }}>
        <KeyboardAvoidingView style={s.flex} behavior="height">
          {typeof app === 'string' ? (
            <View style={s.center}>
              <Text style={s.body}>{app}</Text>
              <Button kind="main" text="Повторить" onPress={() => setApp(init())} />
            </View>
          ) : (
            <Shell w={app} />
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
registerRootComponent(App);

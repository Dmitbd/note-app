import { useEffect, useRef, useState, type ReactNode, type ComponentRef } from 'react';
import {
  AccessibilityInfo,
  BackHandler,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import type { Tree } from '../tree';
import type { FolderId } from '../store/types';

export const color = {
  paper: '#fff',
  canvas: '#f6f7f5',
  ink: '#242925',
  muted: '#606A61',
  line: '#dfe4dd',
  accent: '#4b6a51',
  pressed: '#39553f',
  chosen: '#e9efe6',
  danger: '#a63626',
  focus: '#287451',
};
export const s = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
  gap: { gap: 8 },
  group: { gap: 16 },
  page: { padding: 16, gap: 12 },
  body: { color: color.ink, fontSize: 16, lineHeight: 24 },
  label: { color: color.muted, fontSize: 13, lineHeight: 18 },
  name: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: color.ink },
  heading: { fontSize: 20, lineHeight: 26, fontWeight: '600', color: color.ink },
  divider: { height: 1, backgroundColor: color.line, marginVertical: 8 },
  box: { borderColor: color.line, borderWidth: 1, borderRadius: 10, backgroundColor: color.paper },
  input: {
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 16,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: 8,
    color: color.ink,
  },
  error: { fontSize: 13, lineHeight: 18, color: color.danger },
  action: {
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 8,
    gap: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 14 },
  veil: { ...StyleSheet.absoluteFill, backgroundColor: '#30362e55', justifyContent: 'center' },
  sheet: {
    maxHeight: '96%',
    backgroundColor: color.paper,
    borderRadius: 18,
    margin: 16,
    padding: 18,
    gap: 12,
    elevation: 4,
  },
  panel: { margin: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  top: { margin: 0, borderTopLeftRadius: 0, borderTopRightRadius: 0 },
});
const paths = {
  menu: 'M3 5h18 M3 12h18 M3 19h18',
  close: 'M6 6l12 12M6 18L18 6',
  more: 'M4 12h1m6.5 0h1m6.5 0h1',
  search: 'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5',
  plus: 'M12 4v16M4 12h16',
  folder: 'M3 5q0-1 1-1h5l3 3h8q1 0 1 1v11H3Z',
  folderAdd: 'M3 5q0-1 1-1h5l3 3h8q1 0 1 1v11H3ZM12 10v6m-3-3h6',
  file: 'M5 2h10l5 5v15H5ZM14 2v6h6M8 12h9M8 16h6',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  transfer: 'M7 21V3l-5 5M7 3l5 5M17 3v18l5-5m-5 5-5-5',
  trash: 'M3 6h18M9 6V3h6v3m4 0-1 15H6L5 6m5 4v7m4-7v7',
  copy: 'M9 9h12v13H9zM15 5V2H3v13h2',
  edit: 'M3 21l1-5L17 3q1-1 2 0l2 2q1 1 0 2L8 20ZM15 5l4 4',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  down: 'M5 9l7 7 7-7',
  check: 'M4 12l5 5L20 6',
  minus: 'M5 12h14',
  upload: 'M4 16v5h16v-5M12 16V3L6 9m6-6 6 6',
  download: 'M4 16v5h16v-5M12 3v13l6-6m-6 6-6-6',
  builder: 'M2 3h20v6H2zM2 13h8v8H2zM14 13h8v8h-8z',
};
export type IconName = keyof typeof paths;
export function Icon({
  name,
  size = 20,
  tint = color.accent,
}: {
  name: IconName;
  size?: number;
  tint?: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      <Path
        d={paths[name]}
        stroke={tint}
        strokeWidth={name === 'more' ? 3 : 1.75}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
type Kind = 'main' | 'outline' | 'plain' | 'danger' | 'delete' | 'row';
export function Button({
  text,
  icon,
  onPress,
  kind = 'plain',
  disabled = false,
  style,
  label,
  covered,
}: {
  text?: string;
  icon?: IconName;
  onPress: () => void;
  kind?: Kind;
  disabled?: boolean;
  style?: ViewStyle;
  label?: string;
  covered?: boolean;
}) {
  const solid = kind === 'main' || kind === 'delete';
  const tint = solid ? color.paper : kind === 'danger' ? color.danger : color.ink;
  const [focus, setFocus] = useState(false);
  const control = useRef<ComponentRef<typeof View>>(null);
  const obscured = useRef(false);
  useEffect(() => {
    const previous = obscured.current;
    obscured.current = !!covered;
    if (!previous || covered) return;
    const frame = requestAnimationFrame(() => {
      if (control.current) AccessibilityInfo.sendAccessibilityEvent(control.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [covered]);
  return (
    <Pressable
      ref={control}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      accessibilityRole="button"
      accessibilityLabel={label || text}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.action,
        !text && { width: 48, paddingHorizontal: 0 },
        kind === 'row' && { justifyContent: 'flex-start', paddingHorizontal: 10 },
        kind === 'outline' && { borderWidth: 1, borderColor: color.line },
        {
          opacity: disabled ? 0.48 : 1,
          backgroundColor: solid
            ? kind === 'delete'
              ? color.danger
              : pressed
                ? color.pressed
                : color.accent
            : pressed
              ? color.chosen
              : kind === 'outline'
                ? color.paper
                : 'transparent',
        },
        style,
        focus && { outlineWidth: 2, outlineColor: color.focus },
      ]}
    >
      {icon && (
        <Icon
          name={icon}
          size={icon === 'menu' ? 24 : 20}
          tint={solid || kind === 'danger' || !text ? tint : color.accent}
        />
      )}
      {text && (
        <Text style={{ fontWeight: '600', fontSize: 14, lineHeight: 20, flexShrink: 1, color: tint }}>
          {text}
        </Text>
      )}
    </Pressable>
  );
}
export function useBack(fn: () => boolean) {
  const current = useRef(fn);
  current.current = fn;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => current.current());
    return () => sub.remove();
  }, []);
}
export function Dialog({
  title,
  close,
  children,
  position = 'center',
  footer,
  blocking = false,
  closeLabel = 'Закрыть',
}: {
  title: string;
  closeLabel?: string;
  close: () => void;
  children?: ReactNode;
  position?: 'top' | 'bottom' | 'center';
  footer?: ReactNode;
  blocking?: boolean;
}) {
  useBack(() => {
    if (!blocking) close();
    return true;
  });
  return (
    <View
      style={[
        s.veil,
        {
          justifyContent: position === 'top' ? 'flex-start' : position === 'bottom' ? 'flex-end' : 'center',
        },
      ]}
      accessibilityViewIsModal
    >
      <Pressable
        accessible={false}
        style={StyleSheet.absoluteFill}
        onPress={blocking ? undefined : close}
      />
      <View style={[s.sheet, position === 'top' && s.top, position === 'bottom' && s.panel]}>
        <View style={[s.row, { gap: 8 }]}>
          <ScrollView style={{ flex: 1, maxHeight: 112 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="header" style={s.heading}>
              {title}
            </Text>
          </ScrollView>
          {!blocking && <Button icon="close" label={closeLabel} onPress={close} />}
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
          style={{ flexShrink: 1, flexGrow: 0 }}
          contentContainerStyle={{ gap: 10, padding: 2 }}
        >
          {children}
        </ScrollView>
        {footer}
      </View>
    </View>
  );
}
export function Field({
  value,
  onChange,
  error,
  folder,
  submit,
}: {
  value: string;
  onChange: (v: string) => void;
  error?: string;
  folder?: boolean;
  submit: () => void;
}) {
  const [focus, setFocus] = useState(false);
  return (
    <View style={s.gap}>
      <Text style={s.label}>Название</Text>
      <TextInput
        autoFocus
        selectTextOnFocus
        accessibilityLabel="Название"
        style={[s.input, focus && { borderColor: color.focus }, !!error && { borderColor: color.danger }]}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        value={value}
        maxLength={folder ? 60 : undefined}
        onChangeText={onChange}
        returnKeyType="done"
        onSubmitEditing={submit}
      />
      {!!error && (
        <Text accessibilityLiveRegion="polite" style={s.error}>
          {error}
        </Text>
      )}
    </View>
  );
}
export function SelectFolder({
  tree,
  selected,
  change,
  exclude,
  label = 'Папка',
  root = 'Без папки',
}: {
  tree: Tree;
  selected: FolderId;
  change: (v: FolderId) => void;
  exclude?: string;
  label?: string;
  root?: string;
}) {
  const [open, setOpen] = useState(false);
  const blocked = new Set(exclude ? tree.branch(exclude).map((r) => r.id) : []);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(false);
      return true;
    });
    return () => sub.remove();
  }, [open]);
  return (
    <View style={s.gap}>
      <Text style={s.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(!open);
        }}
        style={[s.input, s.row, open && { borderColor: color.focus }]}
      >
        <Text style={[s.body, s.flex]}>{tree.path(selected, root)}</Text>
        <Icon name="down" />
      </Pressable>
      {open && (
        <ScrollView
          nestedScrollEnabled
          style={[s.box, { maxHeight: 210 }]}
          keyboardShouldPersistTaps="handled"
        >
          {[null, ...tree.rows.filter((r) => r.folder && !blocked.has(r.id)).map((r) => r.id)].map((id) => (
            <Pressable
              key={id ?? 'root-folder'}
              accessibilityRole="button"
              accessibilityState={{ selected: id === selected }}
              onPress={() => {
                change(id);
                setOpen(false);
              }}
              style={({ pressed }) => [
                s.row,
                {
                  minHeight: 48,
                  padding: 10,
                  backgroundColor: pressed || id === selected ? color.chosen : color.paper,
                },
              ]}
            >
              <Text style={[s.flex, s.body]}>{tree.path(id, root)}</Text>
              {id === selected && <Icon name="check" />}
            </Pressable>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
export function Empty({ icon, text }: { icon: IconName; text: string }) {
  return (
    <View style={s.center}>
      <Icon name={icon} size={42} tint="#8ca38b" />
      <Text style={[s.body, { color: color.muted, textAlign: 'center' }]}>{text}</Text>
    </View>
  );
}
export const when = (value: number) =>
  new Date(value).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
export const counts = (notes: number, folders: number) => 'Заметок: ' + notes + '   ·   Папок: ' + folders;

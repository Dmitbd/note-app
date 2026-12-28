// Run with node --experimental-transform-types tests/review/locked-exit.mjs
// No bundle, device or database files. Simulate WebView packets and AppState
// events with the real Bridge, Workspace, Session, Store and SQLite.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

registerHooks({
  resolve(name, context, next) {
    if (name === 'react' || name === 'react-native') {
      const stub = 'export const Keyboard={dismiss(){}}; export const createRef=()=>({current:null})';
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    if (name.startsWith('.') && !name.endsWith('.ts')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(name + suffix, context.parentURL);
        if (existsSync(url)) return { url: url.href, shortCircuit: true };
      }
    }
    return next(name, context);
  },
});
const { Store } = await import('../../src/store/index.ts');
const { Workspace } = await import('../../src/workspace.ts');
const { Bridge } = await import('../../src/editor/bridge.ts');

function attachEditor(t, w) {
  const session = w.edit;
  let seq = 0;
  const packet = data => bridge.accept('se' + JSON.stringify({ seq: ++seq, session:'locked-exit', data }));
  const bridge = new Bridge({
    init: () => ({ type: 'init', mode: 'edit', note: session.latest, locked: w.locked }),
    onChange: note => w.change(session, note),
    onPosition() {}, onEvent() {},
    onError: () => assert.fail('Unexpected editor protocol error'),
    send(script) {
      const {seq: request, data} = JSON.parse(JSON.parse(
        script.slice('window.deliver('.length, script.lastIndexOf(','))));
      // page.ts accepts flush even while locked. The native host waits for
      // a numbered JSON snapshot after blur and IME composition.
      if (data.type === 'flush') {
        setTimeout(() => packet({ type: 'snapshot', request, note: session.latest }), 45);
      }
    },
  }, session.latest);
  t.after(() => bridge.dispose());
  w.editor.current = { flush: async () => await bridge.flush(), resume: () => bridge.send({type:'resume'}) };
  packet({ type: 'ready' });
  return note => packet({type:'snapshot', note});
}

function foreground(w) {
  // Shell's AppState transitions in index.tsx.
  if (!w.locked) w.edit?.checkpoint();
  if (w.locked) w.edit?.checkpoint();
}

for (const mode of ['sheet', 'builder']) for (const first of ['foreground', 'exit']) {
  test(mode + ' unlocks when first successful retry is on ' + first, async t => {
    const db = new DatabaseSync(':memory:');
    const store = new Store({
      execSync: sql => db.exec(sql),
      runSync: (sql, ...args) => db.prepare(sql).run(...args),
      getAllSync: (sql, ...args) => db.prepare(sql).all(...args),
      getFirstSync: (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    }, randomUUID);
    const at = (note, time) => mode === 'sheet'
      ? { ...note, html: '<p>' + time + '</p>' }
      : { ...note, title: time };
    const original = store.save(at(store.create(mode), '09:00'), null);
    const w = new Workspace(store, () => {});
    t.after(() => {
      clearTimeout(w.timer);
      w.edit?.retire();
      db.close();
    });
    w.read(original.id);
    w.begin(original, 'edit');
    const change = attachEditor(t, w);
    change(at(original, '10:00'));
    assert.equal(w.edit.checkpoint(), true);
    db.exec("CREATE TEMP TRIGGER fail_write BEFORE INSERT ON drafts BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END");
    change(at(original, '11:00'));
    assert.equal(w.edit.checkpoint(), false);
    assert.equal(w.locked, true);
    assert.equal(store.draft(original.id).note.title, '10:00');
    db.exec('DROP TRIGGER temp.fail_write');

    // Control case uses a normal background/foreground pair after freeing
    // space. The second case frees space while the app is still active.
    if (first === 'foreground') {
      foreground(w);
      assert.equal(w.locked, false);
    }
    await w.exit('menu');
    assert.equal(w.popup.kind, 'exit');
    assert.equal(store.draft(original.id).note.title, '11:00');
    w.close();
    assert.equal(w.edit.phase, 'editing');
    assert.equal(w.locked, false);
    foreground(w);
    assert.equal(store.note(original.id).title, '09:00');
    assert.equal(store.draft(original.id).note.title, '11:00');
    assert.equal(w.locked, false, 'The latest snapshot is durable but editing is still locked');
  });
}

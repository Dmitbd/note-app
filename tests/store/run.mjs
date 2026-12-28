import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test, after } from 'node:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { fixtures } from './fixtures.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'quiet-notes-test-'));
const out = join(tmp, 'store.mjs');
after(() => rmSync(tmp, { recursive: true, force: true }));
await build({ entryPoints: [fileURLToPath(new URL('../../src/store/index.ts', import.meta.url))],
  bundle: true, format: 'esm', platform: 'node', outfile: out, sourcemap: 'inline' });
const { Store, fullTitle, titleOf, isFull, messageOf, validDate, validUrl, parseNumber } =
  await import(pathToFileURL(out).href);
const sqlite = join(tmp, 'sqlite.mjs');
await build({ entryPoints: [fileURLToPath(new URL('./sqlite.ts', import.meta.url))],
  bundle: true, format: 'esm', platform: 'node', outfile: sqlite, sourcemap: 'inline' });
const { sqliteSuite, applyControl } = await import(pathToFileURL(sqlite).href);
const fixture = JSON.parse(readFileSync(new URL('./v1-export.json', import.meta.url)));

function setup({ file = join(tmp, randomUUID() + '.db'), beforeOpen, beforeExec } = {}) {
  const db = new DatabaseSync(file);
  const api = {
    execSync(sql) { beforeExec?.(sql); db.exec(sql); },
    runSync: (sql, ...args) => db.prepare(sql).run(...args),
    getFirstSync: (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    getAllSync: (sql, ...args) => db.prepare(sql).all(...args),
  };
  let s;
  try {
    beforeOpen?.(db);
    s = new Store(api, randomUUID);
  } catch (e) {
    db.close();
    throw e;
  }
  return { s, db, file, ...api, close() { db.close(); },
    restart() { db.close(); return setup({file}); },
    verify() {
      assert.deepEqual(api.getAllSync('PRAGMA foreign_key_check'), []);
      assert.equal(api.getFirstSync('PRAGMA integrity_check').integrity_check, 'ok');
    } };
}
const asFile = (notes, folders = [], extra = {}) => JSON.stringify({
  format: 'quiet-notes', version: 1, notes, folders, ...extra,
});
const sheet = (id, html, folderId = null) => ({ id, html, folderId, mode: 'sheet', autoTitle: true, title: 'Пример' });
const create = (s, html, folderId = null) => s.save({ ...s.create('sheet', folderId), html }, null);
const rev = (s, n) => s.tree().notes.find(x => x.id === n.id).revision;
const titles = s => s.tree().notes.map(n => n.title);
const cards = s => s.tree().notes.sort((a,b) => b.cardSeq-a.cardSeq).map(n => n.title);
const count = db => db.prepare('SELECT count(*) n FROM import_pending').get().n;

test('migration rollback, unrecognized databases are preserved', () => {
  const file = join(tmp, 'migration.db');
  assert.throws(() => setup({file, beforeExec(sql) { if (sql === 'COMMIT') throw Error('abort migration'); }}),
    /abort migration/);
  const d = new DatabaseSync(file);
  assert.equal(d.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(d.prepare('SELECT count(*) n FROM sqlite_master').get().n, 0);
  d.close();
  const c = setup({file});
  assert.equal(c.getFirstSync('PRAGMA user_version').user_version, 1);
  c.verify();
  c.close();
  assert.throws(() => setup({file, beforeOpen(db) { db.exec('PRAGMA user_version=2'); }}), /более новая/);
  assert.throws(() => setup({beforeOpen(db) { db.exec('CREATE TABLE other(a)'); }}), /оставлена/);
});

test('first logical line, long rename, preservation and copy suffix', () => {
  const c = setup(), {s} = c;
  const long = 'Ж'.repeat(85) + '⚑';
  const n = create(s, '<p><br></p><h2><strong>' + long + '</strong><br><em>Вторая</em></h2><p>Третья</p>');
  assert.equal(fullTitle(n), long);
  assert.equal(n.title, long.slice(0, 80));
  assert.equal(s.search('⚑')[0].by, 'body');
  s.rename(n.id, long);
  assert.equal(s.note(n.id).html, n.html);
  const copy = s.save(s.copy(n.id), null);
  const copy2 = s.copy(n.id);
  assert.equal(fullTitle(copy), long + ' — копия');
  assert.equal(titleOf(copy).length, 80);
  assert.match(copy.title, / — копия$/);
  assert.match(copy2.title, / — копия 2$/);
  s.rename(n.id, 'Вопрос <A> & "Б"');
  assert.equal(fullTitle(s.note(n.id)), 'Вопрос <A> & "Б"');
  assert.match(s.note(n.id).html, /<br><em>Вторая<\/em><\/h2><p>Третья<\/p>/);
  assert.deepEqual(titles(s), ['Вопрос <A> & "Б"',copy.title]);
  assert.deepEqual(cards(s), titles(s).reverse());
  c.verify(); c.close();
});

test('hierarchy, search priority and non-destructive conflicts', () => {
  const c = setup(), {s} = c;
  const f = s.createFolder('  Ёж   и щука '), child = s.createFolder('Путь', f.id);
  const n = create(s, '<h1>План</h1><p>Очень Ёж   и щука 100%_</p>', child.id);
  const second = create(s, '<p>ЁЖ и Щука</p><p>Ёж и щука</p>');
  assert.throws(() => s.move(f.id, child.id), /подпапку/);
  assert.throws(() => s.createFolder(' ЁЖ   И ЩУКА '), /уже есть/);
  s.createFolder('еж   и щука');
  const hits = s.search('   еж И     щука ');
  assert.deepEqual(hits.map(h => h.by), ['folder','folder','title','body']);
  const hit = hits.at(-1);
  assert.equal(hit.text.slice(hit.start, hit.end), 'Ёж   и щука');
  assert.equal(s.search('%_')[0].id, n.id);
  assert.equal(s.search(' \n ').length, 0);
  s.move(second.id, child.id);
  s.rename(f.id, 'Новый путь');
  assert.deepEqual(cards(s), [second.title, n.title]);
  const v = rev(s, n);
  s.checkpoint({...n, folderId:null}, 'edit', v, 3);
  assert.deepEqual(s.related(f.id).map(d => d.id), [n.id]);
  assert.throws(() => s.remove(f.id), /правки/);
  assert.throws(() => s.rename(n.id, 'Эскиз'), /правки/);
  assert.throws(() => s.move(n.id, null), /правки/);
  s.discard(n.id);
  const draft = s.create('sheet', child.id);
  s.checkpoint(draft, 'new', null, 1);
  assert.throws(() => s.remove(child.id), /правки/);
  s.discard(draft.id);
  assert.equal(s.trash().length, 0);
  c.verify(); c.close();
});

test('saved boundaries, stale checkpoints, SQLITE_FULL and restart', () => {
  let c = setup();
  const target = c.s.create('sheet', c.s.createFolder('Дела').id);
  const first = { ...target, html: '<h1>Встреча в 9</h1>' };
  const draft = { ...target, html: '<h1>Встреча в 10</h1>' };
  c.s.checkpoint(first, 'new', null, 2);
  c.s.checkpoint(draft, 'new', null, 3);
  c.s.checkpoint(first, 'new', null, 1);
  assert.equal(c.s.tree().notes.length, 0);
  c = c.restart();
  assert.equal(c.s.drafts().length, 1);
  assert.equal(c.s.draft(target.id).note.html, draft.html);
  assert.throws(() => c.s.discard(target.id, 2), /изменились/);
  const saved = c.s.save(c.s.draft(target.id).note, null);
  assert.equal(c.s.drafts().length, 0);
  assert.throws(() => c.s.save(saved, null));
  assert.throws(() => c.s.checkpoint(draft, 'new', null, 5));
  c.s.checkpoint(first, 'edit', 1, 4);
  assert.equal(c.s.search('в 9').length, 0);
  assert.equal(c.s.search('в 10').length, 1);
  const huge = { ...first, html: '<h1>Не записано</h1><p>' + 'Б'.repeat(50000) + '</p>' };
  const pages = c.getFirstSync('PRAGMA page_count').page_count;
  c.db.exec('PRAGMA max_page_count=' + pages);
  assert.throws(() => c.s.checkpoint(huge, 'edit', 1, 5), isFull);
  assert.throws(() => c.s.save(huge, 1), isFull);
  assert.equal(c.s.note(target.id).html, draft.html);
  assert.equal(c.s.draft(target.id).note.html, first.html);
  c.db.exec('PRAGMA max_page_count=50000');
  c.s.checkpoint(huge, 'edit', 1, 6);
  assert.equal(c.s.draft(target.id).note.html, huge.html);
  c.s.save(huge, 1);
  assert.throws(() => c.s.save(first, 1), /изменились/);
  c = c.restart();
  assert.equal(c.s.drafts().length, 0);
  assert.equal(c.s.note(target.id).html, huge.html);
  assert.equal(c.s.tree().notes.length, 1);
  c.verify(); c.close();
});

test('all column types, hidden data, marks, draft numbers, copy identity', async () => {
  let c = setup();
  const plan = c.s.plan(c.s.parse(JSON.stringify(fixture)));
  const result = await c.s.import(plan);
  assert.equal(result.notes.length, 3);
  let b = c.s.note(result.notes[1].id);
  const list = b.blocks[2], grid = b.blocks[3], number = grid.columns[1].id;
  assert.equal(b.blocks[0].html, '<p>План &lt;Б&gt;</p>');
  assert.equal(b.blocks[1].html, '<h2>А</h2><h2>Б</h2>');
  assert.equal(c.s.search('Контроль')[0].id, b.id);
  assert.equal(c.s.search('Эталон').length, 0);
  assert.equal(c.s.search('Оценка')[0].id, b.id);
  assert.equal(list.items[0].checked, true);
  assert.equal(list.items[0].rating, 4);
  assert.equal(grid.rows[0].values[number], -.5);
  grid.rows[0].values[number] = '-';
  list.items.push({...list.items[0], id:'keep', text:' ', checked:false, rating:0});
  list.items.push({...list.items[0], id:'remove', text:' ', detail:' ', checked:false, rating:0});
  c.s.checkpoint(b, 'edit', 1, 8);
  assert.throws(() => c.s.save(b, 1), /числа/);
  assert.throws(() => c.s.mark(b, 1));
  assert.equal(c.s.note(b.id).blocks[3].rows[0].values[number], -.5);
  c = c.restart();
  b = c.s.draft(b.id).note;
  assert.equal(b.blocks[3].rows[0].values[number], '-');
  b.blocks[3].rows[0].values[number] = '−2,5';
  b = c.s.save(b, 1);
  assert.equal(b.blocks[3].rows[0].values[number], -2.5);
  assert.equal(b.blocks[2].items.length, 2);
  assert.equal(b.blocks[2].items[1].detail, 'Эталон');
  b.blocks[2].items[0].checked = false;
  c.db.exec("CREATE TRIGGER refused BEFORE UPDATE ON notes BEGIN SELECT RAISE(ABORT,'failed'); END;");
  assert.throws(() => c.s.mark(b, 2));
  assert.equal(c.s.note(b.id).blocks[2].items[0].checked, true);
  c.db.exec('DROP TRIGGER refused');
  c.s.mark(b, 2);
  assert.throws(() => c.s.mark(b, 2), /изменились/);
  const copy = c.s.copy(b.id);
  const copied = copy.blocks[3];
  assert.notEqual(copy.id, b.id);
  assert.notEqual(copied.id, grid.id);
  assert.notEqual(copied.columns[1].id, number);
  assert.equal(copied.rows[0].values[copied.columns[1].id], -2.5);
  assert.equal(copy.blocks[2].items[0].checked, false);
  assert.equal(copy.blocks[2].items[0].rating, 4);
  const payload = c.s.exportJson(new Set([b.id]));
  const archive = c.s.parse(payload);
  assert.equal(archive.folders.length, 2);
  assert.equal(archive.notes.length, 1);
  assert.equal(c.s.plan(archive).notes.length, 0);
  assert.equal(c.s.plan(c.s.parse(JSON.stringify(fixture))).notes.length, 1);
  c.verify(); c.close();
});

test('branch lifecycle, orphaned parent ID, read-only trash, folder numbering', async () => {
  let c = setup();
  const root = c.s.createFolder('Пример');
  const child = c.s.createFolder('Подборка', root.id);
  const leaf = c.s.createFolder('Фото', child.id);
  const n = create(c.s, '<p>Река</p>', leaf.id);
  const single = create(c.s, '<p>Имя</p>', root.id);
  c.s.remove(single.id);
  c.s.remove(child.id);
  const [branch, isolated] = c.s.trash();
  assert.equal(branch.folders.length, 2);
  assert.deepEqual(branch.oldPath, ['Пример']);
  assert.throws(() => c.s.note(n.id));
  assert.deepEqual(c.s.note(n.id, branch.id), n);
  assert.equal(c.s.search('Река').length, 0);
  assert.equal(c.s.tree().notes.length, 0);
  c.s.rename(root.id, 'Переименована');
  c.s.createFolder('Подборка', root.id);
  c.s.createFolder('Подборка (2)', root.id);
  const preview = c.s.previewRestore(branch.id);
  assert.equal(preview.title, 'Подборка (3)');
  assert.equal(preview.parentId, root.id);
  c.s.restore(branch.id, preview);
  assert.deepEqual(c.s.note(n.id), n);
  c.s.remove(root.id);
  c.s.purge(c.s.trash()[0].id);
  c = c.restart();
  const imported = await c.s.import(c.s.plan(c.s.parse(asFile([], [root]))));
  assert.notEqual(imported.folders[0].id, root.id);
  assert.equal(c.s.previewRestore(isolated.id).missing, true);
  c.s.restore(isolated.id);
  assert.equal(c.s.note(single.id).folderId, null);
  assert.equal(c.s.trash().length, 0);
  c.verify(); c.close();
});

test('old v1, selection, duplicate counts, card order, same names', async () => {
  const c = setup(), {s} = c;
  const old = [{...sheet('a', '<p>Зал</p>'), title:'<Бриф>', subtitle:'<Шапка>', autoTitle:false}];
  const oldNote = s.parse(asFile(old)).notes[0];
  assert.equal(oldNote.html, '<h1>&lt;Бриф&gt;</h1><p>&lt;Шапка&gt;</p><p>Зал</p>');
  const one = create(s, '<p>Пример</p>');
  const f = s.createFolder('Отдых');
  const same = [sheet('1', '<p>Пример</p>'),sheet('2','<p>Пример</p>'),sheet('3','<p>Пример</p>')];
  const distinct = [sheet('4','<p>Пример</p><p>Отличается</p>'),sheet('5','<p>Планы</p>')];
  const archive = s.parse(asFile([...same,...distinct],[],{cardOrder:[4,0,1,2,3]}));
  const plan = s.plan(archive);
  assert.equal(plan.skipped, 1);
  assert.equal(plan.notes.length, 4);
  assert.equal(plan.conflicts, 1);
  const changed = s.plan(archive, f.id);
  assert.equal(changed.skipped, 0);
  assert.equal(changed.notes.length, 5);
  await s.import(plan);
  assert.deepEqual(titles(s), ['Пример','Пример','Пример','Пример','Планы']);
  assert.deepEqual(cards(s), ['Планы','Пример','Пример','Пример','Пример']);
  await assert.rejects(() => s.import(changed), /изменились/);
  assert.equal(s.plan(archive).notes.length, 0);
  s.remove(one.id);
  assert.equal(s.plan(archive).notes.length, 1);
  assert.equal(s.plan(archive, f.id).notes.length, 5);
  assert.equal(s.plan(s.parse(s.exportJson())).notes.length, 0);
  const emptyFolder = s.parse(s.exportJson(new Set([f.id])));
  assert.equal(emptyFolder.notes.length, 0);
  assert.equal(emptyFolder.folders.length, 1);
  assert.throws(() => s.exportJson(new Set()), /выбрано/);
  c.verify(); c.close();
});

test('rich v1, text safety, legacy styles and structural comparison', async () => {
  const c = setup(), {s} = c;
  const html = '<h1><span style="font-weight: normal;">Встреча</span></h1>' +
    '<p><br></p><ol><li><p><font color="#ff0000">А</font></p><ul><li>Б</li></ul></li></ol>' +
    '<p><a href="javascript:alert(1)">Текст</a><script>Удалить</script><img src="https://example.org/a"></p>' +
    '<p><b><i>Я</i></b><mark>Цвет</mark><a href="https://example.org/">Адрес</a></p>';
  const input = s.parse(asFile([sheet('a',html)]));
  const clean = input.notes[0].html;
  assert.match(clean,/font-weight: normal/);
  assert.match(clean,/<p><\/p><ol>/);
  assert.match(clean,/<ul><li><p>Б<\/p><\/li><\/ul>/);
  assert.match(clean, /<a href="https:\/\/example.org\/">Адрес<\/a>/);
  assert.doesNotMatch(clean,/javascript|script|Удалить|img|src/);
  await s.import(s.plan(input));
  const second = s.parse(asFile([sheet('b',html.replace('<b><i>Я</i></b>', '<em><strong>Я</strong></em>'))]));
  assert.equal(s.plan(second).notes.length, 0);
  assert.equal(s.plan(s.parse(s.exportJson())).notes.length, 0);
  const b = { id:'b', mode:'builder', folderId:null, title:'Дело', subtitle:'<Текст>',
    blocks:[{type:'text',id:'t',color:'none',text:'А\nБ\nВ',style:'h2'}] };
  await s.import(s.plan(s.parse(asFile([b]))));
  const loaded = s.note(s.tree().notes[1].id);
  assert.equal(loaded.blocks[0].html, '<p>&lt;Текст&gt;</p>');
  assert.equal(loaded.blocks[1].html, '<h2>А</h2><h2>Б</h2><h2>В</h2>');
  b.blocks[0].html = '<h2>А</h2><h2>Б</h2><h2>В</h2>';
  delete b.blocks[0].style;
  assert.equal(s.plan(s.parse(asFile([b]))).notes.length, 0);
  b.blocks[0].html = '<h2>А</h2><p>Б</p><h2>В</h2>';
  assert.equal(s.plan(s.parse(asFile([b]))).notes.length, 1);
  c.verify(); c.close();
});

test('reject malformed, partial and duplicate values before planning', () => {
  const c = setup(), {s} = c;
  const valid = asFile([sheet('OK','<p>Пример</p>')]);
  assert.equal(s.parse('\ufeff'+valid).notes.length, 1);
  const invalid = ['', '[]', '{}', '123', '{', valid+'{}', asFile([]),
    valid.replace('"version":1', '"version":0,"vers\\u0069on":1'),
    valid.replace('"version":1', '"version":"1"'), valid.replace('"version":1', '"version":2'),
    valid.replace('"OK"','"constructor"'), valid.replace('"OK"','"a/b"'),
    asFile([sheet('a','OK'),sheet('a','Bad')]), asFile([sheet('a','OK','absent')]),
    asFile([], [{id:'a',title:'А',parentId:'b'},{id:'b',title:'Б',parentId:'a'}]),
    asFile([sheet('a','OK')],[],{cardOrder:[]}),
    asFile([sheet('a','OK')],[],{cardOrder:[1]}),
    asFile([sheet('a','OK'),sheet('b','OK')],[],{cardOrder:[0,0]}),
    asFile([{...sheet('a','OK'),unknown:true}]), asFile([{...sheet('a','OK'),subtitle:7}]),
  ];
  for (const attrs of [{x:'extra'},{t:true},{n:'10'},{d:'2023-02-29'},{s:0},{s:9},{l:12},{c:0}]) {
    const file = structuredClone(fixture);
    Object.assign(file.notes[1].blocks[3].rows[0].values, attrs);
    invalid.push(JSON.stringify(file));
  }
  for (const source of invalid) assert.throws(() => s.parse(source));
  assert.equal(s.tree().folders.length + s.tree().notes.length, 0);
  c.verify(); c.close();
});

function many(total, delta = '') {
  return asFile(Array.from({length:total}, (_, i) =>
    sheet('n'+i, '<h2>Тест ' + (i === 64 ? 63 : i) + '</h2><p>' + delta + '</p>', 'child')), [
    {id:'child', title:'Ветка', parentId:'root'},
    {id:'empty', title:'Пустая', parentId:'root'},
    {id:'root', title:'Корень', parentId:null},
  ]);
}

test('durable 0, 1, 80/100, cancellation, process death, failed publication, retry remaining', async () => {
  let c = setup();
  const original = create(c.s, '<h1>Прежняя</h1>');
  const file = many(100);
  const plan = () => c.s.plan(c.s.parse(file));
  const abortAt = async n => {
    c.db.exec('CREATE TRIGGER stop_stage BEFORE INSERT ON notes WHEN (SELECT count(note_id) FROM import_pending)=' +
      n+" BEGIN SELECT RAISE(ABORT,'partial'); END;");
    try { return await c.s.import(plan()); }
    finally { c.db.exec('DROP TRIGGER stop_stage'); }
  };
  await assert.rejects(() => abortAt(0));
  assert.equal(count(c.db), 0);
  assert.equal((await abortAt(1)).written, 1);
  c.s.cancel();
  assert.equal(count(c.db), 0);
  assert.equal((await abortAt(80)).written, 80);
  assert.equal(count(c.db), 82);
  assert.deepEqual(titles(c.s), ['Прежняя']);
  assert.equal(c.s.tree().folders.length, 0);
  assert.equal(c.s.search('Тест').length, 0);
  assert.throws(() => c.s.remove(original.id), /импорт/);
  c.s.cancel();
  assert.equal(count(c.db), 0);
  assert.equal((await abortAt(80)).written, 80);
  c = c.restart();
  assert.equal(count(c.db), 0);
  assert.equal(plan().notes.length, 100);
  assert.equal((await abortAt(80)).written, 80);
  c.db.exec("CREATE TRIGGER stop_publish BEFORE DELETE ON import_pending BEGIN SELECT RAISE(ABORT,'fail'); END;");
  assert.throws(() => c.s.keep());
  assert.equal(count(c.db), 82);
  assert.equal(c.s.tree().folders.length, 0);
  c.db.exec('DROP TRIGGER stop_publish');
  const saved = c.s.keep();
  assert.equal(saved.notes.length, 80);
  assert.equal(saved.folders.length, 2);
  assert.deepEqual([saved.remaining, saved.remainingFolders], [20, 1]);
  assert.equal(count(c.db), 0);
  c = c.restart();
  const retry = plan();
  assert.equal(retry.notes.length, 20);
  assert.equal(retry.folders.length, 1);
  assert.equal(retry.skipped, 80);
  await c.s.import(retry);
  assert.equal(plan().notes.length, 0);
  assert.equal(cards(c.s)[0], 'Тест 80');
  assert.equal(cards(c.s).at(-1), original.title);
  assert.equal(titles(c.s).length, 101);
  c.verify(); c.close();
});

test('addresses, dates and numbers', () => {
  for (const accepted of ['example.org', 'https://пример.рф/путь', 'http://example.org:8080/a?b=1#c']) assert.ok(validUrl(accepted));
  for (const rejected of ['', 'bad', 'https://user:pass@example.org', 'bad url', 'javascript:alert(1)',
    'data:text/html,test', 'https://example.org\\bad', 'ftp://example.org']) assert.ok(!validUrl(rejected));
  assert.ok(validDate('2024-02-29'));
  assert.ok(!validDate('2023-02-29'));
  assert.equal(parseNumber('-'), null);
  assert.equal(parseNumber('12.'), null);
  assert.equal(parseNumber('−2,5'), -2.5);
  assert.equal(parseNumber('0'), 0);
  assert.equal(parseNumber(''), '');
  assert.equal(parseNumber('12а'), null);
  assert.match(messageOf(new Error('SQLITE_FULL')), /места/);
  assert.ok(!isFull(Error('network error')));
});

test('>2 MiB, 1010 notes, exact reimport and selective export', async t => {
  const c = setup(), {s} = c;
  const file = many(1010, 'Ж'.repeat(1150));
  assert.ok(Buffer.byteLength(file) > 2*1024*1024);
  const result = await s.import(s.plan(s.parse(file)));
  assert.equal(result.notes.length, 1010);
  const all = s.exportJson();
  t.diagnostic('UTF-8 input ' + Buffer.byteLength(file) + ' bytes, export ' + Buffer.byteLength(all) + ' bytes');
  assert.equal(s.plan(s.parse(all)).notes.length, 0);
  assert.equal(s.plan(s.parse(file)).notes.length, 0);
  assert.equal(s.search('Тест 63').filter(h => h.title === 'Тест 63').length, 2);
  assert.equal(s.parse(s.exportJson(new Set([result.notes[1009].id]))).notes.length, 1);
  c.verify(); c.close();
});

test('100 and 1000 × 12, last cell persists across restart and file transfer', async t => {
  let c = setup();
  const b = c.s.create('builder');
  const columns = Array.from({length:12},(_,i) => ({ id:'c'+i, name:'Столбец '+i, type:'number', width:'auto' }));
  for (const size of [100,1000]) {
    const rows = Array.from({length:size}, (_,i) => ({ id:'r'+i,
      values:Object.fromEntries(columns.map((col,j) => [col.id, i+j])) }));
    b.blocks = [{ id:'table',type:'table',color:'none',columns,rows,pinFirst:true }];
    const start = performance.now();
    const saved = c.s.save(b, size === 100 ? null : 1);
    t.diagnostic(size + ' rows, save ms ' + Math.round(performance.now()-start));
    assert.deepEqual(c.s.note(b.id), saved);
  }
  c = c.restart();
  const loaded = c.s.note(b.id);
  assert.equal(loaded.blocks[0].rows.at(-1).values.c11, 1010);
  const other = setup();
  const result = await other.s.import(other.s.plan(other.s.parse(c.s.exportJson())));
  const copy = other.s.note(result.notes[0].id);
  const table = copy.blocks[0];
  assert.equal(table.rows.at(-1).values[table.columns[11].id],1010);
  assert.equal(other.s.plan(other.s.parse(c.s.exportJson())).notes.length,0);
  c.verify(); other.verify(); c.close(); other.close();
});

test('JSON fixture relationships and size, last invalid record, 1017-note export', async () => {
  const cases = fixtures();
  const c = setup(), { s } = c;
  const plan = file => s.plan(s.parse(cases.get(file)));
  const routes = plan('01-routes.json');
  assert.equal(routes.notes.length, 7);
  assert.equal(routes.folders.length, 6);
  await s.import(routes);
  assert.equal(s.search('Сливки')[0].title, 'Паста с грибами');
  assert.equal(s.search('Минеральная').length, 0);
  assert.equal(plan('02-trash.json').notes.length, 7);
  assert.equal(plan('03-seed.json').skipped, 5);
  assert.equal(plan('04-import.json').notes.length, 100);
  assert.equal(plan('04-import.json').skipped, 5);
  assert.throws(() => plan('05-invalid.json'), /№105/);
  const [short, long] = plan('06-tables.json').notes;
  assert.equal(short.blocks[0].rows.length, 100);
  assert.equal(long.blocks[0].rows.length, 1000);
  assert.equal(long.blocks[0].columns.length, 12);
  assert.ok(Buffer.byteLength(cases.get('07-large.json')) > 2 * 1024 * 1024);
  await s.import(plan('07-large.json'));
  assert.equal(s.search('Два билета').length, 2);
  assert.equal(s.search('Контрольная точка 1010')[0].title, 'Конец');
  assert.equal(cards(s)[0],'Начало');
  assert.equal(s.tree().notes.length, 1017);
  const exported = s.parse(s.exportJson());
  assert.equal(exported.notes.length, 1017);
  assert.equal(s.plan(exported).skipped, 1017);
  c.verify(); c.close();
});

test('Rich v1 retains inert mail addresses, blank lines, line breaks, style resets and escaped text', async () => {
  const c = setup(), { s } = c;
  const n = create(s, '<h1><span style="font-weight: normal;">Текст</span></h1>' +
    '<p></p><p><a href="mailto:test@example.org">Адрес</a></p>' +
    '<pre>\n\nПервая\nВторая</pre><p>A &amp; B &lt; C &gt; D</p>');
  const loaded = s.note(n.id);
  assert.match(loaded.html, /<a href="mailto:test@example.org">/);
  assert.match(loaded.html, /<pre>\n\nПервая\nВторая<\/pre>/);
  assert.equal(s.search('a & b < c > d')[0].id,n.id);
  assert.equal(s.plan(s.parse(s.exportJson())).skipped,1);
  c.verify(); c.close();
});

test('Isolated SQLite database: migrations, rollback and simulated write failures', async () => {
  const events = [];
  await sqliteSuite({
    open(name) {
      const db = new DatabaseSync(join(tmp,name));
      return {
        execSync: sql => db.exec(sql),
        runSync: (sql,...args) => db.prepare(sql).run(...args),
        getFirstSync: (sql,...args) => db.prepare(sql).get(...args) ?? null,
        getAllSync: (sql,...args) => db.prepare(sql).all(...args),
        closeSync: () => db.close(),
      };
    },
    remove: name => rmSync(join(tmp,name)),
    uuid: randomUUID, report: line => events.push(line),
  });
  assert.equal(events.filter(x => x.startsWith('PASS')).length, 5);
  const c = setup();
  const draft = c.s.create('sheet');
  applyControl(c,'draft-full');
  assert.throws(() => c.s.checkpoint(draft, 'new', null, 1), isFull);
  applyControl(c,'off');
  c.s.checkpoint(draft, 'new', null, 1);
  applyControl(c,'discard-fail');
  assert.throws(() => c.s.discard(draft.id));
  applyControl(c,'save-fail');
  assert.throws(() => c.s.save(draft,null));
  assert.equal(c.s.drafts().length,1);
  applyControl(c,'off');
  c.s.save(draft,null);
  applyControl(c,'mark-fail');
  assert.throws(() => c.s.rename(draft.id,'План'));
  applyControl(c,'import80');
  const result = await c.s.import(c.s.plan(c.s.parse(many(100))));
  assert.equal(result.written,80);
  applyControl(c,'keep-fail');
  assert.throws(() => c.s.keep());
  applyControl(c,'off');
  assert.equal(c.s.keep().remaining,20);
  c.verify(); c.close();
});

test('preserve legacy builder name during import, read and export', async () => {
  const c = setup(), {s} = c;
  const title = '  Пример  ';
  const input = s.parse(asFile([{id:'one',mode:'builder',folderId:null,title,blocks:[]}]));
  const result = await s.import(s.plan(input));
  assert.equal(result.notes[0].title,title);
  assert.equal(s.note(result.notes[0].id).title,title);
  assert.equal(s.parse(s.exportJson()).notes[0].title,title);
  assert.equal(s.plan(input).skipped,1);
  c.verify(); c.close();
});

test('failure on final empty folder leaves just that folder for retry', async () => {
  let c = setup();
  const file = JSON.stringify({
    format: 'quiet-notes', version: 1,
    folders: [{ id: 'empty', title: 'Пустая', parentId: null }],
    notes: [{ id: 'a', title: 'План', mode: 'sheet', autoTitle: true, html: '<p>План</p>', folderId: null }],
  });
  const plan = () => c.s.plan(c.s.parse(file));
  c.db.exec("CREATE TEMP TRIGGER fail_empty BEFORE INSERT ON folders BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END;");
  assert.equal((await c.s.import(plan())).written, 1);
  c.db.exec('DROP TRIGGER temp.fail_empty');
  const kept = c.s.keep();
  assert.equal(kept.remaining, 0);
  assert.equal(kept.remainingFolders, 1);
  c = c.restart();
  const retry = plan();
  assert.equal(retry.notes.length, 0);
  assert.equal(retry.folders.length, 1);
  const result = await c.s.import(retry);
  assert.equal(result.remaining, 0);
  assert.equal(result.remainingFolders, 0);
  assert.equal(c.s.tree().folders.length, 1);
  assert.deepEqual(titles(c.s), ['План']);
  c.verify(); c.close();
});

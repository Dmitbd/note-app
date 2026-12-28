import { Store, isFull, type Connection, type Note, type Plan } from '../../src/store';

type FileConnection = Connection & { closeSync(): void };
export type SqliteHooks = {
  open: (name: string) => FileConnection;
  remove: (name: string) => void;
  uuid: () => string;
  report: (line: string) => void;
};

function expect(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new Error('assertion ' + detail);
}

function mustFail(operation: () => unknown, reason: string, full = false) {
  try { operation(); }
  catch (error) {
    if (full) expect(isFull(error), reason + ' did not report SQLITE_FULL');
    return;
  }
  throw new Error(reason + ' unexpectedly succeeded');
}

/** Isolate migrations and interrupted writes in a fresh database for every run. */
export async function sqliteSuite(h: SqliteHooks): Promise<void> {
  const name = 'sqlite-' + h.uuid() + '.db';
  let db = h.open(name);
  const scalar = (sql: string) => Object.values(db.getFirstSync<Record<string, string | number>>(sql)!)[0];
  const pending = () => Number(scalar('SELECT count(note_id) FROM import_pending'));
  const checkDb = () => {
    expect(scalar('PRAGMA integrity_check') === 'ok', 'integrity');
    expect(db.getAllSync('PRAGMA foreign_key_check').length === 0, 'foreign keys');
  };
  const reopen = () => {
    db.closeSync();
    db = h.open(name);
    return new Store(db, h.uuid);
  };
  try {
    h.report('SQLite ' + scalar('SELECT sqlite_version()'));
    const aborted: Connection = {
      execSync(sql) {
        if (sql === 'COMMIT') throw new Error('forced migration failure');
        return db.execSync(sql);
      },
      runSync: db.runSync.bind(db),
      getFirstSync: db.getFirstSync.bind(db),
      getAllSync: db.getAllSync.bind(db),
    };
    mustFail(() => new Store(aborted, h.uuid), 'migration');
    expect(scalar('PRAGMA user_version') === 0, 'migration rollback version');
    expect(!scalar("SELECT count(*) FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"), 'migration rollback rows');
    let s = new Store(db, h.uuid);
    expect(scalar('PRAGMA user_version') === 1, 'user_version');
    checkDb();
    h.report('PASS migration rollback and v1');

    const folder = s.createFolder('Поездки');
    const original: Note = { ...s.create('sheet', folder.id), mode:'sheet', html:'<h1>План</h1><p>В 09:00</p>' };
    s.save(original, null);
    const draft: Note = {...original, html:'<h1>План</h1><p>В 10:00</p>'};
    s.checkpoint(draft, 'edit', 1, 2);
    s.checkpoint(original, 'edit', 1, 1);
    const large = {...draft, html:'<h1>План</h1><p>' + 'Б'.repeat(160000) + '</p>'};
    const pages = scalar('PRAGMA page_count');
    expect(scalar('PRAGMA max_page_count=' + pages) === pages, 'max_page_count');
    mustFail(() => s.checkpoint(large, 'edit', 1, 3), 'checkpoint', true);
    mustFail(() => s.save(large, 1), 'save', true);
    expect(s.search('09:00').length === 1 && s.search('10:00').length === 0, 'confirmed text');
    expect(s.draft(original.id)?.seq === 2, 'successful checkpoint retained');
    db.execSync('PRAGMA max_page_count=50000');
    s = reopen();
    const d = s.draft(original.id);
    expect(d?.note.mode === 'sheet' && d.note.html === draft.html, 'draft reopen');
    s.save(d.note, d.baseRevision);
    expect(!s.drafts().length && s.search('10:00').length === 1, 'retry after full');
    checkDb();
    h.report('PASS SQLITE_FULL, rollback, reopen, retry');

    const file = JSON.stringify({
      format:'quiet-notes',version:1,
      folders:[
        { id:'child', title:'Маршруты', parentId:'root' },
        { id:'root', title:'Путешествия', parentId:null },
        { id:'later', title:'Резерв', parentId:'root' },
      ],
      notes:Array.from({ length:100 }, (_,i) => ({
        id:'n' + i, folderId:'child', mode:'sheet', title:'Маршрут',
        html:'<p>Маршрут ' + (i === 64 ? 63 : i) + '</p>', autoTitle:true,
      })),
    });
    const plan = (): Plan => s.plan(s.parse(file));
    const interrupt = async (after: number) => {
      db.execSync('CREATE TEMP TRIGGER test_abort BEFORE INSERT ON notes WHEN ' +
        '(SELECT count(note_id) FROM import_pending)=' + after +
        " BEGIN SELECT RAISE(ABORT,'interruption'); END;");
      try {
        const result = await s.import(plan());
        expect('interrupted' in result && result.written === after, 'written ' + after);
        expect(pending() === after && s.tree().notes.length === 1 && s.tree().folders.length === 1, 'pending hidden');
      } finally { db.execSync('DROP TRIGGER temp.test_abort'); }
    };
    let failed = false;
    try { await interrupt(0); } catch { failed = true; }
    expect(failed && pending() === 0 && plan().notes.length === 100, 'before first note');
    await interrupt(1);
    s.cancel();
    await interrupt(80);
    s.cancel();
    expect(pending() === 0 && s.tree().notes.length === 1 && plan().notes.length === 100, 'full cancellation');
    h.report('PASS staged 0, 1, 80/100 and cancel');

    await interrupt(80);
    s = reopen();
    expect(pending() === 0 && plan().notes.length === 100, 'cleanup on reopen');
    await interrupt(80);
    db.execSync("CREATE TEMP TRIGGER test_refuse BEFORE DELETE ON import_pending BEGIN SELECT RAISE(ABORT,'publish'); END;");
    mustFail(() => s.keep(), 'publish');
    expect(pending() === 80 && s.tree().notes.length === 1, 'failed publish');
    db.execSync('DROP TRIGGER temp.test_refuse');
    const saved = s.keep();
    expect(saved.remaining === 20 && saved.notes.length === 80 && saved.folders.length === 2, 'partial publish');
    s = reopen();
    const next = plan();
    expect(next.notes.length === 20 && next.folders.length === 1 && next.skipped === 80, 'replan');
    const result = await s.import(next);
    expect('notes' in result && result.notes.length === 20 && s.tree().notes.length === 101, 'finish');
    expect(s.plan(s.parse(s.exportJson())).skipped === 101 && pending() === 0, 'file round trip');
    checkDb();
    h.report('PASS rollback on reopen, keep 80 + 20');
    h.report('PASS export, duplicates, FK and integrity');
  } finally {
    db.closeSync();
    h.remove(name);
  }
}

/** TEMP triggers are connection-local. No flags, views or triggers survive process death. */
export function applyControl(db: Connection, value: string): string {
  const commands: Record<string, string> = {
    import80: "BEFORE INSERT ON notes WHEN (SELECT count(note_id) FROM import_pending)=80",
    'draft-full': 'BEFORE INSERT ON drafts',
    'discard-fail': 'BEFORE DELETE ON drafts',
    'mark-fail': 'BEFORE UPDATE ON notes',
    'save-fail': 'BEFORE UPDATE ON notes',
    'keep-fail': 'BEFORE DELETE ON import_pending',
  };
  db.execSync('DROP TRIGGER IF EXISTS temp.test_control; DROP TRIGGER IF EXISTS temp.test_new;');
  if (!Object.prototype.hasOwnProperty.call(commands, value)) return 'off';
  const failure = value === 'draft-full' ? 'SQLITE_FULL' : 'simulated write failure';
  db.execSync('CREATE TEMP TRIGGER test_control ' + commands[value] +
    " BEGIN SELECT RAISE(ABORT,'" + failure + "'); END;");
  if (value === 'save-fail') {
    db.execSync("CREATE TEMP TRIGGER test_new BEFORE INSERT ON notes BEGIN SELECT RAISE(ABORT,'simulated insert failure'); END;");
  }
  return value;
}

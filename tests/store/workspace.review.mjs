/** Node integration for route state, using the real SQLite-backed Store.
 * Only React.createRef and the keyboard side effect are stubbed. */
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { Bridge } from '../../src/editor/bridge.ts';

const temp = mkdtempSync(join(tmpdir(), 'notes-routes-'));
const out = join(temp, 'workspace.mjs');
after(() => rmSync(temp, { recursive:true, force:true }));
await build({
  bundle:true, platform:'node', format:'esm', outfile:out,
  stdin:{
    contents:"export {Workspace} from './workspace'; export {Store} from './store'; export {Tree} from './tree';",
    resolveDir:fileURLToPath(new URL('../../src',import.meta.url)),
  },
  plugins:[{
    name:'native-boundary',
    setup(builder) {
      builder.onResolve({filter:/^react(-native)?$/}, args => ({path:args.path, namespace:'test'}));
      builder.onLoad({filter:/.*/,namespace:'test'}, () => ({
        contents:'export const Keyboard={dismiss(){}}; export const createRef=()=>({current:null});',
      }));
    },
  }],
});
const {Workspace,Store,Tree} = await import(pathToFileURL(out).href);

test('cancel, close guard, save through menu, back from copy',async t=>{
  const {w,store}=scenario(t);
  const folder=store.createFolder('Партитуры');
  w.reload();w.toggleMenu();
  w.menuState.query='парт';w.menuState.offset=120;
  w.start('sheet',folder.id);
  await w.exit('cancel');
  assert.equal(w.menu,true);
  assert.equal(w.menuState.query,'парт');assert.equal(w.menuState.offset,120);
  w.start('sheet',folder.id);
  w.change(w.edit,{...w.edit.latest,html:'<h1>План</h1>'});
  await w.exit('menu');
  assert.equal(w.popup.kind,'exit');assert.equal(w.menu,false);
  w.close();assert.equal(w.edit.phase,'editing');assert.equal(w.edit.dirty,true);
  await w.exit('menu');w.finish(true,true);
  assert.equal(w.menu,true);assert.equal(w.menuState.query,'');
  assert.equal(w.menuState.reveal,w.active);
  assert.equal(w.menuState.open.has(folder.id),true);
  assert.equal(store.drafts().length,0);
  w.back();const original=w.active;
  w.copy(original);await w.exit('save');
  assert.equal(store.tree().notes.length,2);
  assert.notEqual(w.active,original);
  w.back();assert.equal(w.active,original);w.back();assert.ok(w.menu);
});

test('recovery on rename, closing, retry, opening via drafts',async t=>{
  const {w,store}=scenario(t);
  const a=store.save({...store.create('sheet'),html:'<h1>План</h1>'},null);
  const b=store.save({...store.create('sheet'),html:'<h1>План</h1>'},null);
  store.checkpoint({...a,html:'<h1>План на май</h1>'},'edit',1,5);
  w.reload();w.toggleMenu();
  w.form('rename',w.tree.byId.get(b.id));assert.equal(w.popup.kind,'rename');w.close();
  w.form('move',w.tree.byId.get(a.id));assert.equal(w.popup.kind,'recover');w.close();
  w.read(a.id);assert.equal(w.popup.kind,'recover');w.close();
  w.resume(a.id);assert.equal(w.title,'План на май');
  await w.exit('cancel');assert.equal(w.popup.kind,'exit');w.close();
  await w.exit('save');assert.equal(w.active,a.id);
  assert.equal(store.note(a.id).title,'План на май');
  assert.equal(store.note(b.id).title,'План');assert.equal(store.drafts().length,0);
});

function scenario(t) {
  const db = new DatabaseSync(':memory:');
  const store = new Store({
    execSync:sql=>db.exec(sql),
    getFirstSync:(sql,...args)=>db.prepare(sql).get(...args)??null,
    getAllSync:(sql,...args)=>db.prepare(sql).all(...args),
    runSync:(sql,...args)=>db.prepare(sql).run(...args),
  },randomUUID);
  const w = new Workspace(store,()=>{});
  w.editor.current={flush:()=>Promise.resolve(w.edit.latest),resume(){},focusError(){}};
  t.after(()=>{clearTimeout(w.timer);w.edit?.retire();db.close()});
  return {w,store};
}

test('backing out of a copy skips its deleted original', async t=>{
  const {w,store}=scenario(t);
  const original=store.save({...store.create('sheet'),html:'<p>План</p>'},null);
  w.reload();
  w.select('all');
  w.read(original.id);
  w.copy(original.id);
  await w.exit('save');
  const copy=w.current.id;
  assert.notEqual(copy,original.id);
  w.toggleMenu();
  w.remove(w.tree.byId.get(original.id),true);
  assert.equal(w.active,copy);
  w.back(); // close the menu
  w.back(); // return from the copy
  assert.doesNotThrow(()=>w.current);
  assert.notEqual(w.active,original.id);
  assert.equal(store.tree().notes.length,1);
});

test('deleting the destination of a clean new note must not strand the editor',async t=>{
  const {w,store}=scenario(t);
  const parent=store.createFolder('Поездки');
  const child=store.createFolder('Маршруты',parent.id);
  w.reload();
  w.toggleMenu();
  w.start('sheet',child.id);
  await w.exit('menu');
  assert.equal(w.menu,true);
  w.remove(w.tree.byId.get(parent.id),true);
  assert.equal(store.tree().folders.length,0);
  assert.equal(w.edit,undefined);
  assert.equal(store.drafts().length,0);
});

test('an otherwise valid deeply nested import must not break subsequent starts',()=>{
  const length=16000;
  const folders=Array.from({length},(_,i)=>({id:String(i),parentId:i===0?null:String(i-1),title:'Ветка'}));
  const tree=new Tree({notes:[],folders});
  assert.equal(tree.rows.length,length);
  assert.equal(tree.rows[0].end,length);
  assert.equal(tree.rows.at(-1).depth,length-1);
  assert.equal(tree.visible(new Set()).length,1);
});

test('a failed explicit save still allows the draft to be retried on foreground',async t=>{
  const {w,store}=scenario(t);
  const old=store.save({...store.create('sheet'),html:'<p>План</p>'},null);
  w.reload();
  w.read(old.id);
  w.begin(old,'edit');
  w.change(w.edit,{...old,html:'<p>Новые данные</p>'});
  store.db.execSync("CREATE TEMP TRIGGER fail_save BEFORE UPDATE ON notes BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END;");
  await w.exit('save');
  assert.equal(w.locked,true);
  assert.equal(store.drafts().length,1);
  assert.equal(store.note(old.id).html,old.html);
  store.db.execSync('DROP TRIGGER temp.fail_save');
  // index.tsx can lift the lock only after a successful retry.
  assert.equal(w.edit.checkpoint(),true);
  assert.equal(w.edit.latest.html,'<p>Новые данные</p>');
});

test('undo to original cannot leave a stale checkpoint via the menu after failed deletion',async t=>{
  const {w,store}=scenario(t);
  const old=store.save({...store.create('sheet'),html:'<p>Начало</p>'},null);
  w.reload();
  w.read(old.id);
  w.begin(old,'edit');
  w.change(w.edit,{...old,html:'<p>Отменено</p>'});
  assert.equal(w.edit.checkpoint(),true);
  w.change(w.edit,old);
  store.db.execSync("CREATE TEMP TRIGGER fail_drop BEFORE DELETE ON drafts BEGIN SELECT RAISE(ABORT,'IO'); END;");
  await w.exit('menu');
  assert.equal(store.drafts().length,1);
  assert.equal(w.menu,false);
  assert.equal(w.edit.phase,'editing');
  store.db.execSync('DROP TRIGGER temp.fail_drop');
  await w.exit('menu');
  assert.equal(store.drafts().length,0);
  assert.equal(w.menu,true);
});

// The SQLite calls are synchronous. Delay the real editor bridge's response and
// exercise both orders of the checkpoint timer relative to the exit request.
// The header stays fixed so the assertions also check the actual document.
function delayedEditor(t,w,starting) {
  const session=w.edit, commands=[];
  let received=0,resumes=0;
  const bridge=new Bridge({
    init:()=>({type:'init',mode:'edit',note:starting}),
    send:script=>{
      // These small fixtures require one transport packet per command.
      const encoded=script.slice('window.deliver('.length,script.lastIndexOf(','));
      commands.push(JSON.parse(JSON.parse(encoded)));
    },
    onChange:next=>w.change(session,next),
    onPosition(){},onEvent(){},
    onError:()=>assert.fail('Protocol error'),
    onCommit:()=>assert.fail('Unexpected read-mode commit'),
  },starting);
  t.after(()=>bridge.dispose());
  w.editor.current={
    flush:()=>bridge.flush(),
    resume(){resumes++},
    focusError(){assert.fail('Unexpected input error')},
  };
  const packet=data=>'se'+JSON.stringify({session:'flush-test',seq:++received,data});
  const accept=data=>{
    const raw=packet(data);
    bridge.accept(raw);
    return raw;
  };
  accept({type:'ready'});
  const id=randomUUID();
  function version(i) {
    const title='Проверка',text='Правка '+i,html='<p>'+text+'</p>';
    return starting.mode==='sheet'
      ? {...starting,title,html:'<h1>'+title+'</h1>'+html}
      : {...starting,title,blocks:[{id,type:'text',text,html,color:'none',align:'left'}]};
  }
  return {
    version,
    snapshot:(n,request)=>accept({type:'snapshot',note:version(n),request}),
    replay:raw=>bridge.accept(raw),
    get resumed(){return resumes},
    get requested(){
      const job=commands.at(-1);
      assert.equal(job.data.type,'flush');
      return job.seq;
    },
  };
}

for(const mode of ['sheet','builder']){
  for(const order of ['before','during']){
    for(const outcome of ['save','leave','close','direct']){
      test(`${mode}, checkpoint ${order} delayed flush, ${outcome}`,async t=>{
        t.mock.timers.enable({apis:['setTimeout']});
        const {w,store}=scenario(t);
        const note=store.create(mode);
        const initial=store.save(mode==='sheet'
          ? {...note,html:'<h1>Проверка</h1><p>Начало</p>'}
          : {...note,title:'Проверка'},null);
        const {id}=initial;
        w.reload();
        w.read(id);
        w.begin(initial,'edit');
        const session=w.edit;
        const editor=delayedEditor(t,w,initial);
        for(let i=1;i<=5;i++)editor.snapshot(i);
        const sixthPacket=editor.snapshot(6);
        assert.deepEqual(session.latest,editor.version(6));
        assert.equal(store.draft(id),null);
        if(order==='before')t.mock.timers.tick(500);
        const pending=w.exit(outcome==='direct'?'save':'menu');
        const request=editor.requested;
        assert.equal(session.phase,'flushing');
        assert.equal(w.popup,undefined);
        assert.equal(w.menu,false);
        if(order==='during')t.mock.timers.tick(500);
        assert.equal(store.draft(id).seq,6);
        assert.deepEqual(store.draft(id).note,editor.version(6));
        assert.deepEqual(store.note(id),initial);

        // A second transition and an obsolete response cannot end this flush.
        await w.exit('cancel');
        assert.equal(editor.requested,request);
        editor.snapshot(6,request-1);
        assert.equal(session.phase,'flushing');
        editor.snapshot(7,request);
        assert.deepEqual(session.latest,editor.version(7));
        if(order==='before'){
          // A foreground checkpoint can run between bridge delivery and the
          // continuation of the pending transition.
          assert.equal(session.checkpoint(),true);
          assert.equal(store.draft(id).seq,7);
        }
        await pending;
        if(outcome!=='direct'){
          assert.equal(session.phase,'confirming');
          assert.deepEqual(w.popup,{kind:'exit',menu:true});
          assert.equal(store.draft(id).seq,7);
          assert.deepEqual(store.draft(id).note,editor.version(7));
          // The store's monotonic sequence guard also covers repeated v6
          // checkpoint calls while v7 is the protected working copy.
          store.checkpoint(editor.version(6),'edit',session.base,6);
          assert.equal(store.draft(id).seq,7);
          assert.deepEqual(store.draft(id).note,editor.version(7));
          if(outcome==='close'){
            w.close();
            assert.equal(editor.resumed,1);
            assert.equal(w.popup,undefined);
            assert.equal(w.menu,false);
            assert.equal(w.edit,session);
            assert.equal(session.phase,'editing');
            editor.replay(sixthPacket);
            editor.snapshot(6,request);
            t.mock.timers.tick(10000);
            assert.deepEqual(session.latest,editor.version(7));
            assert.deepEqual(store.note(id),initial);
            assert.deepEqual(store.drafts().map(d=>d.seq),[7]);
            const retry=w.exit('save');
            const next=editor.requested;
            assert.ok(next>request);
            editor.snapshot(6,request);
            assert.equal(session.phase,'flushing');
            editor.snapshot(7,next);
            await retry;
          } else w.finish(outcome==='save',true);
        }
        assert.equal(session.phase,'closed');
        assert.equal(w.route.screen,'view');
        assert.equal(w.active,id);
        assert.equal(w.menu,outcome==='save'||outcome==='leave');
        assert.equal(w.popup,undefined);

        editor.replay(sixthPacket);
        editor.snapshot(6,request);
        w.change(session,editor.version(6));
        assert.equal(session.checkpoint(),false);
        t.mock.timers.tick(10000);
        assert.equal(store.draft(id),null);
        const expected=outcome==='leave'?initial:editor.version(7);
        assert.deepEqual(store.note(id),expected);
        const nextWorkspace=new Workspace(store,()=>{});
        assert.equal(nextWorkspace.drafts.length,0);
        assert.deepEqual(nextWorkspace.tree.data.notes.map(n=>[n.id,n.revision]),[[id,outcome==='leave'?1:2]]);
        nextWorkspace.read(id);
        assert.equal(nextWorkspace.popup,undefined);
        assert.deepEqual(nextWorkspace.current,expected);
      });
    }
  }

  test(`${mode}, leaving a new note restores the menu with no card or late draft`,async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const {w,store}=scenario(t);
    w.toggleMenu();
    w.menuState.query='пров';
    w.menuState.offset=96;
    w.start(mode,null);
    const session=w.edit,id=session.initial.id;
    const editor=delayedEditor(t,w,session.initial);
    for(let i=1;i<=6;i++)editor.snapshot(i);
    t.mock.timers.tick(500);
    assert.equal(store.draft(id).seq,6);
    const pending=w.exit('menu');
    const request=editor.requested;
    editor.snapshot(7,request);
    await pending;
    assert.equal(store.draft(id).seq,7);
    w.finish(false,true);
    editor.snapshot(6,request);
    assert.equal(session.checkpoint(),false);
    t.mock.timers.tick(10000);
    assert.equal(w.menu,true);
    assert.equal(w.menuState.query,'пров');
    assert.equal(w.menuState.offset,96);
    assert.equal(w.edit,undefined);
    assert.equal(store.drafts().length,0);
    assert.equal(store.tree().notes.length,0);
  });
}

test('failure reading the list after COMMIT never exposes a retired session', async t=>{
  const {w,store}=scenario(t);
  w.start('sheet',null);
  w.change(w.edit,{...w.edit.latest,html:'<h1>Партия</h1>'});
  const id=w.edit.initial.id, tree=store.tree.bind(store);
  store.tree=()=>{throw new Error('SQLITE_IOERR')};
  await w.exit('save');
  assert.equal(w.edit,undefined);
  assert.equal(w.route.screen,'home');
  assert.match(w.toastMessage,/обновить список/);
  assert.equal(store.note(id).title,'Партия');
  assert.equal(store.drafts().length,0);
  w.toggleMenu();
  assert.equal(w.menu,false);
  store.tree=tree;
  w.toggleMenu();
  assert.ok(w.menu);
  assert.equal(w.tree.data.notes.length,1);
  assert.equal(w.tree.data.notes[0].id,id);
});

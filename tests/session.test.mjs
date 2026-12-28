import test from 'node:test';
import assert from 'node:assert/strict';
import {Session} from '../src/session.ts';
import {Tree} from '../src/tree.ts';
const make=(value,id='a')=>({mode:'sheet',html:'<p>'+value+'</p>',title:value,folderId:null,id});
function fake(){
 const log=[];
 const store={checkpoint(n,k,b,seq){log.push(['draft',n.title,seq])},discard(id,seq){log.push(['drop',id,seq])},save(n){log.push(['save',n.title]);return n}};
 const errors=[];
 const session=(kind='edit',restored=0)=>new Session(make('start'),kind,kind==='edit'?2:null,store,e=>errors.push(e),restored);
 return {store,session,log,errors};
}
test('interval from first change, pause, background and undo',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {session,log}=fake(),edit=session();
 for(let i=1;i<=10;i++){edit.change(make(String(i)));t.mock.timers.tick(200)}
 assert.deepEqual(log,[['draft','10',10]]);
 edit.change(make('next'));t.mock.timers.tick(499);assert.equal(log.length,1);
 t.mock.timers.tick(1);assert.deepEqual(log[1],['draft','next',11]);
 edit.change(make('background'));edit.checkpoint();assert.equal(log[2][1],'background');
 edit.change(edit.initial);t.mock.timers.tick(500);assert.deepEqual(log[3],['drop','a',12]);assert.equal(edit.dirty,false);
});
test('pending recovery, clean new and copy, closing confirmation',async()=>{
 const {session,log}=fake();
 for(const kind of ['new','copy','edit']){
   const edit=session(kind);assert.equal(edit.dirty,false);
   await edit.prepare(async()=>edit.initial);edit.finish(false);
 }
 assert.equal(log.length,0);
 const restored=session('edit',8);assert.ok(restored.dirty);
 await restored.prepare(async()=>restored.latest);restored.resume();
 assert.equal(restored.phase,'editing');assert.ok(restored.dirty);
 await restored.prepare(async()=>restored.latest);restored.finish(false);
 assert.deepEqual(log,[['drop','a',8]]);
});
test('only last acknowledged input commits, no late inserts',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const save of [true,false]){
   const {session,log}=fake(),edit=session();
   edit.change(make('six'));edit.checkpoint();let acknowledge;
   const pending=edit.prepare(()=>new Promise(r=>acknowledge=r));
   assert.equal(await edit.prepare(async()=>make('double')),false);
   edit.change(make('foreign','b'));assert.equal(edit.latest.title,'six');
   acknowledge(make('seven'));assert.ok(await pending);
   edit.finish(save);edit.change(make('obsolete'));t.mock.timers.tick(2100);
   assert.deepEqual(log,[['draft','six',1],['draft','seven',2],save?['save','seven']:['drop','a',2]]);
 }
});
test('write failure, failed discard and successful retry',async()=>{
 const {store,session,errors}=fake(),edit=session();
 const working={...store};
 store.checkpoint=()=>{throw Error('SQLITE_FULL')};edit.change(make('11'));assert.equal(edit.checkpoint(),false);
 assert.equal(errors.length,1);assert.equal(edit.latest.title,'11');
 store.checkpoint=working.checkpoint;assert.ok(edit.checkpoint());
 for(const key of ['save','discard']){
   store[key]=()=>{throw Error('IO')};
   await edit.prepare(async()=>edit.latest);assert.throws(()=>edit.finish(key==='save'));
   assert.equal(edit.phase,'editing');assert.equal(edit.latest.title,'11');
   store[key]=working[key];
 }
 await assert.rejects(edit.prepare(async()=>make('foreign','bad')));assert.equal(edit.phase,'editing');
 await edit.prepare(async()=>edit.latest);assert.equal(edit.finish(true).title,'11');
});
test('subtree selection includes paths and no orphan parents',()=>{
 const tree=new Tree({notes:[{id:'one',folderId:'b'},{id:'two',folderId:'b'}],folders:[{id:'a',parentId:null},{id:'b',parentId:'a'},{id:'empty',parentId:'a'}]});
 let leaves=tree.toggle(new Set(),tree.byId.get('a'));
 assert.deepEqual(tree.selected(leaves).states,[true,true,true,true,true]);
 leaves=tree.toggle(leaves,tree.byId.get('two'));
 assert.deepEqual(tree.selected(leaves).states,['mixed','mixed',true,false,true]);
 leaves=tree.toggle(leaves,tree.byId.get('one'));
 assert.deepEqual([...tree.selected(leaves).ids],['a','empty']);
 assert.deepEqual(tree.visible(new Set(['a'])).map(r=>r.id),['a','b','empty']);
});

import test from 'node:test'
import assert from 'node:assert/strict'
import { Bridge } from '../../src/editor/bridge.ts'
import { block, row, changeColumn, deleteColumn, convert, duplicate, update, webURL } from '../../src/editor/model.ts'
import { EditorState, TextSelection } from 'prosemirror-state'
import { schema, styleTransaction, proseAttributes, beforeParagraph } from '../../src/editor/rich.ts'
import { visibleField } from '../../src/editor/widgets.ts'

test('подсказка «Допиши число» помещается над клавиатурой при масштабе 50%',()=>{
  // Measured on Android 11: 340dp available, a 149dp sticky heading,
  // the input at 263..311 and a two-line validation message ending at 356.
  const dy=visibleField(263,311,356,149,340)
  assert.equal(dy,24)
  assert.ok(263-dy>=149 && 356-dy<=340-8)
  assert.equal(visibleField(239,287,332,149,340),0)
  assert.equal(visibleField(263,311,undefined,149,340),0)
  assert.equal(visibleField(109,157,201,149,340),-44)
  assert.equal(visibleField(24,72,118,0,96),0)
})

test('переход между заголовком и списком возвращает одну транзакцию с выделением',()=>{
  const text=schema.text('Мука',[schema.mark('italic')])
  const original=schema.node('doc',null,[schema.node('h2',null,[text])])
  const state=EditorState.create({doc:original,selection:TextSelection.create(original,1,5)})
  const toList=styleTransaction(state,'ul')
  assert.ok(toList.steps.length>1)
  const list=state.apply(toList)
  assert.equal(list.doc.firstChild.type.name,'ul')
  assert.equal(list.doc.textBetween(list.selection.from,list.selection.to),'Мука')
  const numbered=list.apply(styleTransaction(list,'ol'))
  assert.equal(numbered.doc.firstChild.type.name,'ol')
  const back=numbered.apply(styleTransaction(numbered,'h2'))
  assert.ok(back.doc.eq(original))
  assert.ok(back.selection.eq(state.selection))
  assert.equal(styleTransaction(state,'h2'),undefined)
  const quote=list.apply(styleTransaction(list,'quote'))
  assert.equal(quote.doc.firstChild.type.name,'quote')
  assert.ok(quote.apply(styleTransaction(quote,'h2')).doc.eq(original))
})
test('клавиатурные подсказки для обычного текста, исключения для ссылки и кода',()=>{
  function keyboard(type,marks=[]){
    const doc=schema.node('doc',null,[schema.node(type,null,[schema.text('Ёж',marks)])])
    return proseAttributes(EditorState.create({doc,selection:TextSelection.create(doc,2)}))
  }
  for(const name of ['paragraph','h1','h2','h3']) {
    assert.equal(keyboard(name).spellcheck,'true')
    assert.equal(keyboard(name).autocorrect,'on')
  }
  for(const config of [keyboard('pre'),keyboard('paragraph',[schema.mark('code')]),
    keyboard('paragraph',[schema.mark('link',{href:'https://example.org'})])]){
    assert.equal(config.spellcheck,'false')
    assert.equal(config.autocorrect,'off')
    assert.equal(config.autocapitalize,'off')
  }
})

const table=block('table')
const columns=['text','number','checkbox','rating','date','link'].map((type,i)=>({id:String(i),type,name:type,width:'auto'}))
table.columns=columns
table.rows=Array.from({length:1000},(_,i)=>{
  const r=row(columns)
  r.values['0']=i===0?'0':i===1?'2,5':'позже'
  r.values['2']=true
  r.values['3']=5
  return r
})
const builder={mode:'builder',title:'Пример',id:'a',folderId:null,blocks:[table]}
const sheet={mode:'sheet',html:'<h1></h1>',title:'Без названия',id:'a',folderId:null}

test('преобразование совместимых ячеек и явная очистка',()=>{
  const result=changeColumn(table,{...columns[0],type:'number'})
  assert.equal(result.losses,998)
  assert.deepEqual(result.table.rows.slice(0,3).map(r=>r.values['0']),[0,2.5,''])
  assert.equal(table.rows[2].values['0'],'позже')
  assert.equal(convert('Да','checkbox'),true)
  assert.equal(convert(false,'text'),'Нет')
  assert.equal(convert('29.02.2024','date'),'2024-02-29')
  assert.equal(convert('2023-02-29','date'),null)
  assert.equal(convert('','number'),'')
  assert.equal(convert(0,'number'),0)
  assert.equal(convert('6','rating'),null)
  assert.equal(convert('-','number'),null)
  assert.equal(convert('−2,5','number'),-2.5)
  assert.equal(convert('example.org','link'),'example.org')
  assert.equal(convert('bad input','link'),null)
  const one={...table,columns:columns.slice(0,1)}
  assert.equal(deleteColumn(one,'0').rows.length,0)
})
test('отдельный адрес сохраняет параметры, недопустимые схемы исключены',()=>{
  assert.equal(webURL('example.org:8443/path?q=1#h'),'https://example.org:8443/path?q=1#h')
  for(const s of ['bad','file:///a','http://name:pw@example.org','javascript:alert(1)','x y','https://x\\y'])assert.equal(webURL(s),'')
})
test('отдельная копия, не трогаем отметку по ошибке, не меняем данные в чтении',()=>{
  const copy=duplicate(table)
  assert.notEqual(copy.id,table.id)
  assert.notEqual(copy.columns[0].id,table.columns[0].id)
  assert.notEqual(copy.rows[0].id,table.rows[0].id)
  assert.equal(copy.rows[0].values[copy.columns[2].id],true)
  const result=update(builder,{kind:'reset',id:table.id},true)
  assert.equal(table.rows[0].values['2'],true)
  assert.ok(result.blocks[0].rows.every(v=>v.values['2']===false&&v.values['3']===5))
  const p={kind:'cell',id:table.id,row:table.rows[999].id,col:'0',value:'Тест'}
  assert.throws(()=>update(builder,p,true))
  const changed=update(builder,p)
  assert.equal(changed.blocks[0].rows[999].values['0'],'Тест')
  assert.equal(changed.blocks[0].rows[0],table.rows[0])
})

function session(note=sheet){
  const events=[],updates=[],scripts=[]
  let bridge=new Bridge({
    init:()=>({type:'init',mode:'edit',note}),
    send:s=>scripts.push(s),onChange:n=>updates.push(n),
    onCommit:()=>false,onError:()=>assert.fail('Protocol error'),onEvent:e=>events.push(e),onPosition:()=>{}
  },note)
  const packet=(seq,data,session='test')=>JSON.stringify({session,seq,data})
  const receive=(...args)=>bridge.accept('se'+packet(...args))
  receive(1,{type:'ready'})
  return {bridge,receive,events,updates,scripts,packet}
}
test('смена цели, повтор, пропуск, сборка сообщения из частей',()=>{
  const {bridge,receive,updates,scripts,packet}=session()
  const msg={type:'patch',patch:{kind:'rich',id:'a',html:'<p>Да</p>',text:'Да',title:'Да'}}
  assert.throws(()=>update(sheet,{...msg.patch,id:'foreign'}))
  receive(2,msg,'other');receive(2,msg);receive(2,msg)
  assert.equal(updates.length,1)
  receive(4,msg)
  assert.equal(updates.length,1)
  assert.match(scripts.at(-1),/snapshot/)
  const fresh={...sheet,html:'<p>Ёж</p>',title:'Ёж'}
  const all=packet(5,{type:'snapshot',note:fresh})
  bridge.accept('sp'+all.slice(0,22))
  assert.equal(updates.length,1)
  bridge.accept('ce'+all.slice(22))
  assert.deepEqual(bridge.latest,fresh)
  bridge.dispose()
  receive(6,msg)
  assert.equal(updates.length,2)
})
test('запоздалый flush не подтверждает чужой запрос, закрытие отклоняет ожидающий запрос',async()=>{
  const {bridge,receive,updates}=session()
  const result=bridge.flush()
  const latest={...sheet,html:'<h1>Ёж</h1>',title:'Ёж'}
  receive(2,{type:'snapshot',note:sheet,request:1})
  assert.equal(updates.length,0)
  receive(3,{type:'snapshot',note:latest,request:2})
  assert.deepEqual(await result,latest)
  const pending=bridge.flush()
  bridge.dispose()
  await assert.rejects(pending)
})
test('большие документы дробятся без потери Unicode',()=>{
  const note={...sheet,html:'Ёж 🐾'.repeat(50000)}
  const {scripts}=session(note)
  assert.ok(scripts.length>1)
  const parts=scripts.map(s=>JSON.parse(s.slice('window.deliver('.length,s.lastIndexOf(','))))
  assert.equal(JSON.parse(parts.join('')).data.note.html,note.html)
})

test('после потери WebView повторно открывается последняя принятая правка при прежнем заголовке',()=>{
  const start={...sheet,title:'Пример',html:'<h1>Пример</h1>'}
  const {bridge,receive}=session(start)
  receive(2,{type:'patch',patch:{kind:'rich',id:'a',html:'<h1>Пример</h1><p>Тело</p>',text:'Пример\\nТело',title:'Пример'}})
  const saved=bridge.latest
  bridge.dispose()
  const next=session(saved)
  assert.equal(next.bridge.latest.title,start.title)
  assert.equal(next.bridge.latest.html,'<h1>Пример</h1><p>Тело</p>')
  assert.match(next.scripts[0],/Тело/)
})

test('Gboard передаёт insertParagraph на пустой строке кода без обработки Enter в keydown',()=>{
  const run=(doc,props={},pos=doc.content.size-1)=>{
    const state=EditorState.create({doc,selection:TextSelection.create(doc,pos)})
    let result, prevented=0
    const event={inputType:'insertParagraph',cancelable:true,isComposing:false,
      preventDefault(){prevented++},...props}
    const handled=beforeParagraph(state,tr=>{
      assert.equal(prevented,1)
      assert.equal(result,undefined)
      result=state.apply(tr)
    },event)
    assert.equal(handled,!!result)
    assert.equal(prevented,Number(handled))
    return result
  }
  const pre=text=>schema.node('doc',null,[schema.node('pre',null,text?[schema.text(text)]:[])])
  const line=pre('Пример\n')
  const result=run(line)
  assert.equal(result.doc.childCount,2)
  assert.equal(result.doc.firstChild.textContent,'Пример')
  assert.equal(result.selection.$from.parent.type.name,'paragraph')
  assert.equal(result.selection.$from.parentOffset,0)
  assert.equal(proseAttributes(result).autocorrect,'on')
  assert.equal(run(pre('')).doc.lastChild.type.name,'paragraph')
  assert.equal(run(pre('Пример')),undefined)
  assert.equal(run(line,{},2),undefined)
  for(const props of [{isComposing:true},{cancelable:false},{inputType:'insertLineBreak'},{inputType:'insertText'}])
    assert.equal(run(line,props),undefined)
  const heading=schema.node('doc',null,[schema.node('h2',null,[schema.text('Раздел')])])
  assert.equal(run(heading).doc.lastChild.type.name,'paragraph')
  const quote=schema.node('doc',null,[schema.node('quote',null,[schema.node('paragraph')])])
  assert.equal(run(quote,{},2).doc.firstChild.type.name,'paragraph')
})

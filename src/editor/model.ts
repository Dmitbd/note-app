import type { Block, Cell, Color, Column, ColumnType, Item, ListBlock, Note, Row, TableBlock } from '../store/types.ts'
import { parseNumber, validDate, validUrl } from '../store/value.ts'

export const types = {
  text: 'Текст', number: 'Число', checkbox: 'Чекбокс', date: 'Дата', link: 'Ссылка', rating: 'Оценка звёздами'
}
export const blockTypes = { text:'Текст', list:'Список', table:'Таблица' }
export const backgrounds: Record<Color, [string,string]> = {
  none:['Без фона','#ffffff'], sage:['Шалфей','#edf3e9'], peach:['Персик','#fdf0e6'],
  lavender:['Лаванда','#f1edf9'], blue:['Небесный','#ebf3f7']
}
export function webURL(s:string) {
  const clean = s.trim()
  const url = /^https?:\/\//i.test(clean) ? clean : 'https://' + clean
  return clean && validUrl(clean) && /^https?:\/\/[^/]/i.test(url) ? url : ''
}
export function empty(type:ColumnType) { return type==='checkbox' ? false : '' }
export function convert(value:Cell, type:ColumnType):Cell|null {
  if (value === '') return empty(type)
  const original = typeof value === 'boolean' ? value ? 'Да' : 'Нет' : String(value)
  const text = original.trim()
  switch (type) {
    case 'text': return original
    case 'link': return webURL(text) ? text : null
    case 'number': return parseNumber(text)
    case 'checkbox': return /^(да|1|true)$/i.test(text) ? true : /^(нет|0|false)$/i.test(text) ? false : null
    case 'rating': return /^[1-5]$/.test(text) ? Number(text) : null
    case 'date': {
      const date = text.replace(/^(\d\d)\.(\d\d)\.(\d{4})$/, '$3-$2-$1')
      return date && validDate(date) ? date : null
    }
  }
}
export function changeColumn(table:TableBlock, col:Column) {
  const existing = table.columns.find(c => c.id===col.id)
  const columns = existing ? table.columns.map(c=>c===existing?col:c) : [...table.columns,col]
  let losses = 0
  const rows = existing?.type===col.type ? table.rows : table.rows.map(row=>{
    const v = convert(row.values[col.id] ?? '', col.type)
    if(v===null) losses++
    return {...row, values:{...row.values,[col.id]:v ?? empty(col.type)}}
  })
  return {losses, table:{...table,columns,rows}}
}
export function deleteColumn(table:TableBlock, id:string):TableBlock {
  const columns = table.columns.filter(c=>c.id!==id)
  const rows = columns.length ? table.rows.map(row=>{
    const values={...row.values}
    delete values[id]
    return {...row,values}
  }) : []
  return {...table,columns,rows,pinFirst:columns.length>1 && table.pinFirst}
}

export type ListOptions = Omit<ListBlock,'id'|'items'|'title'|'color'|'type'>
export type LinkInfo = {label:string; url:string}
export type Format = {style:string; align?:string; marks:string[]; color:string; link:LinkInfo}
export type Panel =
  | {kind:'add'}
  | {kind:'format'; state:Format}
  | {kind:'link'; link:LinkInfo}
  | {kind:'actions'; url:string}
  | {kind:'block'; type:Block['type']; color:Color; checked:boolean; pin:boolean|null}
  | {kind:'list'; options:ListOptions}
  | {kind:'row'; number:number}
  | {kind:'column'; column:Column; last:boolean; exists:boolean; losses:Record<ColumnType,number>}
export type Action =
  | {type:'undo'|'redo'|'flush'|'resume'|'focusError'|'snapshot'|'format'|'settings'|'pin'|'copy'|'delete'|'reset'|'deleteColumn'|'picker'}
  | {type:'move'; folderId:string|null}
  | {type:'locked'; value:boolean}
  | {type:'add'; block:Block['type']}
  | {type:'style'; value:string}
  | {type:'link'; link:LinkInfo|null}
  | {type:'color'; value:Color}
  | {type:'list'; options:ListOptions}
  | {type:'column'; column:Column}
  | {type:'row'; value:'add'|'clear'|'copy'|'delete'}
  | {type:'ack'; ok:boolean}
export type Mode='edit'|'view'|'trash'
export type Initial = {type:'init'; note:Note; mode:Mode; autoFocus?:boolean; locked?:boolean; position?:string}
export type Patch =
  | {kind:'cell'; id:string; row:string; col:string; value:Cell}
  | {kind:'item'; id:string; item:string; fields:Partial<Omit<Item,'id'>>}
  | {kind:'listTitle'; id:string; title:string}
  | {kind:'title'; title:string}
  | {kind:'rich'; id:string; html:string; text:string; title:string}
  | {kind:'reset'; id:string}
  | {kind:'folder'; folderId:string|null}
export type Status = {undo:boolean; redo:boolean; rich:boolean}
export type Event =
  | {type:'position'; position:string}
  | {type:'panel'; panel:Panel}
  | {type:'toast'; text:string}
  | {type:'open'; url:string}
  | {type:'status'; status:Status}
  | {type:'ready'}
  | {type:'commit'; patch:Patch}
  | {type:'patch'; patch:Patch}
  | {type:'snapshot'; note:Note; request?:number; position?:string}
export type Packet<T> = {session:string; seq:number; data:T}

// Both sides apply the same immutable field changes. Unchanged rows are shared
// with earlier revisions, so typing in one cell does not copy an entire table.
export function update(note:Note, p:Patch, reading = false):Note {
  if (!reading) {
    if(p.kind==='folder') return {...note,folderId:p.folderId}
    if(p.kind==='title' && note.mode==='builder') return {...note,title:p.title}
    if(p.kind==='rich' && note.mode==='sheet' && p.id===note.id) return {...note,title:p.title,html:p.html}
  }
  if(note.mode!=='builder' || !('id' in p)) throw Error('Неверная цель')
  const index = note.blocks.findIndex(b=>b.id===p.id)
  const b = note.blocks[index]
  if (!b) throw Error('Нет такого блока')
  let next:Block
  if(p.kind==='item' && b.type==='list'){
    const items=b.items.slice(), i=items.findIndex(v=>v.id===p.item), item=items[i]
    if(!item) throw Error('Нет такого пункта')
    const keys=Object.keys(p.fields), rating=p.fields.rating
    if(reading && !(keys.length===1 && (
      (b.checkboxes && p.fields.checked===!item.checked) ||
      (b.rating && item.rating && rating!==undefined && Number.isInteger(rating) && rating>=0 && rating<=5)
    ))) throw Error('Недоступная правка')
    items[i]={...item,...p.fields,id:item.id}
    next={...b,items}
  } else if(p.kind==='cell' && b.type==='table') {
    const rows=b.rows.slice(), i=rows.findIndex(r=>r.id===p.row), row=rows[i]
    const col=b.columns.find(c=>c.id===p.col)
    if(!row || !col) throw Error('Нет такой ячейки')
    if(reading && !(col.type==='checkbox' && p.value===!row.values[p.col] ||
        col.type==='rating' && (p.value==='' || typeof p.value==='number' && Number.isInteger(p.value) && p.value>=1 && p.value<=5)))
      throw Error('Недоступная правка')
    rows[i]={...row,values:{...row.values,[p.col]:p.value}}
    next={...b,rows}
  } else if(p.kind==='reset' && b.type==='table'){
    const cols=b.columns.filter(c=>c.type==='checkbox')
    next={...b,rows:b.rows.map(row=>{
      const values={...row.values}
      for(const c of cols) values[c.id]=false
      return {...row,values}
    })}
  } else if(p.kind==='reset' && b.type==='list') {
    next={...b,items:b.items.map(item=>({...item,checked:false}))}
  } else if(!reading && p.kind==='listTitle' && b.type==='list') next={...b,title:p.title}
  else if(!reading && p.kind==='rich' && b.type==='text') next={...b,html:p.html,text:p.text}
  else throw Error('Неверная правка')
  const blocks=note.blocks.slice()
  blocks[index]=next
  return {...note,blocks}
}

export function id() {
  const bytes=crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, b=>('0'+b.toString(16)).slice(-2)).join('')
}
export function item():Item { return {id:id(), text:'', checked:false, detail:'', link:'', date:'', rating:0} }
export function block(type:Block['type']):Block {
  const base={id:id(),color:'none' as const}
  if(type==='text') return {...base,type,align:'left',html:'<p></p>',text:''}
  if(type==='list') return {...base,type,title:'',checkboxes:false,numbered:false,details:false,links:false,dates:false,rating:false,items:[item()]}
  return {...base,type,pinFirst:false,columns:[],rows:[]}
}
export function row(columns:Column[]):Row {
  const values:Record<string,Cell>={}
  for(const c of columns) values[c.id]=empty(c.type)
  return {id:id(),values}
}
export function duplicate(block:Block):Block {
  if(block.type==='list') return {...block,id:id(),items:block.items.map(it=>({...it,id:id()}))}
  if(block.type==='table'){
    const columns=block.columns.map(c=>({...c,id:id()}))
    const rows=block.rows.map(r=>{
      const copy=row(columns)
      columns.forEach((c,i)=>copy.values[c.id]=r.values[block.columns[i]!.id]!)
      return copy
    })
    return {...block,id:id(),columns,rows}
  }
  return {...block,id:id()}
}

export function checked(b:Block) {
  return b.type==='list' ? b.items.some(i=>i.checked) :
    b.type==='table' && b.columns.some(c=>c.type==='checkbox' && b.rows.some(r=>r.values[c.id]))
}

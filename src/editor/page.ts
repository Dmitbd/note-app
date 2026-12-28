import type { Builder, Block, ListBlock, Note, TableBlock } from '../store/types.ts'
import {
  backgrounds, block, blockTypes, changeColumn, checked, deleteColumn, duplicate, id, item, row, update, webURL,
  type Action, type Event as Message, type Initial, type Mode, type Packet, type Panel, type Patch
} from './model.ts'
import { Rich } from './rich.ts'
import { Grid, cellKey } from './table.ts'
import {
  button, el, field, grip, listBody, mark, moved, rect, settings, visibleField, type Ui
} from './widgets.ts'

type Range = [number,number]
type Cursor = {key:string; range?:Range}
type Step = {note:Note; cursor?:Cursor; place:string}
type Position = {y:number; anchor?:string; offset?:number; grids:[string,ReturnType<Grid['place']>][]}

declare global {
  interface Window {
    ReactNativeWebView:{postMessage:(data:string)=>void}
    deliver:(s:string,end:boolean)=>void
  }
}
const session=id()
let seq=0, last=0, incoming=''
function send(data:Message) {
  const json=JSON.stringify({session,seq:++seq,data})
  // Single-threaded sends cannot interleave. Incomplete payloads are discarded
  // on the next first part, and a sequence gap triggers a fresh snapshot.
  const length=64000
  for(let i=0;i<json.length;){
    let end=Math.min(json.length,i+length)
    if(/[\ud800-\udbff]/.test(json[end-1]!)) end--
    window.ReactNativeWebView.postMessage((i?'c':'s')+(end>=json.length?'e':'p')+json.slice(i,end))
    i=end
  }
}
const main=document.querySelector('main')!
const same=(a?:Range,b?:Range)=>a?.[0]===b?.[0] && a?.[1]===b?.[1]
const SHEET='sheet'
class Page implements Ui {
  note:Note
  mode:Mode
  editing:boolean
  trash:boolean
  locked=false
  private grids=new Map<string,Grid>()
  private rich=new Map<string,Rich>()
  private undo:Step[]=[]
  private redo:Step[]=[]
  private group?:{field:string;time:number;range?:Range}
  private currentField=''
  private before?:Cursor
  private cancelDrag?:()=>void
  private dialog?:{id?:string;target?:string;cursor?:Cursor;focus?:HTMLElement}
  private pending?:Patch
  private cursorFrame=0
  private positionFrame=0
  private statusKey=''
  private revision=0
  private focusRestore?:Cursor
  private get builder(){return this.note as Builder}
  constructor(init:Initial){
    this.note=init.note
    this.mode=init.mode
    this.editing=init.mode==='edit'
    this.trash=init.mode==='trash'
    this.locked=!!init.locked
    main.className=init.mode
    window.addEventListener('scroll',this.report,{passive:true})
    window.addEventListener('resize',()=>{this.ensureVisible();this.report()})
    document.addEventListener('gridscroll',this.report)
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape') this.cancelDrag?.()
      if(this.editing && !this.locked && (e.ctrlKey||e.metaKey) && ['z','y'].includes(e.key.toLowerCase())){
        e.preventDefault();this.replay(e.shiftKey||e.key.toLowerCase()==='y')
      }
    },true)
    document.addEventListener('beforeinput',e=>{
      if(this.locked) {e.preventDefault();return}
      if(e.inputType==='historyUndo'||e.inputType==='historyRedo'){
        e.preventDefault()
        this.replay(e.inputType==='historyRedo')
      }
    },true)
    document.addEventListener('click',e=>{
      const a=(e.target as Element).closest('a')
      if(a) {
        e.preventDefault()
        const url=webURL(a.getAttribute('href')||'')
        if(!this.editing && url) this.open(url)
      }
    },true)
    document.addEventListener('selectionchange',()=>this.selectionChanged())
    this.draw(init.position)
    if(this.editing && init.autoFocus) this.go({key:init.note.mode==='sheet'?SHEET:'title'})
  }
  private status() {
    const status={undo:!!this.undo.length,redo:!!this.redo.length,rich:this.rich.has(this.currentField)||this.note.mode==='sheet'}
    const key=JSON.stringify(status)
    if(key!==this.statusKey){this.statusKey=key;send({type:'status',status})}
  }
  private position(){
    const pos:Position={y:scrollY,grids:Array.from(this.grids,([id,grid])=>[id,grid.place()])}
    if(scrollY>0 && !pos.grids.some(([,p])=>p.row)) {
      let best=-Infinity
      for(const node of main.querySelectorAll<HTMLElement>('[data-place]')) {
        const r=rect(node)
        if(r.top<=0 && r.bottom>0 && r.top>=best) {pos.anchor=node.dataset.place;pos.offset=r.top;best=r.top}
      }
    }
    return JSON.stringify(pos)
  }
  private report=()=>{
    if(!this.positionFrame) this.positionFrame=requestAnimationFrame(()=>{
      this.positionFrame=0;send({type:'position',position:this.position()})
    })
  }
  private restore(raw?:string) {
    if(!raw) {this.grids.forEach(g=>g.restore());return}
    let pos:Position
    try {pos=JSON.parse(raw)}catch{return}
    let y=pos.y
    if(pos.anchor){
      const anchor=Array.from(main.querySelectorAll<HTMLElement>('[data-place]')).find(n=>n.dataset.place===pos.anchor)
      if(anchor) y=rect(anchor).top+scrollY-(pos.offset||0)
    }
    window.scrollTo(0,y)
    for(const [id,g] of this.grids) g.restore(pos.grids.find(([key])=>key===id)?.[1])
  }
  private cursor():Cursor|undefined{
    const key=this.currentField
    if(!key) return
    const rich=this.rich.get(key)
    if(rich) return {key,range:rich.cursor()}
    const input=this.input(key)
    if(input) return {key,range:[input.selectionStart||0,input.selectionEnd||0]}
    return {key}
  }
  private input(key:string){
    return Array.from(main.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[data-field]')).find(n=>n.dataset.field===key)
  }
  beforeInput(input:HTMLTextAreaElement|HTMLInputElement){
    this.before={key:input.dataset.field!,range:[input.selectionStart||0,input.selectionEnd||0]}
  }
  selectionChanged(){
    if(this.group && !same(this.group.range,this.cursor()?.range)) this.group=undefined
    // Arrow keys and the IME's cursor controls can move the caret without
    // producing an input event. Let the OS handle a dragged selection.
    const node=document.activeElement
    if(this.dialog || !node || !main.contains(node)) return
    if(node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement){
      if(node.selectionStart===node.selectionEnd) this.ensureVisible()
    } else if(document.getSelection()?.isCollapsed && this.rich.get(this.currentField)?.view.hasFocus()) {
      this.ensureVisible()
    }
  }
  private go(c:Cursor){
    if(c.key.startsWith('cell')) {
      for(const grid of this.grids.values()) if(grid.reveal(c.key)) break
    }
    const input=this.input(c.key), rich=this.rich.get(c.key)
    if(rich) rich.focus(c.range)
    else if(input){
      input.focus({preventScroll:true})
      if(input.selectionStart!==null) {
        const [start,end]=c.range??[input.value.length,input.value.length]
        input.setSelectionRange(start,end)
      }
    } else {
      const n=Array.from(main.querySelectorAll<HTMLElement>('[data-place]')).find(n=>n.dataset.place===c.key)
      n?.scrollIntoView({block:'nearest'})
    }
    this.ensureVisible()
  }
  focus(key:string){this.currentField=key;this.status()}
  drag(cancel?:()=>void) {this.cancelDrag=cancel}
  ensureVisible=()=>{
    if(this.cursorFrame || !this.editing) return
    this.cursorFrame=requestAnimationFrame(()=>{
      this.cursorFrame=0
      const node=document.activeElement
      if(!(node instanceof HTMLElement)|| !main.contains(node)) return
      const rich=this.rich.get(this.currentField)
      let r:{top:number;bottom:number}=rect(node)
      if(rich?.view.hasFocus()) r=rich.view.coordsAtPos(rich.view.state.selection.head)
      else if(node instanceof HTMLTextAreaElement && r.bottom-r.top>80) {
        const clone=el('div'), s=getComputedStyle(node)
        Object.assign(clone.style,{position:'fixed',visibility:'hidden',left:'0',top:'0',width:s.width,
          padding:s.padding,font:s.font,lineHeight:s.lineHeight,whiteSpace:'pre-wrap',overflowWrap:'anywhere'})
        clone.textContent=node.value.slice(0,node.selectionEnd)+'\u200b'
        document.body.append(clone)
        const bottom=r.top+rect(clone).height
        r={top:bottom-(parseFloat(s.lineHeight)||24),bottom}
        clone.remove()
      }
      const grid=node.closest<HTMLElement>('[data-grid]'), cell=node.closest('.cell')
      const head=grid?.querySelector('.sticky')
      if(grid && cell) this.grids.get(grid.dataset.grid!)?.expose(cell)
      const pinned=cell && head && !head.classList.contains('unpinned') ? rect(head).height : 0
      const problem=node.parentElement?.querySelector('.problem')
      const dy=visibleField(r.top,r.bottom,problem?rect(problem).bottom:undefined,pinned,innerHeight)
      if(dy)window.scrollBy(0,dy)
    })
  }
  toast(text:string){send({type:'toast',text})}
  open(url:string){if(webURL(url)) send({type:'open',url})}
  panel(panel:Panel,id?:string,target?:string){
    if(this.locked && panel.kind!=='actions') return
    this.group=undefined
    this.dialog={id,target,cursor:this.cursor(),focus:document.activeElement as HTMLElement}
    send({type:'panel',panel})
  }
  private closePanel(restore:boolean){
    main.querySelectorAll('.selected').forEach(n=>n.classList.remove('selected'))
    const d=this.dialog
    this.dialog=undefined
    if(!restore || !d) return
    if(d.cursor && this.rich.has(d.cursor.key)) this.go(d.cursor)
    else if(d.focus?.isConnected) d.focus.focus({preventScroll:true})
  }
  private current(id:string){return this.builder.blocks.find(b=>b.id===id)!}
  private saveHistory(typing?:string,before?:Cursor){
    const c=before??this.before??this.cursor()
    const old=this.group
    if(!typing || !old || typing!==old.field || Date.now()-old.time>700 || !same(c?.range,old.range)){
      this.undo.push({note:this.note,cursor:c,place:this.position()})
      if(this.undo.length>60) this.undo.shift()
    }
    this.before=undefined
    this.group=typing?{field:typing,time:Date.now(),range:this.cursor()?.range}:undefined
    this.redo=[]
  }
  private replay(forward:boolean){
    if(!this.editing||this.locked) return
    const step=(forward?this.redo:this.undo).pop()
    if(!step)return
    ;(forward?this.undo:this.redo).push({note:this.note,cursor:this.cursor(),place:this.position()})
    this.group=undefined
    this.note=step.note
    this.draw(step.place)
    if(step.cursor) this.go(step.cursor)
    this.snapshot()
  }
  private snapshot(request?:number){send({type:'snapshot',note:this.note,request,position:this.position()})}
  change(patch:Patch,typing?:string,before?:Cursor){
    if(this.trash || this.locked || this.pending) return
    if(!this.editing) {this.pending=patch;send({type:'commit',patch});return}
    const next=update(this.note,patch)
    this.saveHistory(typing,before)
    this.note=next
    send({type:'patch',patch})
    if(!typing && patch.kind!=='rich' && patch.kind!=='folder') this.draw(this.position())
    if(patch.kind==='reset') this.toast('Отметки сняты')
    this.status()
  }
  replace(block:Block, focus?:string, toast?:string){
    this.rebuild(this.builder.blocks.map(b=>b.id===block.id?block:b),focus)
    if(toast) this.toast(toast)
  }
  private rebuild(blocks:Block[],focus?:string){
    if(!this.editing||this.locked)return
    this.saveHistory()
    const old=this.position()
    this.note={...this.builder,blocks}
    this.draw(old)
    if(focus) this.go({key:focus})
    this.snapshot()
  }
  private text(id:string,html:string,parent:HTMLElement,sheet=false){
    const body=el('div','rich')
    parent.append(body)
    const key=sheet?SHEET:'text'+id
    const rich=new Rich(body,{
      id,sheet,html,editing:this.editing,ensureVisible:this.ensureVisible,
      change:(value,typing,range)=>this.change({kind:'rich',id,...value},typing?key:'format'+this.revision++,{key,range}),
      activate:()=>this.focus(key),
      link:()=>this.panel({kind:'link',link:rich.format().link},id)
    })
    this.rich.set(key,rich)
    if(sheet) this.focus(key)
    this.markParagraphs(rich)
  }
  private markParagraphs(rich:Rich) {
    rich.view.dom.querySelectorAll<HTMLElement>('p,h1,h2,h3,pre').forEach((n,i)=>mark(n,'p'+rich.options.id+':'+i))
  }
  private add(type:Block['type']){
    const b=block(type)
    this.rebuild([...this.builder.blocks,b],this.firstField(b))
  }
  private firstField(b:Block){
    return b.type==='text'?'text'+b.id:b.type==='list'&&b.items.length?'item'+b.items[0]!.id:'block'+b.id
  }
  private section(b:Block,index:number){
    const parent=mark(el('section','block '+b.type),'block'+b.id)
    parent.dataset.order=String(index)
    parent.style.setProperty('--bg',backgrounds[b.color][1])
    if(b.color!=='none') parent.classList.add('colored')
    const get=()=>this.current(b.id)
    if(this.editing){
      const head=el('div','blockHead')
      if(this.builder.blocks.length>1) head.append(grip(this,'Переместить блок '+(index+1),'y',
        ()=>Array.from(main.querySelectorAll('section.block')),j=>this.rebuild(moved(this.builder.blocks,index,j),'block'+b.id)))
      if(b.type==='list'){
        const title=field(this,'list'+b.id,b.title,'Название списка',
          title=>this.change({kind:'listTitle',id:b.id,title},'list'+b.id),'text',()=>{
            const list=get() as ListBlock
            if(list.items.length) this.go({key:'item'+list.items[0]!.id})
            else {const it=item();this.replace({...list,items:[it]},'item'+it.id)}
          })
        head.append(title)
      } else head.append(el('div','caption',blockTypes[b.type]))
      head.append(button('⋯','Меню блока '+(index+1),()=>{
        const live=get()
        this.focus('')
        this.panel({kind:'block',type:b.type,color:live.color,checked:checked(live),
          pin:live.type==='table' && live.columns.length>=2?live.pinFirst:null},b.id)
      },'more'))
      parent.append(head)
    }
    main.append(parent)
    if(b.type==='text'){
      this.text(b.id,b.html,parent)
      parent.querySelector<HTMLElement>('.rich')!.style.textAlign=b.align
    } else if(b.type==='list') parent.append(listBody(this,b,()=>get() as ListBlock))
    else {
      const grid=new Grid(this,()=>get() as TableBlock,this.zoom.get(b.id))
      parent.append(grid.root)
      grid.mounted()
      this.grids.set(b.id,grid)
    }
    if(this.mode==='view' && checked(b)) parent.append(button('Снять все отметки','',()=>this.change({kind:'reset',id:b.id}),'reset'))
  }
  private zoom=new Map<string,number>()
  private draw(place?:string){
    this.rich.forEach(r=>r.destroy())
    this.grids.forEach((g,key)=>{this.zoom.set(key,g.scale);g.dispose()})
    this.rich.clear();this.grids.clear()
    this.currentField=''
    main.textContent=''
    if(this.note.mode==='sheet') this.text(this.note.id,this.note.html,main,true)
    else {
      const title=this.editing?field(this,'title',this.note.title,'Название заметки',title=>this.change({kind:'title',title},'title'),
        'text',()=>this.builder.blocks.length?this.go({key:this.firstField(this.builder.blocks[0]!)}):this.add('text'),'Название'):
        el('h1','',this.note.title)
      title.classList.add('title')
      main.append(mark(title,'title'))
      this.note.blocks.forEach((b,i)=>this.section(b,i))
    }
    const inputs=Array.from(main.querySelectorAll('textarea')).filter(n=>!n.closest('.grid'))
    const heights=inputs.map(n=>n.scrollHeight)
    inputs.forEach((n,i)=>n.style.height=heights[i]!+2+'px')
    this.restore(place)
    if(this.locked) this.lock(true)
    this.status();this.report()
  }
  private lock(value:boolean){
    this.locked=value
    this.cancelDrag?.()
    this.rich.forEach(r=>r.lock(value))
    main.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('input,textarea').forEach(n=>n.readOnly=value)
    main.classList.toggle('locked',value)
    if(value) this.closePanel(false)
  }
  private rowAction(table:TableBlock,key:string,action:string){
    const rows=table.rows.slice(),i=rows.findIndex(r=>r.id===key)
    if(i<0) return
    if(action==='delete'){
      rows.splice(i,1)
      this.replace({...table,rows},undefined,'Строка удалена')
    } else if(action==='clear'){
      rows[i]={...row(table.columns),id:key}
      this.replace({...table,rows},undefined,'Строка очищена')
    } else {
      const r=action==='add'?row(table.columns):{...rows[i]!,id:id()}
      rows.splice(i+1,0,r)
      this.replace({...table,rows},cellKey(r.id,table.columns[0]!.id))
    }
  }
  execute(a:Action,request:number){
    if(a.type==='snapshot'){this.snapshot();return}
    if(a.type==='flush'){
      this.focusRestore=this.cursor()
      const node=document.activeElement
      if(node instanceof HTMLElement) node.blur()
      setTimeout(()=>{
        this.rich.forEach(r=>{r.finishComposition();this.markParagraphs(r)})
        this.snapshot(request)
      },45)
      return
    }
    if(a.type==='ack'){
      if(this.pending&&a.ok) {
        const place=this.position()
        this.note=update(this.note,this.pending,true)
        this.draw(place)
        if(this.pending.kind==='reset') this.toast('Отметки сняты')
      }
      this.pending=undefined
      return
    }
    if(a.type==='locked'){this.lock(a.value);return}
    if(a.type==='resume'){
      if(this.dialog) this.closePanel(true)
      else if(this.focusRestore) this.go(this.focusRestore)
      this.focusRestore=undefined
      return
    }
    if(!this.editing || this.locked)return
    if(a.type==='focusError'){for(const g of this.grids.values()) if(g.invalid()) break; return}
    if(a.type==='move'){if(this.note.folderId!==a.folderId)this.change({kind:'folder',folderId:a.folderId});return}
    if(a.type==='undo'||a.type==='redo'){this.replay(a.type==='redo');return}
    if(a.type==='picker'){this.panel({kind:'add'});return}
    const rich=this.rich.get(this.currentField)
    if(a.type==='format' && rich){
      const state=rich.format()
      if(!rich.options.sheet){
        const b=this.current(rich.options.id)
        if(b.type==='text') state.align=b.align
      }
      this.panel({kind:'format',state},rich.options.id)
      return
    }
    const {id:targetId,target,cursor}=this.dialog||{}
    this.closePanel(false)
    if(a.type==='add'){this.add(a.block);return}
    if(rich && (a.type==='style'||a.type==='link')){
      if(a.type==='style' && ['left','center','right'].includes(a.value) && !rich.options.sheet){
        const b=this.current(rich.options.id)
        if(b.type==='text') this.replace({...b,align:a.value as 'left'|'center'|'right'})
        if(cursor)this.go(cursor)
      } else {
        if(a.type==='style')rich.runStyle(a.value)
        else rich.applyLink(a.link)
        rich.focus()
        this.ensureVisible()
      }
      return
    }
    if(!targetId || this.note.mode!=='builder') return
    const b=this.current(targetId)
    if(!b) return
    const blocks=this.builder.blocks.slice(), index=blocks.indexOf(b)
    if(a.type==='color') this.replace({...b,color:a.value})
    if(a.type==='delete') {blocks.splice(index,1);this.rebuild(blocks);this.toast('Блок удалён')}
    if(a.type==='copy') {const copy=duplicate(b);blocks.splice(index+1,0,copy);this.rebuild(blocks,'block'+copy.id)}
    if(a.type==='reset')this.change({kind:'reset',id:b.id})
    if(b.type==='list'){
      if(a.type==='settings')settings(this,b)
      if(a.type==='list')this.replace({...b,...a.options})
    }
    if(b.type==='table'){
      if(a.type==='pin')this.replace({...b,pinFirst:!b.pinFirst})
      if(a.type==='row' && target) this.rowAction(b,target,a.value)
      if(a.type==='column' && a.column.id===target) {
        this.replace(changeColumn(b,a.column).table)
        const grid=this.grids.get(b.id)
        if(grid && !b.columns.some(c=>c.id===target)) {
          const scroller=grid.root.querySelector<HTMLElement>('.body')
          if(scroller)scroller.scrollLeft=scroller.scrollWidth
        }
      }
      if(a.type==='deleteColumn' && target) this.replace(deleteColumn(b,target))
    }
  }
}
let page:Page|undefined
window.deliver=(part,end)=>{
  incoming+=part
  if(!end) return
  const raw=incoming
  incoming=''
  const packet=JSON.parse(raw) as Packet<Initial|Action>
  if(packet.session!==session || packet.seq<=last) return
  last=packet.seq
  if(packet.data.type==='init'){
    if(!page) page=new Page(packet.data)
  } else page?.execute(packet.data,packet.seq)
}
send({type:'ready'})

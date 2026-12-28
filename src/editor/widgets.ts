import type { Block, Item, ListBlock } from '../store/types.ts'
import { parseNumber } from '../store/value.ts'
import { item, webURL, type Panel, type Patch } from './model.ts'

export interface Ui {
  editing:boolean; trash:boolean; locked:boolean
  change:(patch:Patch,typing?:string)=>void
  replace:(block:Block, focus?:string, toast?:string)=>void
  panel:(panel:Panel,id?:string, target?:string)=>void
  toast:(text:string)=>void
  open:(url:string)=>void
  ensureVisible:()=>void
  focus:(field:string)=>void
  beforeInput:(field:HTMLTextAreaElement|HTMLInputElement)=>void
  selectionChanged:()=>void
  drag:(cancel?:()=>void)=>void
}
export function el<K extends keyof HTMLElementTagNameMap>(tag:K, cls='', text=''){
  const node=document.createElement(tag)
  if(cls) node.className=cls
  if(text) node.textContent=text
  return node
}
export function button(text:string,label:string,fn:()=>void,cls=''){
  const n=el('button',cls,text)
  n.setAttribute('aria-label',label||text)
  n.onclick=fn
  return n
}
export function mark(node:HTMLElement,id:string) {
  node.dataset.place=id
  return node
}
export const rect=(node:Element)=>node.getBoundingClientRect()
// A table heading below the top edge moves up with the page before sticking.
// Only its eventual pinned height reduces the available space for feedback.
export function visibleField(top:number,bottom:number,problem:number|undefined,pinned:number,height:number){
  const min=Math.max(8,pinned+4)
  const end=problem!==undefined && problem-top<=height-min-8 ? problem : bottom
  if(end>height-8) return end-height+8
  return Math.min(0,top-min)
}
export const dateText=(value:string)=>value.replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$3.$2.$1')
export function fieldHeight(input:HTMLTextAreaElement) {
  input.style.height='0px'
  input.style.height=(input.scrollHeight+2)+'px'
}
const validators=new WeakMap<HTMLElement,()=>void>()
export function validateField(input:HTMLElement) {
  validators.get(input)?.()
}

export function field(ui:Ui,key:string,text:string,label:string,write:(s:string)=>void,
                      type:'text'|'number'|'date'|'link'='text',enter?:()=>void,placeholder=label) {
  const box=el('div','field '+type)
  const input=type==='date'?el('input'):el('textarea')
  if(input instanceof HTMLInputElement) {input.type='date';input.min='0001-01-01';input.max='9999-12-31'}
  else input.rows=1
  input.value=text
  // Virtualized rows may be created after the document has been locked.
  input.readOnly=ui.locked
  input.spellcheck=type==='text'
  input.setAttribute('autocorrect',type==='text'?'on':'off')
  input.autocapitalize=type==='text'?'sentences':'off'
  input.placeholder=placeholder
  input.dataset.field=key
  input.setAttribute('aria-label',label)
  if(type==='number') input.inputMode='decimal'
  if(type==='link') input.inputMode='url'
  if(enter) input.enterKeyHint='next'
  box.append(input)
  const error=el('div','problem')
  error.setAttribute('role','status')
  const validate=()=>{
    const s=input.value
    const msg=type==='number' && parseNumber(s)===null ? 'Допиши число' :
      type==='link' && s.trim() && !webURL(s) ? 'Проверь адрес. Сохранится как текст' : ''
    if(msg) {
      error.textContent=msg
      input.setAttribute('aria-invalid','true')
      box.append(error)
    } else hide()
  }
  const hide=()=>{error.remove(); input.removeAttribute('aria-invalid')}
  if(type==='number'||type==='link') validators.set(input,validate)
  input.onfocus=()=>{ui.focus(key);validate();ui.ensureVisible()}
  input.onblur=()=>{
    // On Android the window itself may briefly lose focus as the IME is
    // dismissed. Only remove the message when the field has lost selection.
    if(document.activeElement!==input) hide()
  }
  input.onselect=()=>ui.selectionChanged()
  input.onbeforeinput=()=>ui.beforeInput(input)
  let value=text
  input.oninput=()=>{
    if(ui.locked) {input.value=value;return}
    if(type==='number'){
      const raw=input.value.replace(/−/g,'-').replace(/[^\d.,-]/g,'')
      if(/^-?\d*(?:[.,]\d*)?$/.test(raw)) {
        if(input.value!==raw) input.value=raw
      } else input.value=value
    }
    if(input.value!==value){
      value=input.value
      write(value)
    }
    if(input instanceof HTMLTextAreaElement) fieldHeight(input)
    validate()
    ui.ensureVisible()
  }
  if(enter) input.onkeydown=e=>{
    if(e.key==='Enter' && !e.shiftKey && !e.isComposing && !ui.locked){
      e.preventDefault()
      enter()
    }
  }
  // Some Android keyboards generate only beforeinput for the action key.
  if(enter) input.addEventListener('beforeinput',event=>{
    const e=event as InputEvent
    if(e.cancelable && !e.isComposing && !ui.locked && ['insertParagraph','insertLineBreak'].includes(e.inputType)){
      e.preventDefault()
      enter()
    }
  })
  return box
}

export function stars(ui:Ui,value:number,set:(n:number)=>void){
  const n=el('div','stars')
  n.setAttribute('role','group')
  n.setAttribute('aria-label','Оценка')
  for(let i=1;i<=5;i++){
    const star=button(i<=value?'★':'☆',i===value?'Снять оценку '+i:'Поставить '+i,()=>set(i===value?0:i),i<=value?'gold':'')
    star.disabled=ui.trash
    star.setAttribute('aria-pressed',String(i===value))
    n.append(star)
  }
  return n
}
export function tick(ui:Ui,value:boolean,label:string,toggle:()=>void){
  const n=button('',label,toggle,'tick')
  n.disabled=ui.trash
  n.setAttribute('role','checkbox')
  n.setAttribute('aria-checked',String(value))
  n.append(el('span','box',value?'✓':''))
  return n
}
export function link(ui:Ui,s:string) {
  const url=webURL(s)
  if(!url) return el('span','plain',s)
  let blocked=false, timer:number|undefined
  const stop=()=>window.clearTimeout(timer)
  const n=button('',url,()=>{if(!blocked) ui.open(url)},'external')
  n.setAttribute('role','link')
  n.append(el('span','',url.replace(/^https?:\/\//i,'').split(/[?#]/)[0]!),el('b','','↗'))
  n.oncontextmenu=e=>e.preventDefault()
  let x=0,y=0
  n.onpointerdown=e=>{
    x=e.clientX;y=e.clientY
    blocked=false
    stop()
    timer=window.setTimeout(()=>{blocked=true;ui.panel({kind:'actions',url})},500)
  }
  n.onpointermove=e=>{if(Math.hypot(e.clientX-x,e.clientY-y)>9){blocked=true;stop()}}
  n.onpointerup=stop
  n.onpointercancel=()=>{blocked=true;stop()}
  n.onkeydown=e=>{blocked=false;if(e.key==='ContextMenu') ui.panel({kind:'actions',url})}
  return n
}

// A drag is a single history entry created on valid pointerup. Pointercancel,
// leaving the list, losing capture or pressing Escape restores the original order.
export function grip(ui:Ui,label:string,axis:'x'|'y',targets:()=>HTMLElement[],move:(index:number)=>void,scroll?:HTMLElement){
  const handle=button('',label,()=>{},'grip')
  handle.append(el('span'))
  const horizontal=axis==='x'
  handle.onkeydown=e=>{
    const delta=e.key===(horizontal?'ArrowLeft':'ArrowUp')?-1:e.key===(horizontal?'ArrowRight':'ArrowDown')?1:0
    if(!delta||ui.locked) return
    const nodes=targets(), index=nodes.findIndex(n=>n.contains(handle))
    if(nodes[index+delta]) move(Number(nodes[index+delta]!.dataset.order))
    e.preventDefault()
  }
  handle.onpointerdown=e=>{
    if(ui.locked || !e.isPrimary || e.button!==0) return
    e.preventDefault()
    const {pointerId}=e
    handle.setPointerCapture(pointerId)
    let target:HTMLElement|undefined, frame=0, x=e.clientX, y=e.clientY
    const update=()=>{
      frame=requestAnimationFrame(update)
      if(horizontal && scroll) {
        const r=rect(scroll)
        scroll.scrollLeft+=x<r.left+22?-7:x>r.right-22?7:0
      } else if(!horizontal) {
        if(y<34) window.scrollBy(0,-8)
        if(y>innerHeight-34) window.scrollBy(0,8)
      }
      const node=targets().find(n=>{const r=rect(n);return r.left<=x&&r.right>=x&&r.top<=y&&r.bottom>=y})
      if(node===target) return
      target?.classList.remove('landing')
      target=node
      if(target&&!target.contains(handle)) target.classList.add('landing')
    }
    const cancel=()=>{
      cancelAnimationFrame(frame)
      handle.onpointerup=handle.onpointermove=handle.onpointercancel=handle.onlostpointercapture=null
      target?.classList.remove('landing')
      handle.classList.remove('dragging')
      if(handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
      ui.drag()
    }
    ui.drag(cancel)
    handle.classList.add('dragging')
    handle.onpointermove=e=>{x=e.clientX;y=e.clientY}
    handle.onlostpointercapture=handle.onpointercancel=cancel
    handle.onpointerup=e=>{
      x=e.clientX;y=e.clientY
      cancelAnimationFrame(frame)
      update()
      cancel()
      if(target&&!target.contains(handle)) move(Number(target.dataset.order))
    }
    update()
  }
  return handle
}
export function moved<T>(items:T[],from:number,to:number){
  const copy=items.slice()
  copy.splice(to,0,copy.splice(from,1)[0]!)
  return copy
}
export function settings(ui:Ui,list:ListBlock){
  const {checkboxes,numbered,details,dates,links,rating}=list
  ui.panel({kind:'list',options:{checkboxes,numbered,details,dates,links,rating}},list.id)
}

export function listBody(ui:Ui,list:ListBlock,current:()=>ListBlock){
  const box=el('div','list'), {id}=list
  if(!ui.editing && list.title.trim()) box.append(el('h3','listTitle',list.title))
  const items=el('div','items')
  const add=(index:number)=>{
    const it=item(), copy=current().items.slice()
    copy.splice(index,0,it)
    ui.replace({...current(),items:copy},'item'+it.id)
  }
  list.items.forEach((it,i)=>{
    const entry=mark(el('div','entry'),'item'+it.id)
    entry.dataset.order=String(i)
    const update=(fields:Partial<Item>,typing?:string)=>ui.change({kind:'item',id,item:it.id,fields},typing)
    const main=el('div','main')
    if(ui.editing && list.items.length>1) main.append(grip(ui,'Переместить пункт '+(i+1),'y',
      ()=>Array.from(items.children) as HTMLElement[],
      j=>ui.replace({...current(),items:moved(current().items,i,j)})))
    if(list.checkboxes){
      main.append(tick(ui,it.checked,'Отметка пункта '+(i+1),()=>update({checked:!it.checked})))
      main.classList.toggle('done',it.checked)
    } else main.append(el('div','marker',list.numbered?String(i+1)+'.':'•'))
    if(ui.editing) main.append(
      field(ui,'item'+it.id,it.text,'Пункт '+(i+1),text=>update({text},'item'+it.id),'text',()=>add(i+1),'Пункт'),
      button('×','Удалить пункт '+(i+1),()=>ui.replace({...current(),items:current().items.filter(item=>item.id!==it.id)},undefined,'Пункт удалён'),'remove')
    )
    else main.append(el('div','itemText',it.text))
    entry.append(main)
    const details=el('div','details')
    if(list.details && (ui.editing||it.detail.trim())) details.append(ui.editing?
      field(ui,'detail'+it.id,it.detail,'Описание',detail=>update({detail},'detail'+it.id)):el('div','detail',it.detail))
    if(list.links && (ui.editing||it.link.trim())) details.append(ui.editing?
      field(ui,'link'+it.id,it.link,'Ссылка',link=>update({link},'link'+it.id),'link'):link(ui,it.link))
    if(list.dates && (ui.editing||it.date)) details.append(ui.editing?
      field(ui,'date'+it.id,it.date,'Дата',date=>update({date}),'date'):el('div','date',dateText(it.date)))
    if(list.rating && (ui.editing||it.rating)) details.append(stars(ui,it.rating,rating=>update({rating})))
    if(details.childElementCount) entry.append(details)
    items.append(entry)
  })
  box.append(items)
  if(ui.editing) {
    const tools=el('div','tools')
    tools.append(button('＋  Добавить пункт','Добавить пункт',()=>add(list.items.length)),
      button('☷  Добавить поле','Добавить поле',()=>settings(ui,current())))
    box.append(tools)
  }
  return box
}

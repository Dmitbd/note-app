import type { Cell, Column, Row, TableBlock } from '../store/types.ts'
import { parseNumber } from '../store/value.ts'
import { changeColumn, id, row, types } from './model.ts'
import {
  button, dateText, el, field, fieldHeight, grip, link, mark, moved, rect, stars, tick, validateField,
  type Ui
} from './widgets.ts'

type Place = {row?:string; column?:string; y?:number; x?:number}
const scales=[50,60,75,85,100,115,130]
const width={text:162,link:192,number:112,date:148,rating:256,checkbox:104}
const manual={compact:110,normal:170,wide:260}
export function cellKey(row:string,col:string){return 'cell'+JSON.stringify([row,col])}

export function columnForm(ui:Ui,t:TableBlock,c?:Column) {
  const column:Column=c||{id:id(),name:'',type:'text',width:'auto'}
  const losses={...width}
  for(const type of Object.keys(types) as Column['type'][]) {
    losses[type]=c?changeColumn(t,{...column,type}).losses:0
  }
  ui.panel({kind:'column',column,last:t.columns.length===1,exists:!!c,losses},t.id,column.id)
}

export class Grid {
  root=el('div','grid')
  private sticky=el('div','sticky')
  private header=el('div','hscroll')
  private columns=el('div','columns')
  private scaleBar=el('div','scale')
  private scroller=el('div','hscroll body')
  private rows=el('div','rows')
  private zoom:number
  private visible=new Map<number,HTMLElement>()
  private heights:number[]=[]
  private lastWidth=0
  private scrollFrame=0
  private start=0
  private end=0
  private observer:ResizeObserver
  private get data(){return this.current()}
  private get pin(){return this.data.pinFirst&&this.data.columns.length>=2}
  private get virtual(){return this.data.rows.length>100}
  private get numberWidth(){return this.ui.editing?this.data.rows.length>1?96:48:0}
  private get pinnedHeight(){return this.sticky.classList.contains('unpinned')?0:rect(this.sticky).height}
  private fitHeader(){
    // Keep the 48dp touch targets intact even with an IME in landscape.
    // The title and zoom controls scroll away only if no cell fits below.
    this.sticky.classList.toggle('unpinned',rect(this.sticky).height+48+8>innerHeight)
  }

  constructor(private ui:Ui,private current:()=>TableBlock, initialZoom?:number) {
    this.zoom=initialZoom??(ui.editing?100:75)
    this.observer=new ResizeObserver(entries=>{
      for(const entry of entries){
        const index=Number((entry.target as HTMLElement).dataset.order)
        if(this.visible.get(index)===entry.target) this.heights[index]=rect(entry.target).height
      }
      this.scrolled()
    })
    this.root.setAttribute('role','table')
    this.root.dataset.grid=this.data.id
    this.columns.setAttribute('role','row')
    this.header.append(this.columns)
    this.sticky.append(this.scaleBar,this.header)
    this.scroller.append(this.rows)
    if(this.data.columns.length){
      this.root.append(this.sticky,this.scroller)
      if(ui.editing) {
        const tools=el('div','tools')
        tools.append(button('＋  Добавить строку','Добавить строку',()=>this.addRow()),
          button('＋  Столбец','Столбец',()=>columnForm(ui,this.data)))
        this.root.append(tools)
      }
    } else if(ui.editing) this.root.append(button('＋  Добавить столбец','Добавить столбец',()=>columnForm(ui,this.data),'firstCol'))
    this.header.onscroll=()=>{if(this.header.scrollLeft!==this.scroller.scrollLeft)this.scroller.scrollLeft=this.header.scrollLeft}
    this.scroller.onscroll=()=>{
      if(this.header.scrollLeft!==this.scroller.scrollLeft) this.header.scrollLeft=this.scroller.scrollLeft
      this.root.dispatchEvent(new CustomEvent('gridscroll',{bubbles:true}))
    }
    this.drawHead()
    window.addEventListener('scroll',this.scrolled,{passive:true})
    window.addEventListener('resize',this.resize)
  }
  private drawHead(){
    const t=this.data, ui=this.ui
    this.columns.textContent=''
    if(ui.editing) this.columns.append(el('div',this.pin?'num':'num fixed','№'))
    t.columns.forEach((c,i)=>{
      const head=el('div','head'+(!i&&this.pin?' fixed':''))
      head.setAttribute('role','columnheader')
      head.dataset.order=String(i)
      head.dataset.col=c.id
      if(ui.editing && t.columns.length>1) head.append(grip(ui,'Переместить столбец '+c.name,'x',
        ()=>Array.from(this.columns.querySelectorAll<HTMLElement>('.head')),
        j=>ui.replace({...this.data,columns:moved(this.data.columns,i,j)}),this.scroller))
      const name=(this.pin&&!i?'⌖ ':'')+c.name
      const title=ui.editing ? button(name,c.name,()=>columnForm(ui,this.data,c),'columnTitle') : el('div','columnTitle',name)
      head.append(title)
      this.columns.append(head)
    })
  }
  private reflow(){
    const t=this.data
    const scale=this.zoom/100
    const widthLimit=(this.root.clientWidth||innerWidth-58)
    this.lastWidth=widthLimit
    const sizes=t.columns.map((c,i)=>{
      const base=c.width==='auto'?width[c.type]:manual[c.width]
      const max=this.pin && !i ? Math.max(100,widthLimit-106):Infinity
      return Math.max(c.type==='date' && this.ui.editing?132:64,Math.min(max,Math.round(base*scale)))
    })
    this.root.style.setProperty('--cols',(this.numberWidth?this.numberWidth+'px ':'')+sizes.map(n=>n+'px').join(' '))
    this.root.style.setProperty('--w',this.numberWidth+sizes.reduce((a,b)=>a+b,0)+'px')
    this.root.style.setProperty('--font',Math.max(11,Math.round(15*scale))+'px')
    this.root.style.setProperty('--pad',Math.round(9*scale)+'px')
    this.columns.querySelectorAll('.head').forEach((head,i)=>head.classList.toggle('stack',sizes[i]!<138))
    const z=scales.indexOf(this.zoom), zoom=(to:number)=>{
      const place=this.place()
      this.zoom=to
      this.reflow()
      this.restore(place)
      this.ui.ensureVisible()
    }
    const less=button('−','Уменьшить',()=>zoom(scales[z-1]!))
    less.disabled=z===0
    const plus=button('+','Увеличить',()=>zoom(scales[z+1]!))
    plus.disabled=z===scales.length-1
    this.scaleBar.textContent=''
    this.scaleBar.append(less,button(this.zoom+'%','Вернуть масштаб 100%',()=>zoom(100)),plus)
    this.scaleBar.onmousedown=e=>e.preventDefault()
    this.fitHeader()
    this.heights=[]
    this.rows.querySelectorAll('textarea').forEach(fieldHeight)
    this.refresh()
  }
  private resize=()=>{
    if(this.lastWidth!==this.root.clientWidth) this.reflow()
    else this.fitHeader()
    this.scrolled()
  }
  mounted(){
    // Textareas need their real column widths for measuring wrapped values.
    // A disconnected element has scrollHeight=0, even for multiline content.
    this.reflow()
  }
  private makeCell(r:Row,c:Column,i:number,index:number) {
    const {ui}=this, value=r.values[c.id]??''
    const update=(value:Cell,typing?:string)=>ui.change({kind:'cell',id:this.data.id,row:r.id,col:c.id,value},typing)
    const cell=el('div','cell'+(!i&&this.pin?' fixed':''))
    cell.setAttribute('role','cell')
    cell.dataset.col=c.id
    const label=c.name+', строка '+(index+1)
    if(c.type==='checkbox') cell.append(tick(ui,!!value,label,()=>update(!value)))
    else if(c.type==='rating') cell.append(stars(ui,Number(value),v=>update(v||'')))
    else if(ui.editing){
      const key=cellKey(r.id,c.id)
      cell.append(field(ui,key,String(value),label,v=>update(v,key),c.type,undefined,''))
    }
    else if(c.type==='link' && value) cell.append(link(ui,String(value)))
    else cell.append(el('div','value',c.type==='date'?dateText(String(value)):c.type==='number'?String(value).replace('.',','):String(value)))
    return cell
  }
  private makeRow(index:number) {
    const {ui}=this, t=this.data,r=t.rows[index]!
    const entry=mark(el('div','tr'),'row'+r.id)
    entry.dataset.order=String(index)
    entry.setAttribute('role','row')
    if(ui.editing) {
      const num=el('div',this.pin?'num':'num fixed')
      if(t.rows.length>1) num.append(grip(ui,'Переместить строку '+(index+1),'y',
        ()=>Array.from(this.visible.values()), j=>ui.replace({...this.data,rows:moved(this.data.rows,index,j)})))
      num.append(button(String(index+1),'Строка '+(index+1),()=>{
        entry.classList.add('selected')
        ui.panel({kind:'row',number:index+1},t.id,r.id)
      }))
      entry.append(num)
    }
    t.columns.forEach((c,i)=>entry.append(this.makeCell(r,c,i,index)))
    return entry
  }
  private addRow(){
    const t=this.data,r=row(t.columns)
    this.ui.replace({...t,rows:[...t.rows,r]},cellKey(r.id,t.columns[0]!.id))
  }
  private height(i:number){return this.heights[i]??49}
  private sum(start:number,end:number) {
    let n=0
    for(let i=start;i<end;i++) n+=this.height(i)
    return n
  }
  private scrolled=()=>{
    if(!this.virtual || this.scrollFrame) return
    this.scrollFrame=requestAnimationFrame(()=>{this.scrollFrame=0;this.refresh()})
  }
  // Keep the focused and dragged row mounted even when the viewport moves.
  private refresh(at?:number){
    const count=this.data.rows.length
    if(!count) return
    let start=0,end=count
    if(this.virtual) {
      const top=-rect(this.scroller).top
      let i=0,y=0
      if(at!==undefined) i=at
      else while(i<count && y+this.height(i)<top) {y+=this.height(i);i++}
      start=Math.max(0,i-12)
      end=Math.min(count,i+Math.ceil(innerHeight/48)+14)
    }
    const keep=(i:number,n:HTMLElement)=>i>=start && i<end || n.contains(document.activeElement) || !!n.querySelector('.dragging')
    for(const [i,n] of this.visible) if(!keep(i,n)){
      this.observer.unobserve(n); n.remove(); this.visible.delete(i)
    }
    if(this.start===start && this.end===end && this.visible.size===end-start &&
      this.rows.childElementCount===end-start) return
    this.start=start;this.end=end
    const fresh:HTMLElement[]=[]
    for(let i=start;i<end;i++) if(!this.visible.has(i)){
      const n=this.makeRow(i)
      this.visible.set(i,n)
      fresh.push(n)
    }
    let previous=-1, cursor=this.rows.firstElementChild
    for(const i of Array.from(this.visible.keys()).sort((a,b)=>a-b)){
      const n=this.visible.get(i)!
      if(n!==cursor) this.rows.insertBefore(n,cursor)
      const space=this.sum(previous+1,i)
      if(space || n.style.marginTop) n.style.marginTop=space+'px'
      previous=i; cursor=n.nextElementSibling
    }
    this.rows.style.paddingBottom=this.sum(previous+1,count)+'px'
    if(fresh.length) {
      const inputs=fresh.flatMap(n=>Array.from(n.querySelectorAll('textarea')))
      // Batched reads avoid one layout per editable cell in a 1,000-row file.
      const heights=inputs.map(node=>node.scrollHeight)
      inputs.forEach((node,i)=>node.style.height=heights[i]!+2+'px')
      for(const n of fresh) this.observer.observe(n)
    }
  }
  place():Place {
    const left=rect(this.header).left
    const top=Math.max(0,rect(this.sticky).bottom)
    const p:Place={}
    const fixed=this.columns.querySelector('.fixed')
    const edge=fixed?rect(fixed).right:left
    if(this.scroller.scrollLeft>0){
      const first=Array.from(this.columns.querySelectorAll<HTMLElement>('.head:not(.fixed)')).find(n=>rect(n).right>edge+1)
      if(first){p.column=first.dataset.col;p.x=(rect(first).left-edge)/rect(first).width}
    }
    if(rect(this.scroller).top<=top+1 && rect(this.scroller).bottom>top && rect(this.sticky).top<2) {
      for(const [i,node] of this.visible) {
        const r=rect(node)
        if(r.top<=top+1 && r.bottom>top+1) {p.row=this.data.rows[i]?.id;p.y=(r.top-top)/r.height;break}
      }
    }
    return p
  }
  restore(place?:Place) {
    this.resize()
    if(!place) return
    if(place.column){
      const col=Array.from(this.columns.querySelectorAll<HTMLElement>('.head')).find(n=>n.dataset.col===place.column)
      const fixed=this.columns.querySelector('.fixed')
      if(col) {
        // The row controls disappear off the left edge when the first DATA
        // column is pinned. Its width, not its pre-scroll x, is the occlusion.
        const absolute=rect(col).left-rect(this.header).left+this.header.scrollLeft
        const x=absolute-(fixed?rect(fixed).width:0)-(place.x||0)*rect(col).width
        this.scroller.scrollLeft=this.header.scrollLeft=x
      }
    }
    if(place.row) {
      const i=this.data.rows.findIndex(r=>r.id===place.row)
      if(i>=0) {
        this.refresh(i)
        const target=this.visible.get(i)
        if(target) {
          const r=rect(target)
          window.scrollBy(0,r.top-this.pinnedHeight-(place.y||0)*r.height)
        }
      }
    }
  }
  get scale(){return this.zoom}
  reveal(key:string) {
    const i=this.data.rows.findIndex(r=>this.data.columns.some(c=>cellKey(r.id,c.id)===key))
    if(i<0) return false
    this.refresh(i)
    const n=this.visible.get(i)!
    const cell=Array.from(n.querySelectorAll<HTMLElement>('.cell')).find(c=>cellKey(this.data.rows[i]!.id,c.dataset.col!)===key)!
    this.expose(cell)
    const control=cell.querySelector<HTMLElement>('textarea,input,button')
    control?.focus({preventScroll:true})
    // Android may restore document.activeElement before WebView itself has
    // regained window focus. In this case focus() does not fire a focus event.
    if(control) validateField(control)
    if(control instanceof HTMLTextAreaElement) {
      const end=control.value.length
      control.setSelectionRange(end,end)
    }
    window.scrollBy(0,rect(n).top-Math.max(this.pinnedHeight,(innerHeight-rect(n).height)/2))
    this.ui.ensureVisible()
    return true
  }
  expose(cell:Element){
    if(cell.classList.contains('fixed')) return
    const left=rect(this.scroller).left
    const fixed=this.columns.querySelector('.fixed')
    const start=fixed?rect(fixed).right:left
    const end=rect(this.scroller).right
    const r=rect(cell)
    if(r.left<start) this.scroller.scrollLeft+=r.left-start
    else if(r.right>end) this.scroller.scrollLeft+=Math.min(r.left-start,r.right-end)
  }
  invalid(){
    const t=this.data
    for(const r of t.rows) for(const c of t.columns) {
      if(c.type==='number' && parseNumber(String(r.values[c.id]))===null) return this.reveal(cellKey(r.id,c.id))
    }
    return false
  }
  dispose(){
    window.removeEventListener('scroll',this.scrolled)
    window.removeEventListener('resize',this.resize)
    this.observer.disconnect()
    cancelAnimationFrame(this.scrollFrame)
  }
}

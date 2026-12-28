import {
  DOMParser as PMParser, DOMSerializer, Schema, type MarkSpec, type NodeSpec,
  type Node as Doc, type Mark, type ResolvedPos
} from 'prosemirror-model'
import { EditorState, Selection, TextSelection, type Command, type Transaction } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { baseKeymap, chainCommands, lift, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands'
import { liftListItem, splitListItem, wrapInList } from 'prosemirror-schema-list'
import { keymap } from 'prosemirror-keymap'
import { webURL, type Format, type LinkInfo } from './model.ts'

function block(tag:string, content='inline*'):NodeSpec {
  return {group:'block',content,parseDOM:[{tag}],toDOM:()=>[tag,0]}
}
function tagMark(tag:string, ...aliases:string[]):MarkSpec {
  return {parseDOM:[tag,...aliases].map(tag=>({tag})),toDOM:()=>[tag,0]}
}
function colorMark(style:string):MarkSpec {
  return {
    attrs:{value:{}},
    parseDOM:[{style,consuming:false,getAttrs:value=> /^(#[\da-f]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i.test(value) ? {value} : false}],
    toDOM:mark=>['span',{style:style+':'+mark.attrs.value},0]
  }
}
function weightMark(tag:string,style:string,alias:string):MarkSpec {
  return {
    attrs:{enabled:{default:true}},
    parseDOM:[{tag},{tag:alias},{style,consuming:false,getAttrs:value=>({enabled:!['normal','400'].includes(value)})}],
    toDOM:mark=>mark.attrs.enabled?[tag,0]:['span',{style:style+':normal'},0]
  }
}
export const schema=new Schema({
  nodes:{
    doc:{content:'block+'},
    paragraph:{...block('p'),parseDOM:[{tag:'p'},{tag:'div'}]},
    h1:block('h1'), h2:block('h2'), h3:block('h3'),
    quote:{...block('blockquote','block+'),defining:true},
    pre:{...block('pre','text*'),code:true,defining:true,marks:'',parseDOM:[{tag:'pre',preserveWhitespace:'full'}]},
    ul:block('ul','li+'), ol:block('ol','li+'),
    li:{content:'paragraph block*',defining:true,parseDOM:[{tag:'li'}],toDOM:()=>['li',0]},
    text:{group:'inline'},
    br:{inline:true,group:'inline',selectable:false,parseDOM:[{tag:'br'}],toDOM:()=>['br']}
  },
  marks:{
    link:{
      attrs:{href:{}}, inclusive:false,
      parseDOM:[{tag:'a[href]',getAttrs:node=>{
        const url=node.getAttribute('href') || ''
        return webURL(url) || /^mailto:/i.test(url) ? {href:url}:false
      }}],
      toDOM:mark=>webURL(mark.attrs.href)?['a',{href:mark.attrs.href},0]:['span',{'data-inert':mark.attrs.href},0]
    },
    bold:weightMark('strong','font-weight','b'), italic:weightMark('em','font-style','i'),
    underline:tagMark('u'), strike:tagMark('s','del','strike'), highlight:tagMark('mark'),
    code:{...tagMark('code'),code:true,inclusive:false},
    mono:{parseDOM:[{style:'font-family',getAttrs:value=>/mono/i.test(value)?{}:false}],toDOM:()=>['span',{style:'font-family:monospace'},0]},
    color:colorMark('color'), background:colorMark('background-color')
  }
})
const parser=PMParser.fromSchema(schema), serializer=DOMSerializer.fromSchema(schema)
function parse(html:string, sheet:boolean) {
  // Detached and inert. Only nodes/marks declared in the schema reach the document.
  const tpl=document.createElement('template')
  tpl.innerHTML=html.trim() || (sheet?'<h1></h1>':'<p></p>')
  tpl.content.querySelectorAll('p,h1,h2,h3,div').forEach(p=>{
    if(p.childNodes.length===1 && p.firstChild?.nodeName==='BR') p.firstChild.remove()
  })
  return parser.parse(tpl.content,{preserveWhitespace:true})
}
function serialize(doc:Doc) {
  const box=document.createElement('div')
  box.appendChild(serializer.serializeFragment(doc.content))
  box.querySelectorAll('[data-inert]').forEach(node=>{
    const a=document.createElement('a')
    a.setAttribute('href',node.getAttribute('data-inert')!)
    a.append(...Array.from(node.childNodes))
    node.replaceWith(a)
  })
  const text=doc.textBetween(0,doc.content.size,'\n','\n')
  return {html:box.innerHTML,text,title:text.split('\n').map(s=>s.trim()).find(Boolean)||'Без названия'}
}

function within(pos:ResolvedPos,name:string) {
  for(let i=pos.depth;i>0;i--) if(pos.node(i).type.name===name) return i
  return 0
}
function lineStyle(pos:ResolvedPos){
  for(const name of ['ol','ul','quote']) if(within(pos,name)) return name
  return pos.parent.type.name
}
function currentMarks(state:EditorState):readonly Mark[] {
  return state.storedMarks || state.selection.$from.marks()
}
function heading(pos:ResolvedPos) {return /^h[123]$/.test(pos.parent.type.name)}
function active(state:EditorState,name:string) {
  const {from,to,empty}=state.selection
  if(!empty){
    let enabled=false, explicit=false
    state.doc.nodesBetween(from,to,node=>{
      if(!node.isText)return
      const m=node.marks.find(mark=>mark.type.name===name)
      if(m) {explicit=true;enabled ||= m.attrs.enabled!==false}
    })
    if(explicit)return enabled
  }
  const explicit=currentMarks(state).find(m=>m.type.name===name)
  if(explicit) return explicit.attrs.enabled!==false
  return name==='bold' && heading(state.selection.$from)
}
function updateMarks(view:EditorView, name:string, attrs?:Record<string,unknown>, remove=false) {
  const {state}=view, {from,to,empty}=state.selection, mark=schema.marks[name]!
  const tr=state.tr
  if(empty) remove ? tr.removeStoredMark(mark) : tr.addStoredMark(mark.create(attrs))
  else {
    tr.removeMark(from,to,mark)
    if(!remove) tr.addMark(from,to,mark.create(attrs))
  }
  view.dispatch(tr)
}

function enterSpecial(state:EditorState,dispatch?: (tr:Transaction)=>void) {
  const {$from,empty}=state.selection
  if(!empty || $from.parentOffset!==$from.parent.content.size) return false
  if(within($from,'quote') && !$from.parentOffset) return lift(state,dispatch)
  if($from.parent.type===schema.nodes.pre){
    if($from.parentOffset && !$from.parent.textContent.endsWith('\n')) return false
    const tr=state.tr
    if($from.parentOffset) tr.delete($from.pos-1,$from.pos)
    const after=tr.mapping.map($from.after())
    tr.insert(after,schema.nodes.paragraph.create())
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc,after+1)).scrollIntoView())
    return true
  }
  if(heading($from)) {
    const tr=state.tr.split($from.pos,1,[{type:schema.nodes.paragraph}])
    dispatch?.(tr.setStoredMarks([]).scrollIntoView())
    return true
  }
  return false
}

// ProseMirror skips Android Chrome keydown for Enter. A native paragraph
// insertion inside a pre can then look like a literal newline in the DOM.
// Run the same special cases before that mutation, once and only when cancellable.
export function beforeParagraph(state:EditorState,dispatch:(tr:Transaction)=>void,event:InputEvent) {
  if(event.inputType!=='insertParagraph' || !event.cancelable || event.isComposing) return false
  return enterSpecial(state,tr=>{
    event.preventDefault()
    dispatch(tr)
  })
}
// A manual style change may need to remove a wrapper before applying another
// one. Assemble the steps first so neither history nor a draft ever observes
// that intermediate paragraph. Markdown prefix removal is a separate action.
export function styleTransaction(start:EditorState,name:string):Transaction|undefined {
  let state=start
  const tr=start.tr
  const command=(fn:Command)=>fn(state,next=>{
    for(const step of next.steps) tr.step(step)
    state=state.apply(next)
  })
  const previous=lineStyle(state.selection.$from)
  const list=previous==='ol'||previous==='ul'
  if(list && (name==='ol'||name==='ul') && name!==previous){
    const p=state.selection.$from
    return tr.setNodeMarkup(p.before(within(p,previous)),schema.nodes[name]!)
  }
  if(list) command(liftListItem(schema.nodes.li))
  else if(previous==='quote') command(lift)
  if(!(previous===name && (name==='quote'||list))) {
    if(name==='quote') command(wrapIn(schema.nodes.quote))
    else if(name==='ol'||name==='ul'){
      command(setBlockType(schema.nodes.paragraph))
      command(wrapInList(schema.nodes[name]))
    } else command(setBlockType(schema.nodes[name]!))
  }
  if(!tr.docChanged) return
  // The composed document is structurally equal to the intermediate state,
  // but a PM selection must point at this exact transaction's document.
  return tr.setSelection(Selection.fromJSON(tr.doc,state.selection.toJSON())).setStoredMarks(state.storedMarks)
}
function style(view:EditorView,name:string) {
  const tr=styleTransaction(view.state,name)
  if(tr) view.dispatch(tr)
}
export function proseAttributes(state:EditorState) {
  const prose=!state.selection.$from.parent.type.spec.code &&
    !currentMarks(state).some(m=>m.type===schema.marks.code||m.type===schema.marks.link)
  return {spellcheck:String(prose),autocorrect:prose?'on':'off',autocapitalize:prose?'sentences':'off'}
}

const prefix:Record<string,string>={'#':'h1','##':'h2','###':'h3','>':'quote','```':'pre','-':'ul','+':'ul','*':'ul','1.':'ol'}
const rules:[RegExp,string][]=[
  [/\*\*([^*\n]+)\*\*$/,'bold'], [/__([^_\n]+)__$/,'bold'],
  [/~~([^~\n]+)~~$/,'strike'], [/`([^`\n]+)`$/,'code'],
  [/\*([^*\n]+)\*$/,'italic'], [/_([^_\n]+)_$/,'italic'],
  [/\[([^\]\n]+)\]\(([^\s()]+)\)$/,'link']
]

// Run only at the end of real, completed input. Literal paste, replay and
// manual formatting bypass this path, including the first subsequent letter.
function markdown(view:EditorView) {
  const {state}=view, {$from,empty}=state.selection
  if(!empty || $from.parent.type.spec.code || currentMarks(state).some(m=>['link','code'].includes(m.type.name))) return
  const head=$from.parent.textBetween(0,$from.parentOffset,'','\n')
  if($from.parent.type===schema.nodes.paragraph && /^[#>\x60+*1.\-]{1,3}[ \u00a0]$/.test(head)) {
    const key=prefix[head.slice(0,-1)]
    if(key) {
      view.dispatch(state.tr.delete($from.start(),$from.pos))
      style(view,key)
    }
    return
  }
  for(const [re,type] of rules) {
    const match=re.exec(head)
    if(!match) continue
    const previous=head[match.index-1]
    if((match[0][0]==='*'||match[0][0]==='_') && previous===match[0][0]) continue
    const href=match[2] && webURL(match[2])
    if(type==='link' && !href) return
    const start=$from.pos-match[0].length, text=match[1]!
    if(['link','code'].some(m=>state.doc.rangeHasMark(start,$from.pos,schema.marks[m]!))) return
    const tr=state.tr.insertText(text,start,$from.pos)
    tr.addMark(start,start+text.length,schema.marks[type]!.create(href?{href}:undefined))
    tr.setStoredMarks(currentMarks(state))
    view.dispatch(tr)
    return
  }
}

function linkAt(state:EditorState) {
  const {selection,doc}=state
  let {from,to}=selection, url=''
  const {$from}=selection
  const node=[$from.nodeAfter,$from.nodeBefore].find(n=>n?.marks.some(m=>m.type===schema.marks.link))
  if(node) {
    const mark=node.marks.find(m=>m.type===schema.marks.link)!
    url=mark.attrs.href
    let start=$from.parentOffset, end=start
    while(start>0 && $from.parent.rangeHasMark(start-1,start,mark)) start--
    while(end<$from.parent.content.size && $from.parent.rangeHasMark(end,end+1,mark)) end++
    if($from.start()+end>=to) { from=$from.start()+start; to=$from.start()+end }
  }
  return {from,to,label:doc.textBetween(from,to,' '),url}
}
interface Options {
  id:string; sheet:boolean; editing:boolean; html:string
  change:(content:ReturnType<typeof serialize>,typing:boolean,before:[number,number])=>void
  activate:()=>void; ensureVisible:()=>void; link:()=>void
}
export class Rich {
  view:EditorView
  readonly options:Options
  private nativeInput=false
  private running=false
  private composing=false
  private dirtyComposition=false
  private disposed=false
  constructor(node:HTMLElement,options:Options) {
    this.options=options
    const state=EditorState.create({
      doc:parse(options.html,options.sheet),
      plugins:[keymap({
        Enter:chainCommands(enterSpecial,splitListItem(schema.nodes.li),baseKeymap.Enter!),
        'Mod-b':()=>this.runStyle('bold'),'Mod-i':()=>this.runStyle('italic'),
        'Mod-u':()=>this.runStyle('underline'),'Mod-k':()=>{options.link(); return true}
      }),keymap(baseKeymap)]
    })
    this.view=new EditorView(node,{
      state,editable:()=>options.editing,
      attributes:options.editing ? state=>({
        ...proseAttributes(state),role:'textbox','aria-multiline':'true','aria-label':options.sheet?'Текст заметки':'Текст блока'
      }) : {role:'document'},
      handleScrollToSelection:()=>{options.ensureVisible();return true},
      handleDOMEvents:{
        focus:()=>{ options.activate(); return false },
        compositionstart:()=>{this.composing=true; return false},
        compositionend:()=>{setTimeout(()=>this.finishComposition(),30); return false},
        beforeinput:(view,e)=>{
          this.nativeInput=/^(insertText|insertCompositionText|insertReplacementText)$/.test(e.inputType)
          return view.editable && beforeParagraph(view.state,view.dispatch,e)
        },
        input:(_,e)=>{
          // Some Android IMEs report the completed insertion without beforeinput.
          if(/^(insertText|insertCompositionText|insertReplacementText)$/.test((e as InputEvent).inputType))
            this.nativeInput=true
          return false
        },
        paste:(_,event)=>{
          event.preventDefault()
          const value=event.clipboardData?.getData('text/plain')
          if(value && options.editing && this.view.editable) this.paste(value)
          return true
        },
        drop:(_,event)=>{event.preventDefault();return true}
      },
      dispatchTransaction:tr=>this.dispatch(tr)
    })
    this.view.dom.classList.toggle('empty', !state.doc.textContent && state.doc.childCount===1)
  }
  private dispatch(tr:Transaction){
    const {view,options}=this
    if(this.disposed || tr.docChanged && !view.editable) return
    const before=this.cursor()
    const {state}=view.state.applyTransaction(tr)
    view.updateState(state)
    if(!tr.docChanged) return
    const input=this.nativeInput && !this.running
    this.nativeInput=false
    view.dom.classList.toggle('empty', !state.doc.textContent && state.doc.childCount===1)
    options.change(serialize(state.doc),input,before)
    if(input && (this.composing||view.composing)) this.dirtyComposition=true
    else if(input) this.shortcuts()
    options.ensureVisible()
  }
  private shortcuts(){
    this.running=true
    try {markdown(this.view)} finally {this.running=false}
  }
  finishComposition(){
    if(this.disposed || this.view.composing) return
    this.composing=false
    if(this.dirtyComposition){this.dirtyComposition=false; this.shortcuts()}
  }
  private paste(value:string){
    this.nativeInput=false
    const lines=value.replace(/\r\n?/g,'\n').split('\n'), tr=this.view.state.tr
    tr.deleteSelection()
    if(tr.selection.$from.parent.type.spec.code) tr.insertText(lines.join('\n'))
    else lines.forEach((s,i)=>{
      if(i) tr.split(tr.selection.from,1,[{type:schema.nodes.paragraph}])
      if(s) tr.insertText(s)
    })
    this.view.dispatch(tr.scrollIntoView())
  }
  format():Format {
    const state=this.view.state
    return {
      style:lineStyle(state.selection.$from),
      marks:Object.keys(schema.marks).filter(name=>active(state,name)),
      color:currentMarks(state).find(m=>m.type.name==='color')?.attrs.value||'',
      link:linkAt(state)
    }
  }
  runStyle(value:string){
    const view=this.view, {state}=view
    this.nativeInput=false
    if(['paragraph','h1','h2','h3','quote','pre','ul','ol'].includes(value)) style(view,value)
    else if(value==='bold'||value==='italic'){
      const enabled=!active(state,value)
      updateMarks(view,value,{enabled},enabled===(value==='bold' && heading(state.selection.$from)))
    } else if(value.startsWith('#')) updateMarks(view,'color',{value})
    else if(value==='default') updateMarks(view,'color',undefined,true)
    else if(value==='clear'){
      const {from,to,empty}=state.selection
      view.dispatch(empty ? state.tr.setStoredMarks([]) : state.tr.removeMark(from,to))
    } else if(schema.marks[value]) toggleMark(schema.marks[value]!)(state,view.dispatch)
    return true
  }
  applyLink(link:LinkInfo|null){
    const view=this.view, {state}=view
    const {from,to,label}=linkAt(state)
    const tr=state.tr.removeMark(from,to,schema.marks.link)
    if(link && webURL(link.url)) {
      const text=link.label||link.url
      if(text!==label) tr.insertText(text,from,to)
      tr.addMark(from,from+text.length,schema.marks.link.create({href:webURL(link.url)}))
      tr.setSelection(TextSelection.create(tr.doc,from+text.length))
    }
    view.dispatch(tr.scrollIntoView())
  }
  cursor():[number,number] {const s=this.view.state.selection; return [s.anchor,s.head]}
  focus(range?:[number,number]){
    if(range){
      const size=this.view.state.doc.content.size
      const pos=(n:number)=>this.view.state.doc.resolve(Math.min(size,Math.max(0,n)))
      this.view.dispatch(this.view.state.tr.setSelection(TextSelection.between(pos(range[0]),pos(range[1]))))
    }
    this.view.focus()
  }
  lock(locked:boolean){this.view.setProps({editable:()=>this.options.editing&&!locked})}
  destroy(){this.disposed=true;this.view.destroy()}
}

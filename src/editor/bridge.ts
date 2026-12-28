import type { Note } from '../store/types.ts'
import { update, type Action, type Initial, type Event, type Packet } from './model.ts'

export interface BridgeHost {
  send:(script:string)=>void
  init:()=>Initial
  onChange:(note:Note)=>void
  onCommit:(note:Note)=>boolean|Promise<boolean>
  onEvent:(data:Event)=>void
  onPosition:(p:string)=>void
  onError:()=>void
}

// One bridge per WebView. A new renderer always starts with the last complete
// accepted document. Requests are numbered independently in each direction.
export class Bridge {
  private session=''
  private rx=0
  private tx=0
  private chunk=''
  private recovering=false
  private stopped=false
  private pending?:{request:number;resolve:(note:Note)=>void;reject:()=>void;timer:ReturnType<typeof setTimeout>}
  private note:Note
  private readonly host:BridgeHost
  constructor(host:BridgeHost,note:Note){this.host=host;this.note=note}
  get latest(){return this.note}
  get ready(){return !!this.session}
  private transmit(data:Action|Initial){
    if(this.stopped || !this.session) return 0
    const seq=++this.tx, max=64000
    const raw=JSON.stringify({session:this.session,seq,data})
    for(let i=0;i<raw.length;i+=max){
      const part=JSON.stringify(raw.slice(i,i+max)).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029')
      this.host.send('window.deliver('+part+','+(i+max>=raw.length)+');true;')
    }
    return seq
  }
  send(data:Action){this.transmit(data)}
  private cancel(){
    const job=this.pending
    if(!job)return
    this.pending=undefined
    clearTimeout(job.timer)
    job.reject()
  }
  flush():Promise<Note> {
    return new Promise((resolve,reject)=>{
      if(this.stopped || this.pending){reject(Error('Редактор недоступен'));return}
      const request=this.transmit({type:'flush'})
      this.pending={request,resolve,reject:()=>reject(Error('Нет ответа редактора')),timer:setTimeout(()=>this.cancel(),8000)}
    })
  }
  dispose(){
    this.stopped=true
    this.cancel()
    this.chunk=''
  }
  accept(text:string){
    if(this.stopped) return
    if(text[0]==='s') this.chunk=''
    this.chunk+=text.slice(2)
    if(text[1]!=='e') return
    const raw=this.chunk
    this.chunk=''
    try {
      const packet=JSON.parse(raw) as Packet<Event>
      const {seq,session,data}=packet
      if(!Number.isSafeInteger(seq) || seq<=this.rx || !session || typeof session!=='string') return
      if(data.type==='ready'){
        if(this.session) return
        this.session=session
        this.rx=seq
        this.transmit({...this.host.init(),note:this.note})
        if(this.pending) this.pending.request=this.transmit({type:'flush'})
        this.host.onEvent(data)
        return
      }
      if(session!==this.session)return
      if(seq!==this.rx+1 && data.type!=='snapshot')this.recover()
      this.rx=seq
      if(!this.recovering || data.type==='snapshot') this.handle(data)
    } catch {this.recover();this.host.onError()}
  }
  private recover(){
    if(!this.recovering){
      if(this.host.init().mode!=='edit'){
        this.send({type:'ack',ok:false})
        return
      }
      this.recovering=true
      this.send({type:'snapshot'})
    }
  }
  private async commit(patch:Extract<Event,{type:'commit'}>['patch']){
    try {
      const next=update(this.note,patch,true)
      const ok=await this.host.onCommit(next)
      if(ok)this.note=next
      this.send({type:'ack',ok})
    } catch {
      this.send({type:'ack',ok:false})
      this.host.onError()
    }
  }
  private handle(data:Event){
    const mode=this.host.init().mode
    switch(data.type) {
      case 'snapshot':{
        if(data.request!==undefined && data.request!==this.pending?.request)return
        this.recovering=false
        if(mode!=='edit' || this.note.id!==data.note.id || this.note.mode!==data.note.mode)return
        this.note=data.note
        if(data.position)this.host.onPosition(data.position)
        this.host.onChange(this.note)
        if(this.pending && this.pending.request===data.request) {
          const job=this.pending
          this.pending=undefined
          clearTimeout(job.timer)
          job.resolve(this.note)
        }
        break
      }
      case 'patch':
        if(mode!=='edit')return
        this.note=update(this.note,data.patch)
        this.host.onChange(this.note)
        break
      case 'commit':if(mode==='view')void this.commit(data.patch);break
      case 'position':this.host.onPosition(data.position);break
      default:this.host.onEvent(data)
    }
  }
}

import {forwardRef,useEffect,useImperativeHandle,useRef,useState} from 'react'
import { ActivityIndicator, Linking, Pressable, Text, View, useWindowDimensions } from 'react-native'
import { WebView } from 'react-native-webview'
import { requireNativeModule } from 'expo'
import type { Note } from '../store/types'
import { Button, color, s } from '../ui/kit'
import { source } from './bundle.generated'
import { webURL, type Action, type Mode, type Panel, type Status } from './model'
import { Bridge } from './bridge'
import { Panels } from './Panels'

const debuggable=requireNativeModule<{debug:boolean}>('TransferFiles').debug===true

export interface EditorHandle {
  flush:()=>Promise<Note>
  move:(folderId:string|null)=>void
  focusError:()=>void
  resume:()=>void
}
export interface EditorProps {
  note:Note
  mode:Mode
  onChange:(note:Note)=>void
  onCommit:(note:Note)=>boolean|Promise<boolean>
  toast:(msg:string)=>void
  locked?:boolean
  autoFocus?:boolean
  position?:string
  onPosition?:(position:string)=>void
  onBarHeight?:(height:number)=>void
}
async function openLink(raw:string){
  const url=webURL(raw)
  if(!url)return false
  try {await Linking.openURL(url);return true} catch {return false}
}
function Tool({text,label,press,disabled,expanded}:{text:string;label:string;press:()=>void;disabled:boolean;expanded?:boolean}){
  return <Pressable onPress={press} accessibilityRole="button" accessibilityLabel={label}
      disabled={disabled} accessibilityState={{disabled,expanded}}
      style={({pressed})=>({width:48,height:48,borderRadius:8,backgroundColor:pressed||expanded?color.chosen:color.canvas,alignItems:'center',justifyContent:'center'})}>
    <Text style={{fontWeight:'500',fontSize:text==='Аа'?16:24,color:color.ink,opacity:disabled?.38:1}}>{text}</Text>
  </Pressable>
}

export const NoteEditor=forwardRef<EditorHandle,EditorProps>(function NoteEditor(props,ref){
  const latest=useRef(props)
  latest.current=props
  const web=useRef<WebView<{}>>(null)
  const [generation,reload]=useState(0)
  const [panel,setPanel]=useState<Panel|null>(null)
  const [status,setStatus]=useState<Status>({undo:false,redo:false,rich:props.note.mode==='sheet'})
  const [ready,setReady]=useState(false)
  const [flushing,setFlushing]=useState(false)
  const {fontScale}=useWindowDimensions()
  const position=useRef(props.position)
  // The host updates the header only when the title changes. Its last rendered
  // props can therefore be older than the final accepted WebView transaction.
  const recovered=useRef(props.note)
  const bridgeRef=useRef<Bridge|null>(null)
  const locked=!!props.locked
  if(!bridgeRef.current) bridgeRef.current=new Bridge({
    send:script=>web.current?.injectJavaScript(script),
    init:()=>({type:'init',mode:latest.current.mode,note:latest.current.note,locked:latest.current.locked,
      autoFocus:latest.current.autoFocus&&generation===0,position:position.current}),
    onChange:note=>latest.current.onChange(note),
    onCommit:note=>latest.current.onCommit(note),
    onError:()=>latest.current.toast('Не удалось применить действие. Повтори попытку.'),
    onPosition:p=>{position.current=p;latest.current.onPosition?.(p)},
    onEvent:data=>{
      if(data.type==='ready'){
        if(latest.current.autoFocus) web.current?.requestFocus()
      } else if(data.type==='open') {
        void openLink(data.url).then(ok=>{if(!ok)latest.current.toast('Не удалось открыть ссылку')})
      } else if(data.type==='panel') setPanel(data.panel)
      else if(data.type==='status') {setStatus(data.status);setReady(true)}
      else if(data.type==='toast') latest.current.toast(data.text)
    }
  },recovered.current)
  const bridge=bridgeRef.current
  useEffect(()=>()=>bridge.dispose(),[bridge])
  useEffect(()=>{
    if(locked)setPanel(null)
    bridge.send({type:'locked',value:locked})
  },[locked,bridge])
  useImperativeHandle(ref,()=>({
    flush:async()=>{
      setFlushing(true)
      try{return await bridge.flush()} finally{setFlushing(false)}
    },
    move:folderId=>bridge.send({type:'move',folderId}),
    focusError:()=>bridge.send({type:'focusError'}),
    resume:()=>bridge.send({type:'resume'})
  }),[bridge])
  const send=(a:Action)=>{
    setPanel(null)
    bridge.send(a)
  }
  const restart=()=>{
    recovered.current=bridge.latest
    bridge.dispose()
    bridgeRef.current=null
    setPanel(null);setReady(false)
    reload(n=>n+1)
    props.toast('Открываю последнюю полученную версию. История отмены очищена.')
  }
  const disabled=!ready||locked||flushing
  return <View style={s.flex} pointerEvents={flushing?'none':'auto'}>
    <WebView<{}> ref={web} key={generation} style={{flex:1,backgroundColor:color.paper}}
      source={source} originWhitelist={['*']} onShouldStartLoadWithRequest={()=>false}
      allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
      mixedContentMode="never" cacheEnabled={false} domStorageEnabled={false} geolocationEnabled={false}
      setSupportMultipleWindows={false} javaScriptCanOpenWindowsAutomatically={false} thirdPartyCookiesEnabled={false}
      saveFormDataDisabled textZoom={Math.round(100*fontScale)} forceDarkOn={false} setBuiltInZoomControls={false}
      onMessage={e=>bridge.accept(e.nativeEvent.data)}
      webviewDebuggingEnabled={debuggable}
      onRenderProcessGone={restart}
      onError={()=>props.toast('Не удалось открыть заметку. Вернись и повтори попытку.')}/>
    {!ready&&<ActivityIndicator pointerEvents="none" style={{position:'absolute',top:'36%',alignSelf:'center'}}
      color={color.accent} accessibilityLabel="Открываю заметку"/>}
    {props.mode==='edit'&&<View onLayout={e=>props.onBarHeight?.(e.nativeEvent.layout.height)}
      style={[s.row,{paddingHorizontal:12,paddingVertical:8,gap:4,borderTopWidth:1,borderTopColor:color.line}]}>
      {status.rich&&<Tool text="Аа" label="Форматирование" expanded={panel?.kind==='format'} disabled={disabled} press={()=>send({type:'format'})}/>}
      <Tool text="↶" label="Отменить ввод" disabled={disabled||!status.undo} press={()=>send({type:'undo'})}/>
      <Tool text="↷" label="Повторить ввод" disabled={disabled||!status.redo} press={()=>send({type:'redo'})}/>
      {props.note.mode==='builder'&&<Button kind="main" style={{flex:1,paddingHorizontal:4}} icon="plus" text="Добавить блок"
        disabled={disabled} onPress={()=>send({type:'picker'})}/>}
    </View>}
    {panel&&<Panels key={panel.kind} panel={panel} send={send} setPanel={setPanel} open={openLink} toast={props.toast}/>}
  </View>
})

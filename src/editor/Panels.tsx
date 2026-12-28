import React,{useRef,useState,type ReactNode} from 'react'
import { Keyboard, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'
import { Button, color, Icon, s } from '../ui/kit'
import type { Color, ColumnType, Width } from '../store/types'
import { backgrounds, blockTypes, types, webURL, type Action, type Format, type Panel } from './model'

type Props={panel:Panel; send:(action:Action)=>void; setPanel:(panel:Panel)=>void; toast:(s:string)=>void; open:(url:string)=>Promise<boolean>}
type Specific<K extends Panel['kind']> = Props & {panel:Extract<Panel,{kind:K}>}

function Sheet({title,close,children,footer,center=false,scroll,onHeight,bottomLimit}:{
  title:string;close:()=>void;children:ReactNode;footer?:ReactNode;center?:boolean;scroll?:React.Ref<React.ComponentRef<typeof ScrollView>>
  onHeight?:(height:number)=>void;bottomLimit?:number
}){
  // Android renders Modal in a separate edge-to-edge window. Measure this
  // window's insets and keyboard, independently of the editor underneath it.
  return <Modal transparent animationType="none" onRequestClose={close}>
    <SafeAreaProvider style={{backgroundColor:s.veil.backgroundColor}}>
      <SafeAreaView style={s.flex}>
        <KeyboardAvoidingView behavior="height" style={s.flex}>
          <View style={s.flex} onLayout={e=>onHeight?.(e.nativeEvent.layout.height)}>
            <Pressable onPress={close} accessible={false} style={StyleSheet.absoluteFill}/>
            <View pointerEvents="box-none" style={{height:'100%',maxHeight:bottomLimit,justifyContent:center?'center':'flex-end'}}>
              <View accessibilityViewIsModal onAccessibilityEscape={close} style={[s.sheet,!center&&s.panel,{gap:8,paddingTop:10,paddingBottom:16}]}>
                <View style={s.row}>
                  <Text style={[s.heading,s.flex]} accessibilityRole="header">{title}</Text>
                  <Button icon="close" label="Закрыть" onPress={close}/>
                </View>
                <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{flexShrink:1,flexGrow:0}}
                  contentContainerStyle={{padding:2,gap:8}}>
                  {children}
                </ScrollView>
                {footer}
              </View>
            </View>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  </Modal>
}

function Choices<T extends string>({label,choices,value,set}:{
  label:string;choices:Record<T,string>;value:T;set:(v:T)=>void
}){
  const [expanded,expand]=useState(false)
  return <>
    <Text style={s.label}>{label}</Text>
    <Pressable onPress={()=>{Keyboard.dismiss();expand(!expanded)}} accessibilityRole="button"
      accessibilityState={{expanded}} style={[s.row,s.input,expanded&&{borderColor:color.focus}]}>
      <Text style={[s.body,s.flex]}>{choices[value]}</Text><Icon name="down"/>
    </Pressable>
    {expanded&&<View style={s.box}>{(Object.keys(choices) as T[]).map(k=>
      <Pressable key={k} accessibilityRole="radio" accessibilityState={{checked:value===k}}
        onPress={()=>{set(k);expand(false)}} style={({pressed})=>[s.row,{paddingHorizontal:12,minHeight:48,
          backgroundColor:pressed||k===value?color.chosen:color.paper}]}>
        <Text style={[s.body,s.flex]}>{choices[k]}</Text>{value===k&&<Icon name="check"/>}
      </Pressable>
    )}</View>}
  </>
}
function ColumnForm({panel,send}:Specific<'column'>){
  const [col,set]=useState(panel.column)
  const [confirm,ask]=useState<'delete'|'clear'|null>(null)
  const sheetHeight=useRef(0)
  const [confirmBottom,setConfirmBottom]=useState<number>()
  const [error,warn]=useState(false)
  const field=useRef<React.ComponentRef<typeof TextInput>>(null), scroll=useRef<React.ComponentRef<typeof ScrollView>>(null)
  const [focused,focus]=useState(false)
  const name=col.name.trim(), losses=panel.losses[col.type]
  const apply=()=>{
    if(!name){
      warn(true)
      scroll.current?.scrollTo({y:0})
      field.current?.focus()
      return
    }
    if(!confirm && losses){
      // The IME can disappear between presses. Keep the confirmation above
      // the former Apply target, with Cancel taking that target's place.
      setConfirmBottom(sheetHeight.current||undefined)
      Keyboard.dismiss()
      ask('clear')
      return
    }
    Keyboard.dismiss()
    send({type:'column',column:{...col,name}})
  }
  const cancel=()=>ask(null)
  const widths:Record<Width,string>={auto:'По типу данных',compact:'Узкий',normal:'Средний',wide:'Широкий'}
  return <>
    <Sheet scroll={scroll} onHeight={height=>sheetHeight.current=height}
      title={panel.exists?'Настройки столбца':'Новый столбец'} close={()=>send({type:'resume'})}
      footer={<Button text={panel.exists?'Применить':'Добавить столбец'} kind="main" onPress={apply}/>}>
      <Text style={s.label}>Название</Text>
      <TextInput value={col.name} accessibilityLabel="Название" ref={field} onFocus={()=>focus(true)} onBlur={()=>focus(false)}
        onChangeText={v=>{warn(false);set({...col,name:v})}} returnKeyType="done" autoCorrect spellCheck
        autoFocus={!panel.exists} style={[s.input,focused&&{borderColor:color.focus},error&&{borderColor:color.danger}]}/>
      {error&&<Text accessibilityLiveRegion="polite" style={s.error}>Введи название столбца</Text>}
      <Choices<ColumnType> label="Тип данных" value={col.type} choices={types} set={type=>set({...col,type})}/>
      {panel.exists&&<>
        <Choices<Width> label="Ширина" value={col.width} choices={widths} set={width=>set({...col,width})}/>
        <Button text="Удалить столбец" icon="trash" kind="danger" onPress={()=>{Keyboard.dismiss();ask('delete')}}/>
      </>}
    </Sheet>
    {confirm&&<Sheet bottomLimit={confirm==='clear'?confirmBottom:undefined}
      title={confirm==='clear'?'Очистить ячейки?':'Удалить столбец?'} close={cancel}
      footer={<View style={s.gap}>
        <Button kind="delete" text={confirm==='clear'?'Очистить':'Удалить'}
          onPress={()=>confirm==='clear'?apply():send({type:'deleteColumn'})}/>
        <Button text="Отмена" onPress={cancel}/>
      </View>}>
      <Text style={s.body}>{confirm==='clear'?
        'В столбце «'+name+'» есть значения, которые нельзя преобразовать. Будет очищено ячеек — '+losses+'.':
        'Столбец «'+panel.column.name+'» будет удалён со всеми значениями.'+(panel.last?' Таблица станет пустой.':'')}</Text>
    </Sheet>}
  </>
}
function LinkForm({panel,send}:Specific<'link'>){
  const [label,setLabel]=useState(panel.link.label)
  const [url,setUrl]=useState(panel.link.url)
  const [error,warn]=useState(false)
  const input=useRef<React.ComponentRef<typeof TextInput>>(null)
  const scroll=useRef<React.ComponentRef<typeof ScrollView>>(null)
  const apply=()=>{
    const clean=webURL(url)
    if(!clean) {
      warn(true)
      input.current?.focus()
      requestAnimationFrame(()=>scroll.current?.scrollToEnd())
      return
    }
    send({type:'link',link:{label:label.trim()||clean,url:clean}})
  }
  return <Sheet title="Ссылка" scroll={scroll} close={()=>send({type:'resume'})}
    footer={<Button text="Применить" kind="main" onPress={apply}/>}>
    <Text style={s.label}>Текст</Text>
    <TextInput accessibilityLabel="Текст" autoCorrect spellCheck value={label} onChangeText={setLabel} style={s.input}/>
    <Text style={s.label}>Адрес</Text>
    <TextInput autoFocus accessibilityLabel="Адрес" ref={input} value={url} onChangeText={s=>{setUrl(s);warn(false)}}
      autoCorrect={false} spellCheck={false} autoCapitalize="none" keyboardType="url" returnKeyType="done" onSubmitEditing={apply}
      style={[s.input,error&&{borderColor:color.danger}]}/>
    {error&&<Text accessibilityLiveRegion="polite" style={s.error}>Укажи адрес сайта без пробелов, логина и пароля</Text>}
    {!!panel.link.url&&<Button text="Убрать ссылку" kind="danger" onPress={()=>send({type:'link',link:null})}/>}
  </Sheet>
}
function ListForm({panel,send}:Specific<'list'>){
  const [options,set]=useState(panel.options)
  const active=options.checkboxes?2:options.numbered?1:0
  const fields={details:'Описание',links:'Ссылка',dates:'Дата',rating:'Оценка звёздами'}
  const {width,fontScale}=useWindowDimensions()
  const stack=width/fontScale<352
  return <Sheet title="Настройки списка" close={()=>send({type:'resume'})}
    footer={<Button kind="main" text="Применить" onPress={()=>send({type:'list',options})}/>}>
    <Text style={s.label}>Вид списка</Text>
    <View style={{flexDirection:stack?'column':'row',gap:6}}>
      {['Маркеры','Номера','Чекбоксы'].map((name,i)=>
        <Pressable key={name} onPress={()=>set({...options,checkboxes:i===2,numbered:i===1})}
          accessibilityRole="radio" accessibilityState={{checked:active===i}} accessibilityLabel={name}
          style={({pressed})=>[s.box,!stack&&s.flex,{alignItems:'center',justifyContent:'center',gap:6,minHeight:stack?48:64,
            flexDirection:stack?'row':'column',borderColor:active===i?color.accent:color.line,
            backgroundColor:active===i||pressed?color.chosen:color.paper}]}>
          <Text style={{fontWeight:'700',fontSize:17,color:color.accent}}>{['•  ━','1.  ━','☑  ━'][i]}</Text>
          <Text style={{fontSize:14,color:color.ink}}>{name}</Text>
        </Pressable>
      )}
    </View>
    <Text style={[s.label,{marginTop:8}]}>Поля пункта</Text>
    {(Object.keys(fields) as (keyof typeof fields)[]).map(k=>
      <Check key={k} label={fields[k]} checked={options[k]} press={()=>set({...options,[k]:!options[k]})}/>
    )}
  </Sheet>
}
function Check({checked,label,press}:{checked:boolean;label:string;press:()=>void}){
  return <Pressable onPress={press} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{checked}}
    style={({pressed})=>[s.row,{minHeight:48,borderRadius:8,backgroundColor:pressed?color.chosen:color.paper}]}>
    <View style={{width:48,alignItems:'center'}}>
      <View style={{width:20,height:20,borderWidth:1,borderRadius:5,alignItems:'center',justifyContent:'center',borderColor:color.accent,backgroundColor:checked?color.accent:color.paper}}>
        {checked&&<Icon name="check" size={16} tint="#fff"/>}
      </View>
    </View>
    <Text style={[s.body,s.flex]}>{label}</Text>
  </Pressable>
}
function Swatches({values,active,select}:{values:Record<string,[string,string]>;active:string;select:(v:string)=>void}){
  return <View style={{flexDirection:'row',flexWrap:'wrap',gap:4}}>
    {Object.entries(values).map(([v,[name,fill]])=>
      <Pressable key={v} onPress={()=>select(v)} accessibilityRole="radio" accessibilityState={{checked:v===active}}
        accessibilityLabel={name} style={({pressed})=>({width:48,height:48,alignItems:'center',justifyContent:'center',borderRadius:8,
          backgroundColor:pressed?color.chosen:color.paper})}>
        <View style={{width:30,height:30,borderRadius:15,borderWidth:1,borderColor:color.line,backgroundColor:fill,
          outlineWidth:v===active?2:0,outlineOffset:3,outlineColor:color.accent,alignItems:'center',justifyContent:'center'}}>
          {v===active&&<Icon name="check" size={18} tint={v.startsWith('#')?'white':color.accent}/>}
        </View>
      </Pressable>
    )}
  </View>
}
const lines={paragraph:'Абзац',h1:'H1',h2:'H2',h3:'H3',quote:'Цитата',pre:'Блок кода'}
const marks={bold:'Жирный',italic:'Курсив',underline:'Подчёркнутый',strike:'Зачёркнутый',highlight:'Маркер',code:'Встроенный код',link:'Ссылка',clear:'Очистить оформление'}
const lists={ul:'С маркерами',ol:'С номерами'}
const aligns={left:'Слева',center:'По центру',right:'Справа'}
const colors:Record<string,[string,string]>={default:['Авто','#fff'],'#4b6a51':['Зелёный','#4b6a51'],'#a63626':['Красный','#a63626'],
  '#38688f':['Синий','#38688f'],'#8b5096':['Фиолетовый','#8b5096'],'#945a17':['Охра','#945a17']}
function FormatTools({state,select}:{state:Format;select:(v:string)=>void}){
  function choices(entries:Record<string,string>) {
    return <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
      {Object.entries(entries).map(([key,title])=>{
        const chosen=state.style===key||state.marks.includes(key)||state.align===key
        return <Pressable key={key} accessibilityRole="button" accessibilityState={{selected:chosen}}
          accessibilityLabel={title} onPress={()=>select(key)}
          style={({pressed})=>[s.action,s.box,{paddingHorizontal:12,backgroundColor:chosen||pressed?color.chosen:color.paper,
            borderColor:chosen?color.accent:color.line}]}>
          <Text style={{fontSize:14,color:color.ink,fontWeight:key==='bold'?'700':'400',fontStyle:key==='italic'?'italic':'normal',
            textDecorationLine:key==='underline'?'underline':key==='strike'?'line-through':'none'}}>{title}</Text>
        </Pressable>
      })}
    </View>
  }
  return <>
    <Text style={s.label}>{state.align?'Стиль абзаца':'Стиль строки'}</Text>
    {choices(lines)}
    {choices(lists)}
    <Text style={s.label}>Оформление</Text>
    {choices(marks)}
    <Text style={s.label}>Цвет текста</Text>
    <Swatches values={colors} active={state.color||'default'} select={select}/>
    {state.align&&<><Text style={s.label}>Выравнивание блока</Text>{choices(aligns)}</>}
  </>
}
export function Panels(props:Props){
  const {panel:p,send,toast,open,setPanel}=props
  const [error,warn]=useState('')
  const close=()=>send({type:'resume'})
  switch(p.kind){
    case 'column':return <ColumnForm {...props} panel={p}/>
    case 'list':return <ListForm {...props} panel={p}/>
    case 'link':return <LinkForm {...props} panel={p}/>
    case 'format':return <Sheet title="Форматирование" close={close}>
      <FormatTools state={p.state} select={value=>value==='link'?setPanel({kind:'link',link:p.state.link}):send({type:'style',value})}/>
    </Sheet>
    case 'actions':return <Sheet title="Ссылка" close={close}>
      <Text selectable style={s.body}>{p.url}</Text>
      {!!error&&<Text accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
      <Button kind="row" icon="copy" text="Скопировать" onPress={async()=>{
        try {
          if(!await Clipboard.setStringAsync(p.url))throw Error()
          close();toast('Адрес скопирован')
        } catch {warn('Не удалось скопировать адрес. Выдели его и скопируй вручную.')}
      }}/>
      <Button kind="main" text="Открыть" onPress={async()=>{if(await open(p.url)) close();else warn('Не удалось открыть ссылку')}}/>
    </Sheet>
    case 'add':return <Sheet title="Добавить блок" close={close} center>
      {(['text','list','table'] as const).map((block,i)=>
        <Pressable key={block} accessibilityRole="button" accessibilityLabel={blockTypes[block]}
          onPress={()=>send({type:'add',block})} style={({pressed})=>[s.row,s.box,{minHeight:70,padding:12,gap:12,backgroundColor:pressed?color.chosen:color.paper}]}>
          <View style={{width:36,height:36,borderRadius:8,alignItems:'center',justifyContent:'center',
            backgroundColor:['#e4f0e2','#f1edf9','#e2eff7'][i]}}>
            <Text style={{fontSize:20,color:['#4b6a51','#7b61a0','#38688f'][i]}}>{['T','☷','▦'][i]}</Text>
          </View>
          <View style={s.flex}><Text style={s.name}>{blockTypes[block]}</Text>
            <Text style={s.label}>{['Абзац или заголовок','Пункты, отметки и оценки','Строки и столбцы'][i]}</Text>
          </View>
        </Pressable>
      )}
    </Sheet>
    case 'block':return <Sheet title={blockTypes[p.type]} close={close}>
      <Text style={s.label}>Фон блока · {backgrounds[p.color][0]}</Text>
      <Swatches values={backgrounds} active={p.color} select={value=>send({type:'color',value:value as Color})}/>
      {p.type==='list'&&<Button kind="row" text="Настройки списка" onPress={()=>send({type:'settings'})}/>}
      {p.pin!==null&&<Check label="Закрепить первый столбец" checked={p.pin} press={()=>send({type:'pin'})}/>}
      {p.checked&&<Button kind="row" text="Снять все отметки" onPress={()=>send({type:'reset'})}/>}
      <Button kind="row" icon="copy" text="Копировать блок" onPress={()=>send({type:'copy'})}/>
      <Button kind="danger" style={{justifyContent:'flex-start'}} icon="trash" text="Удалить блок" onPress={()=>send({type:'delete'})}/>
    </Sheet>
    case 'row':return <Sheet title={'Строка '+p.number} close={close}>
      {(['add','copy','clear','delete'] as const).map((value,i)=>
        <Button key={value} kind={value==='delete'?'danger':'row'} style={{justifyContent:'flex-start'}}
          text={['Добавить строку ниже','Дублировать строку','Очистить строку','Удалить строку'][i]}
          onPress={()=>send({type:'row',value})}/>
      )}
    </Sheet>
  }
}

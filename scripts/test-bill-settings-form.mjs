import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'
let slots=[],cursor=0,effects=[],changed=false
const hooks={
  useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],(v)=>{const next=typeof v==='function'?v(slots[i]):v;if(!Object.is(next,slots[i])){slots[i]=next;changed=true}}]},
  useEffect(effect,deps){const i=cursor++;if(!slots[i]||deps.some((v,j)=>!Object.is(v,slots[i][j]))){slots[i]=deps;effects.push(effect)}},
  useSyncExternalStore(_sub,get){return get()},
}
let state={available:true,loaded:true,revision:1}, saved=3000000,writes=0,saveError=''
const code=ts.transpileModule(readFileSync(new URL('../src/components/BillCommissionSettingsPanel.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
const mocks={react:hooks,'react/jsx-runtime':jsx,'../lib/billCommission':{branchBillTarget:()=>saved,effectiveBillPolicy:()=>({month:'2026-12',dailyTarget:saved})},
  '../lib/billCommissionSettings':{getBillSettingsSnapshot:()=>state,subscribeBillSettings:()=>()=>{},BILL_SETUP_MESSAGE:'Setup required',
    saveBillPolicy:async(_u,policy)=>{writes++;if(saveError)throw new Error(saveError);saved=policy.dailyTarget;state={...state,revision:state.revision+1}}}}
const module={exports:{}}
new Function('require','module','exports',code)((n)=>mocks[n]||{},module,module.exports)
const Component=module.exports.BillCommissionSettingsPanel
let props={user:{role:'admin'},branches:[]},tree
function render(){let loops=0;do{changed=false;cursor=0;effects=[];tree=Component(props);effects.forEach((fn)=>fn());if(++loops>15)throw new Error('Render loop')}while(changed)}
function all(node=tree){if(!node||typeof node!=='object')return [];if(Array.isArray(node))return node.flatMap((n)=>all(n));return [node,...all(node.props?.children ?? null)]}
const get=(type,filter=()=>true)=>all().find((n)=>n.type===type&&filter(n))
const input=()=>get('input',(n)=>n.props.type==='text')
const month=()=>get('input',(n)=>n.props.type==='month')
const now=new Date(),thisMonth=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`
render();assert.equal(get('select').props.value,'');assert.equal(month().props.value,thisMonth<'2026-12'?'2026-12':thisMonth,'Defaults to current month')
props={...props,branches:[{id:'gold-coast',name:'Gold Coast'},{id:'lotte-2310',name:'Lotte 23/10'}]};render()
assert.equal(get('select').props.value,'gold-coast');assert.equal(input().props.value,'3000000')
input().props.onChange({target:{value:'2500000'}});render()
assert.equal(month().props.disabled,true);assert.equal(get('select').props.disabled,true)
state={...state,revision:state.revision+1};render();assert.equal(input().props.value,'2500000','Refresh keeps draft')
input().props.onChange({target:{value:'2.5'}});render();await tree.props.onSubmit({preventDefault(){}});render();assert.equal(writes,0)
input().props.onChange({target:{value:'2500000'}});render();saveError='failed'
await tree.props.onSubmit({preventDefault(){}});render();assert.equal(input().props.value,'2500000');assert.ok(get('p',(n)=>n.props.role==='alert'))
saveError='';await tree.props.onSubmit({preventDefault(){}});render();assert.equal(input().props.value,'2500000');assert.equal(month().props.disabled,false)
month().props.onChange({target:{value:'2027-01'}});render();assert.equal(input().props.value,'2500000');assert.match(String(all().filter((n)=>n.type==='small').map((n)=>n.props.children).join()),/đang dùng mốc tháng 2026-12/,'Inherited target is labelled')
state={...state,available:false};render();assert.equal(get('button',(n)=>n.props.type==='submit').props.disabled,true)
props={...props,user:{role:'manager'}};render();assert.equal(tree,null)
console.log('BILL_SETTINGS_FORM_OK')

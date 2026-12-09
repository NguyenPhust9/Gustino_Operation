import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import * as bill from '../src/lib/billCommission.ts'
const source=readFileSync(new URL('../src/lib/billCommissionSettings.ts',import.meta.url),'utf8')
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
let read=async()=>({data:[],error:null}), writes=0
const raw=(row)=>({branch_id:row.branchId,month:row.month,daily_target:row.dailyTarget})
const cloud={from:()=>({select:()=>({abortSignal:()=>read()})}),rpc:async(_name,args)=>{writes++;return {data:[{branch_id:args.p_branch_id,month:args.p_month,daily_target:args.p_daily_target}],error:null}}}
const mocks={'./billCommission':bill,'./supabase':{supabase:cloud,shouldUseLanApi:()=>false},'./kpiSettings':{kpiSettingsScope:(u)=>u.id}}
const module={exports:{}}
new Function('require','module','exports',js)((n)=>mocks[n]||{},module,module.exports)
const s=module.exports, admin={id:'admin',role:'admin'}, policy={branchId:'gold-coast',month:'2026-12',dailyTarget:3000000}
await s.refreshBillSettings(admin)
for(const value of [0,-1,1.5,'100',Infinity,NaN,Number.MAX_SAFE_INTEGER+1]) await assert.rejects(s.saveBillPolicy(admin,{...policy,dailyTarget:value}))
await assert.rejects(s.saveBillPolicy({...admin,role:'manager'},policy)); assert.equal(writes,0)
let resolveOld
read=()=>new Promise((resolve)=>{resolveOld=resolve})
const old=s.refreshBillSettings(admin,true)
await s.saveBillPolicy(admin,policy)
resolveOld({data:[],error:null});await old
assert.equal(bill.branchBillTarget(policy.branchId,'2026-12-09'),3000000,'Read older than save discarded')
const oldAccount=s.refreshBillSettings(admin,true)
read=async()=>({data:[],error:null})
await s.refreshBillSettings({id:'other',role:'staff'})
resolveOld({data:[raw(policy)],error:null});await oldAccount
assert.equal(bill.branchBillTarget(policy.branchId,'2026-12-09'),0,'Old account response discarded')
read=async()=>({data:[raw(policy)],error:null})
await s.refreshBillSettings(admin,true)
read=async()=>({data:null,error:{code:'42501',message:'denied'}})
await s.refreshBillSettings(admin,true)
assert.equal(s.getBillSettingsSnapshot().error,'denied');assert.equal(bill.branchBillTarget(policy.branchId,'2026-12-09'),3000000)
s.clearBillSettings();read=async()=>({data:null,error:{code:'PGRST205'}})
await s.refreshBillSettings(admin,true)
assert.equal(s.getBillSettingsSnapshot().available,false)
assert.ok(s.getBillSettingsSnapshot().error)
await assert.rejects(s.saveBillPolicy(admin,policy))
console.log('BILL_SETTINGS_OK')

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const js=ts.transpileModule(readFileSync(new URL('../src/lib/salesReceipts.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
let lan=false, error=null, calls=[], rows=[]
const dbReceipt={id:'saved',code:'HD-001',branch_id:'a',business_date:'2026-12-22',seller_id:'staff',seller_name:'Staff',created_at:'2026-12-22T01:00:00Z',created_by:'staff',
  subtotal_amount:20000,discount_type:'percent',discount_value:10,discount_amount:2000,total_amount:18000,total_quantity:1,
  sales_receipt_items:[{product_id:'cake',product_name:'Cake',quantity:1,unit_price:20000,line_total:20000}]}
const query={select(){return this},eq(){return this},order(){return this},range:async()=>({data:rows,error:null})}
const mocks={
  './supabase':{shouldUseLanApi:()=>lan,supabase:{rpc:async(name,args)=>{calls.push({name,args});return {data:dbReceipt,error}},from:()=>query}},
  './constants':{posStockDeductionByProduct:()=>new Map()},'./core':{userHeaders:()=>({})},'./browser':{},
}
const module={exports:{}}
new Function('require','module','exports',js)((name)=>mocks[name]||{},module,module.exports)
const api=module.exports, user={id:'staff',branchId:'a',name:'Staff'}
const receipt={id:'pending',branchId:'a',sellerName:'Staff',sellerId:'staff',businessDate:'2026-12-22',discountType:'percent',discountValue:10,
  discountAmount:1800,subtotalAmount:18000,totalAmount:16200,totalQuantity:1,
  lines:[{productId:'cake',productName:'Cake',quantity:1,unitPrice:18000,total:18000}]}
const saved=await api.saveSalesReceipt(user,receipt)
assert.equal(calls[0].name,'create_discounted_pos_receipt')
assert.equal(calls[0].args.p_receipt.discount_type,'percent')
assert.equal(calls[0].args.p_receipt.discount_value,10)
assert.equal(saved.totalAmount,18000,'Trust server price when catalog changes before save')
assert.equal(saved.discountAmount,2000)
assert.equal(saved.subtotalAmount,20000)
assert.equal(saved.lines[0].total,20000,'Immediate receipt printing uses persisted gross lines')
error={code:'PGRST202',message:'RPC missing'}
await assert.rejects(api.saveSalesReceipt(user,receipt),/chưa được cập nhật/)
assert.equal(calls.length,2,'Missing RPC must not fall back and create a full-price sale')
error=null
await api.saveSalesReceipt(user,{...receipt,discountValue:0,discountAmount:0})
assert.equal(calls.at(-1).name,'create_cashier_pos_receipt','Full-price receipts retain compatibility')
rows=[dbReceipt,{...dbReceipt,id:'legacy',subtotal_amount:undefined,discount_type:undefined,discount_value:undefined,discount_amount:undefined}]
const fetched=await api.fetchSalesReceipts(user,{branchId:'a',date:'2026-12-22'})
assert.equal(fetched[0].discountAmount,2000)
assert.equal(fetched[0].discountType,'percent')
assert.equal(fetched[1].subtotalAmount,fetched[1].totalAmount)
assert.equal(fetched[1].discountAmount,0)
lan=true
const originalFetch=globalThis.fetch
try {
  globalThis.fetch=async()=>({ok:true,json:async()=>saved})
  assert.deepEqual(await api.saveSalesReceipt(user,receipt),saved,'LAN save must return server result, not client draft')
} finally { globalThis.fetch=originalFetch }
console.log('RECEIPT_DISCOUNT_PERSISTENCE_OK')

import { commercialBookBasis, effectiveBook } from './currency'
import { now } from './clock'
import { assertExchangeBasis } from './integration-exchange'
import type { Bindings } from '../auth.server'
import { account, prepareAccountSave } from './accounts'
import { commit } from './access'
import { fail, requireSupplier, supplierDate, text, type Actor, type Account } from './model'
import { validateAccountValue } from './imports'
import { parseCsv, csvText } from './cart-csv'

// csvText adds one apostrophe to formula-like cells. Encode a literal
// leading apostrophe as well so the CSV round trip distinguishes both SKUs.
const escapedSku = /^'+(?=[=+@-])/

export async function importPriceBook(env:Bindings,actor:Actor,p:any) {
 requireSupplier(actor)
 const selected=await account(env.DB,actor,text(p.accountId,'Account'))
 const {value,basis}=await priceBookChange(selected,p)
 if(actor.exchange)assertExchangeBasis(actor,basis)
 const saved=await prepareAccountSave(env,actor,{id:selected.id,revision:selected.revision,value})
 await commit(env.DB,actor,saved.statements)
 return saved.record
}
/** Bind the destination book and today's effective source without disclosing the company record. */
export async function priceBookChange(selected:Account,p:any) {
 const at=await now(),value=await priceBookValue(selected,p,at)
 return {value,basis:{source:commercialBookBasis(selected,at),destination:commercialBookBasis({...selected,value},at)}}
}
/** Validate without writes so integration preparation and native import use one rule. */
export async function priceBookValue(selected:Account,p:any,at?:Date) {
 at??=await now()
 if(p.revision!==selected.revision)fail('CHANGED','Refresh the price book before importing.')
 const [header,...rows]=parseCsv(p.csv)
 if(header?.join(',')!=='sku,currency,unitCents,msrpCents,minQty')fail('INPUT','Use sku,currency,unitCents,msrpCents,minQty headers.',400)
 if(!rows.length||rows.length>200)fail('INPUT','Import one to 200 price rows.',400)
 const currencies=new Set(rows.map(row=>row[1]))
 if(currencies.size!==1||!['USD','CAD','EUR','GBP'].includes(rows[0][1]))fail('INPUT','Each account book has one explicit USD, CAD, EUR or GBP currency.',400)
 const integer=(s:string)=>/^(0|[1-9]\d*)$/.test(s)?Number(s):fail('INPUT','Prices and minimums are integer minor units or quantities.',400)
 const currentPrices=effectiveBook(selected,at).value.prices,active=selected.value.priceRevisions?.filter(row=>row.effectiveFrom<=supplierDate(at)).at(-1)
 const sameCurrency=rows[0][1]===(selected.value.currency??'USD')
 if(!sameCurrency&&(selected.value.priceRevisions?.length||selected.value.usdConversion||selected.value.prices.some(p=>p.units?.length||p.pricing)))fail('INPUT','Currency changes require explicitly repricing configured selling units and rules in Edit account first.',400)
 const prices=rows.map(row=>{
  if(row.length!==5)fail('INPUT','Each price row needs five columns.',400)
  const sku=escapedSku.test(row[0])?row[0].slice(1):row[0]
  const prior=currentPrices.find(price=>price.sku===sku)
  return {...prior,sku,unitCents:integer(row[2]),msrpCents:row[3]===''?undefined:integer(row[3]),minQty:integer(row[4])}
 })
 return validateAccountValue({...selected.value,currency:rows[0][1],...(active?{priceRevisions:selected.value.priceRevisions!.map(row=>row===active?{...row,prices}:row)}:{prices})})
}
export async function priceBookCsv(env:Bindings,actor:Actor,id:string) {
 requireSupplier(actor)
 const a=effectiveBook(await account(env.DB,actor,id),await now())
 const rows = a.value.prices.map(p=>[escapedSku.test(p.sku)?"'"+p.sku:p.sku,a.value.currency??'USD',p.unitCents,p.msrpCents,p.minQty])
 return new Response(csvText([['sku','currency','unitCents','msrpCents','minQty'],...rows]),{headers:{'content-type':'text/csv; charset=utf-8','cache-control':'no-store','content-disposition':'attachment; filename="price-book.csv"'}})
}

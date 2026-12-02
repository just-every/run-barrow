import { isBookCurrency } from './currency-codes'
import { commercialBookBasis, effectiveBook } from './currency'
import { now } from './clock'
import { assertExchangeBasis } from './integration-exchange'
import type { Bindings } from '../auth.server'
import { account, prepareAccountSave } from './accounts'
import { commit } from './access'
import { fail, requireSupplier, supplierDate, text, type Actor, type Account } from './model'
import { validateAccountValue } from './imports'
import { parseCsv, csvText } from './cart-csv'

const priceColumns = ['sku', 'currency', 'unitCents', 'msrpCents', 'minQty']
const packingColumns = ['casePack', 'increment']
const fullColumns = [...priceColumns, ...packingColumns]

// csvText protects formula-leading cells with an apostrophe. Escape an
// existing apostrophe in the same position so the SKU survives re-import.
const escapedSku = /^'(?='*[=+@-])/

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
 if(typeof p.csv!=='string')fail('INPUT','Supply a price book CSV as text.',400)
 const [header,...rows]=parseCsv(p.csv)
 const hasColumns = (columns: string[]) => header?.length === columns.length && columns.every((column, index) => column === header[index])
 const withPacking = hasColumns(fullColumns)
 if (!withPacking && !hasColumns(priceColumns)) {
  fail('INPUT','Use sku,currency,unitCents,msrpCents,minQty headers, optionally followed by casePack,increment.',400)
 }
 if(!rows.length||rows.length>200)fail('INPUT','Import one to 200 price rows.',400)
 const currencies=new Set(rows.map(row=>row[1]))
 if(currencies.size!==1||!isBookCurrency(rows[0][1]))fail('INPUT','Each account book has one explicit USD, CAD, EUR, GBP or NZD currency.',400)
 const integer=(s:string)=>/^(0|[1-9]\d*)$/.test(s)?Number(s):fail('INPUT','Prices and minimums are integer minor units or quantities.',400)
 const currentPrices=effectiveBook(selected,at).value.prices,active=selected.value.priceRevisions?.filter(row=>row.effectiveFrom<=supplierDate(at)).at(-1)
 const sameCurrency=rows[0][1]===(selected.value.currency??'USD')
 if(!sameCurrency&&(selected.value.minimumCents||selected.value.priceRevisions?.length||selected.value.usdConversion||selected.value.prices.some(p=>p.units?.length||p.pricing)))fail('INPUT','Change currency in Edit account to review the order minimum, scheduled prices, USD conversion basis and configured selling-unit prices and rules first.',400)
 const prices = rows.map(row => {
  if (row.length !== header.length) fail('INPUT','Each price row needs the same columns as the header.',400)
  const [skuCell, , unitCents, msrpCents, minQty, casePack, increment] = row
  const sku = skuCell.replace(escapedSku, '')
  const prior = currentPrices.find(price => price.sku === sku)
  const price = { ...prior, sku, unitCents: integer(unitCents), msrpCents: msrpCents === '' ? undefined : integer(msrpCents), minQty: integer(minQty) }
  if (withPacking) {
   delete price.casePack
   delete price.increment
   if (casePack !== '') price.casePack = integer(casePack)
   if (increment !== '') price.increment = integer(increment)
  }
  return price
 })
 return validateAccountValue({...selected.value,currency:rows[0][1],...(active?{priceRevisions:selected.value.priceRevisions!.map(row=>row===active?{...row,prices}:row)}:{prices})})
}
export async function priceBookCsv(env:Bindings,actor:Actor,id:string,withPacking=false) {
 requireSupplier(actor)
 const a=effectiveBook(await account(env.DB,actor,id),await now())
 const header = withPacking ? fullColumns : priceColumns
 const rows = a.value.prices.map(p => [p.sku.replace(escapedSku, "''"), a.value.currency ?? 'USD', p.unitCents, p.msrpCents, p.minQty, ...(withPacking ? [p.casePack, p.increment] : [])])
 return new Response(csvText([header,...rows]),{headers:{'content-type':'text/csv; charset=utf-8','cache-control':'no-store','content-disposition':'attachment; filename="price-book.csv"'}})
}

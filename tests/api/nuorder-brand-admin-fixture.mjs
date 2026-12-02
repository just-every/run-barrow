import { readFile } from 'node:fs/promises'

const directory = new URL('../fixtures/nuorder/brand-admin/', import.meta.url)
export const brandAdminTenant = 'firth-and-flax'
export const buyerPolicy = { rights: ['administrator', 'purchaser', 'finance'], locations: 'all', perOrderLimitCents: 250000, approvalLimitCents: 0 }
const assistantPolicy = { rights: ['purchaser'], locations: 'all', perOrderLimitCents: 40000, approvalLimitCents: 0 }
export const primary = index => `buyer-${String(index).padStart(2, '0')}@example.com`
const assistant = index => `assistant-${String(index).padStart(2, '0')}@example.com`
export const codes = Array.from({length:36}, (_, index) => String(index + 1).padStart(5, '0'))

export async function brandAdminManifests(pierCustomerId) {
 const [companies, buyers, products, orders] = await Promise.all(['companies', 'buyers', 'products', 'orders'].map(async kind => {
  const name = kind + '.csv'
  return {name, csv: await readFile(new URL(name, directory), 'utf8')}
 }))
 const accounts = Object.fromEntries(codes.map((code,index) => [code, {id: `firth-${code}`, pierCustomerId:typeof pierCustomerId === 'string' ? pierCustomerId : pierCustomerId[code], email:primary(index + 1)}]))
 const buyerAccess = Object.fromEntries(codes.slice(0, -1).flatMap((_, index) => {
  const i = index + 1
  return [
   [primary(i), {state:'active', policy:buyerPolicy}],
   ...(i === 2 ? [] : [[assistant(i), i === 1 ? {state:'inactive'} : {state:'active', policy:assistantPolicy}]]),
  ]
 }))
 return {
  people: {layout:'brand-admin', tenant:brandAdminTenant, companies, buyers, accounts, buyerAccess, priceLists:{'01':'seed-book'}, effectiveOn:'2026-12-02'},
  history: {
   tenant:brandAdminTenant,
   products: {...products, columns:{id:'UPC', style:'STYLE NUMBER', color:'COLOR', size:'SIZE', upc:'UPC', season:'SEASON', archived:'ARCHIVED', externalLink:'SPEC SHEET'}},
   orders: {...orders, columns:{id:'ORDER NUMBER', customerId:'CUSTOMER CODE', currency:'CURRENCY CODE', total:'ORDER TOTAL', shipping:'SHIPPING TOTAL',
    status:'ORDER STATUS', date:'ORDER DATE', productId:'UPC', quantity:'QUANTITY', unitPrice:'PRICE PER', openQuantity:'OPEN QUANTITY',
    po:'CUSTOMER PO NUMBER', shipStart:'SHIP DATE START', shipEnd:'SHIP DATE END', attachment:'PACKING LIST LINK'}},
   authority: {
    system:'supplied', customers:Object.fromEntries(codes.map(code => [code, accounts[code].id])),
    products:{'001234567890':'OAT-1','001234567891':'FLAX-1','001234567892':'FLAX-OLD'},
   },
   scope:{from:null, to:null, filters:[], fullTenant:true},
  },
 }
}

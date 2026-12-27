import { supplierDate, type Line } from '../model'
import { prepareLines } from '../unit-lines'
import { applyPromotions } from '../promotion-pricing'
import { useState } from 'react'
import { Dialog } from './dialog'
import { Notice } from './primitives'
import { convertQuantity, measuredUnit, priceQuantity, sellingUnits, type UnitDefinition } from '../units'
import { priceLabels } from '../price-display'
import type { CartLine } from './cart-import'
import { money as formatMoney, type Catalogue, type RunCommand, type Order } from './types'

type Details = Pick<Order, 'reference' | 'deliveryLocation' | 'instructions' | 'requestedDate' | 'cancelAfter'> & {shipToId?: string}
type UnitLine = { sku: string; unit: string; quantity: string; buyerSku?: string }
export function UnitOrder({catalogue,draft,initial,details,run,busy,error,onClose,onPrepared,onSplit}:{catalogue:Catalogue;draft?:Order;initial?:CartLine[];details?:Details;run:RunCommand;busy:boolean;error:string;onClose:()=>void;onPrepared:()=>void;onSplit?:(lines:CartLine[])=>void}) {
 const money=(cents:number)=>formatMoney(cents,catalogue.currency)
 const priceDisplay=catalogue.storefront?.priceDisplay ?? 'wholesale'
 const first=catalogue.items.find(item=>item.units?.length) ?? catalogue.items[0]
 const nextLine=()=>({sku:first.sku,unit:first.units?.[0]?.code ?? first.unit,quantity:''})
 const saved = details ?? {reference:draft?.reference ?? '', deliveryLocation:draft?.deliveryLocation, shipToId:draft?.shipTo?.id,
  requestedDate:draft?.requestedDate, cancelAfter:draft?.cancelAfter, instructions:draft?.instructions}
 const [reference,setReference]=useState(saved.reference),[location,setLocation]=useState(saved.deliveryLocation??'')
 const [lines,setLines]=useState<UnitLine[]>(() => {
  const cart = initial ?? draft?.lines
  return cart?.length ? cart.map(line => ({sku:line.sku, unit:line.unit ?? catalogue.items.find(item=>item.sku===line.sku)?.unit ?? '',
   quantity:String(line.quantity), ...(line.buyerSku ? {buyerSku:line.buyerSku} : {})})) : [nextLine()]
 })
 const change=(index:number,patch:Partial<UnitLine>)=>setLines(current=>current.map((line,i)=>i===index?{...line,...patch}:line))
 let problem=''
 const summary=lines.map((line,index)=>{
  const item=catalogue.items.find(item=>item.sku===line.sku),unit=item?sellingUnits(item).find(unit=>unit.code===line.unit):undefined
  try {
   if(!item||!unit) throw Error(`${line.sku}: choose an available SKU and selling unit.`)
   if(!measuredUnit(unit) && !Number.isSafeInteger(Number(line.quantity))) throw Error('Enter whole selling units.')
   const base=convertQuantity(line.quantity,unit.baseQuantity)
   return `${line.quantity} ${unit.code} = ${base} ${item.unit}`
  } catch(error) {problem ||= `Line ${index+1}. ${error instanceof Error?error.message:'Check quantities.'}`;return 'Enter a valid quantity.'}
 })
 const cart = () => lines.map(line => ({ ...line, quantity: Number(line.quantity) }))
 // Validate the full cart. A case and loose units draw on the same SKU.
 let priced:Line[] = [], total:number|undefined
 const today = supplierDate(new Date(catalogue.observedAt))
 if (!problem) try {
  if (lines.length > 100) throw Error('Choose between one and 100 lines.')
  priced = applyPromotions(prepareLines(cart(), catalogue.items, today), catalogue.offline?.promotions ?? [], catalogue.account.id, today)
  const sum = priced.reduce((sum, line) => sum + line.lineCents!, 0)
  if (!Number.isSafeInteger(sum)) throw Error('Order total is outside the supported exact-cent range.')
  total = sum
 } catch (cause) { problem = cause instanceof Error ? cause.message : 'Check quantities.' }
 const minimum = catalogue.account.value.minimumCents
 const belowMinimum = total !== undefined && total < minimum
 async function prepare() {
  if(problem || belowMinimum || !lines.length) return
  const result=await run('order.prepare',{accountId:catalogue.account.id,...(catalogue.account.buyingProfile?{profileId:catalogue.account.buyingProfile.id}:{}),...(draft?{replaces:draft.id}:{}),...saved,reference,deliveryLocation:location,lines:cart()})
  if(result){onClose();onPrepared()}
 }
 return <Dialog title="Order by selling unit" busy={busy} onClose={onClose}>
  <p>Choose each, case, pallet or a configured measured unit. Prices are per selected unit; Pier stock stays in {first.unit} base units for {first.sku}.</p>
  {draft && <p>Preparing replaces draft {draft.id} with a new draft at the current prices and conversions shown below. Review them before preparing.</p>}
  {error && <Notice error>{error}</Notice>}
  <div className="br-stack">{lines.map((line,index)=>{
   const item=catalogue.items.find(item=>item.sku===line.sku)
   const unitPrices=(unit:UnitDefinition)=>priceLabels({unitCents:unit.unitCents,...(item?.msrpCents===undefined?{}:{msrpCents:priceQuantity(unit.baseQuantity,item.msrpCents)})},catalogue.currency,priceDisplay)
   const selectedUnit=item?sellingUnits(item).find(unit=>unit.code===line.unit):undefined
   return <div className="br-card br-stack" key={index}>
    <label>SKU for line {index+1}<select value={line.sku} disabled={busy} onChange={event=>{
     const item=catalogue.items.find(item=>item.sku===event.target.value)!
     change(index,{sku:item.sku,unit:item.unit,buyerSku:undefined})
    }}>{!item&&<option value={line.sku}>{line.sku} · unavailable</option>}{catalogue.items.map(item=><option key={item.sku} value={item.sku}>{item.sku} · {item.name}</option>)}</select></label>
    <label>Selling unit for line {index+1}<select value={line.unit} disabled={busy} onChange={event=>change(index,{unit:event.target.value})}>{(!item||!sellingUnits(item).some(unit=>unit.code===line.unit))&&<option value={line.unit}>{line.unit} · unavailable</option>}{(item?sellingUnits(item):[]).map(unit=><option key={unit.code} value={unit.code}>{unit.code} · {unit.packContents} · {unitPrices(unit)} per {unit.code}</option>)}</select></label>
    {selectedUnit && <p data-selling-unit-price={index+1}>{unitPrices(selectedUnit)} per {selectedUnit.code}</p>}
    <p>{item ? `Available: ${item.available} ${item.unit}${item.awaitingRelease ? ` (${item.awaitingRelease} more held until Pier confirms a cancelled order’s release)` : ''}. Minimum: ${item.minQty} ${item.unit} across this SKU’s lines.` : "This SKU is no longer available. Choose an explicit replacement or remove the line."}</p>
    <label>Quantity for line {index+1}<input inputMode="decimal" value={line.quantity} disabled={busy} onChange={event=>change(index,{quantity:event.target.value})} /></label>
    <p>{summary[index]}{priced[index] && <> · {money(priced[index].lineCents!)}
     {priced[index].promotion ? ` · ${priced[index].promotion.offers.map(offer=>offer.name).join(', ')}` :
      priced[index].pricing && ` · ${priced[index].pricing.reason}`}</>}</p>
    <button type="button" className="br-secondary" disabled={busy || lines.length===1} onClick={()=>setLines(current=>current.filter((_,i)=>i!==index))}>Remove line {index+1}</button>
   </div>
  })}</div>
  <div className="br-actions"><button type="button" className="br-secondary" disabled={busy || lines.length>=100} onClick={()=>setLines(current=>[...current,nextLine()])}>Add another unit line</button></div>
  <label>Purchase order / reference<input value={reference} maxLength={100} disabled={busy} onChange={event=>setReference(event.target.value)} /></label>
  <label>Delivery location label<input value={location} maxLength={240} disabled={busy} onChange={event=>setLocation(event.target.value)} /></label>
  <p>{total !== undefined && <>Total: <strong>{money(total)}</strong>. </>}Measured quantities allow up to six decimal places and must convert exactly. Half cents round up. Case and pallet quantities are whole units.</p>
  {belowMinimum && <p role="status">The minimum order is {money(minimum)}.</p>}
  {problem && <p role="status">{problem}</p>}
  <div className="br-actions"><button type="button" disabled={busy || Boolean(problem) || belowMinimum || !lines.length} onClick={()=>void prepare()}>Prepare unit draft</button>{onSplit && <button type="button" className="br-secondary" disabled={busy || Boolean(problem)} onClick={() => onSplit(cart())}>Split cart into releases</button>}<button type="button" className="br-secondary" disabled={busy} onClick={onClose}>Cancel</button></div>
 </Dialog>
}

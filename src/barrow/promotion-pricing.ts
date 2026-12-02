import type { Line } from './model'
import { priceLine } from './pricing'

export type Promotion = { id:string; name:string; kind:'fixed'|'mix'; accounts:string[]; skus:string[]; quantities:Record<string,number>; minimumUnits:number; from:string; to:string; bps:number; priority:number; stackable:boolean }
export type PromotionLine = { basisCents:number; discountCents:number; offers:{id:string;name:string;discountCents:number}[] }

export function applyPromotions(lines:Line[],offers:Promotion[],accountId:string,date:string):Line[] {
 const eligible=(offer:Promotion)=>lines.filter(line=>offer.skus.includes(line.sku)&&!line.quote&&!line.pricing?.reason.startsWith('Approved override:'))
 const candidates=offers.filter(o=>o.accounts.includes(accountId)&&date>=o.from&&date<=o.to).filter(o=>{const rows=eligible(o);return o.kind==='fixed'?o.skus.every(sku=>rows.filter(l=>l.sku===sku).reduce((s,l)=>s+Number(l.baseQuantity??l.quantity),0)>=o.quantities[sku]):rows.reduce((s,l)=>s+Number(l.baseQuantity??l.quantity),0)>=o.minimumUnits}).sort((a,b)=>b.priority-a.priority||a.id.localeCompare(b.id))
 const chosen=candidates[0]?.stackable?candidates.filter(o=>o.stackable):candidates.slice(0,1)
 return lines.map(line=>{
  const applicable=chosen.filter(o=>eligible(o).includes(line));if(!applicable.length)return line
  let basis=line.lineCents!,net=basis
  if(!applicable[0].stackable&&line.pricing){const rule={...line.pricing.rule,accountDiscountBps:undefined,groupDiscount:undefined};basis=net=priceLine(line.quantity,line.unitCents,rule,date).lineCents}
  const applied=applicable.map(o=>{const next=Number((BigInt(net)*BigInt(10000-o.bps)+5000n)/10000n),discountCents=net-next;net=next;return {id:o.id,name:o.name,discountCents}})
  return {...line,lineCents:net,promotion:{basisCents:basis,discountCents:basis-net,offers:applied}}
 })
}

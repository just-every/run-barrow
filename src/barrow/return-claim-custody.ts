/** Return narratives are personal intake, separate from immutable commercial quantities. */
export function eraseReturnNarrative(value:any,userId?:string) {
 const currentAuthor=value.history.findLast((event:any)=>event.action==='return.request'||event.action==='return.revise')?.by??value.createdBy
 const authored=!userId||currentAuthor===userId
 return {...value,...(authored?{reason:'[Erased return text]',condition:'[Erased return text]',restored:true}:{}),
  decision:value.decision&&(!userId||value.decision.by===userId)?{...value.decision,reason:'[Erased return text]',instructions:'[Erased return text]'}:value.decision,
  replacement:value.replacement&&(!userId||value.replacement.by===userId)?{...value.replacement,reason:'[Erased return text]'}:value.replacement,
  receipts:value.receipts.map((receipt:any)=>receipt.inspection&&(!userId||receipt.inspection.by===userId)?{...receipt,inspection:{...receipt.inspection,reason:'[Erased return text]'}}:receipt),
  history:value.history.map((event:any)=>!userId||event.by===userId?{...event,reason:'[Erased return text]'}:event)}
}

/** Apply to order, confirmation and converted quote snapshots, including nested delivery options. */
export function eraseServiceSnapshot(value:unknown,redactText:(value:string)=>string):unknown {
 if(Array.isArray(value))return value.map(item=>eraseServiceSnapshot(item,redactText))
 if(!value||typeof value!=='object')return value
 return Object.fromEntries(Object.entries(value).filter(([key])=>key!=='ownCarrierAccount'&&key!=='deliveryLocation').map(([key,item])=>{
  if(key==='document'&&item&&typeof item==='object')return [key,{...item,name:undefined}]
  if(key==='customerName'&&typeof item==='string')return [key,redactText(item)]
  return [key,eraseServiceSnapshot(item,redactText)]
 }))
}

/** Erasure removes intake and decision text while retaining opaque audit attribution. */
export function eraseReturnAudit(context:any,action:string) {
 return ['return.request','return.revise','return.decide','return.inspect','return.offer-replacement'].includes(action)
  ? {...context,reason:'[Erased return text]'} : context
}

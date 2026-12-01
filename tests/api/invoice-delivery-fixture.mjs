import { accountValue, installation, supplierDay } from './harness.mjs';

export async function invoiceDeliveryFixture(t, options) {
 const h = await installation(options);
 t.after(() => h.close());
 const account = await h.command('account.save',{id:'cedar',value:accountValue('cedar-pier','invoice-buyer@example.test')});
 const buyer = {as:await h.signIn(account.value.email)};
 const preparedBy = (await h.api('/api/barrow/state',undefined,buyer)).actor.id;
 const shipTo = await h.command('location.save',{accountId:account.id,kind:'ship-to',value:{name:'Main warehouse',line1:'101 Main Street',city:'New York',state:'NY',zip:'10004'}});

 // Delivery starts from an already issued order. The existing invoice journeys cover real Pier issuance.
 async function seedOrder(id,status='approved') {
  const at = new Date().toISOString();
  const order = {id,status,revision:id+'-revision',accountId:account.id,accountRevision:account.revision,customerName:account.value.name,
   reference:'PO-'+id,preparedAt:at,preparedBy,approvedAt:at,termsDays:30,currency:'USD',totalCents:13000,
   shipTo:{id:shipTo.id,...shipTo.value},pierCustomerId:account.value.pierCustomerId,pierOrigin:'https://inventory.example.test',
   pierOrderId:'pier-'+id,pierReference:'PIER-'+id,reservation:[{itemId:'oats',reserved:'2',backorder:'0'}],
   lines:[{itemId:'oats',sku:'OAT-1',name:'Granola',quantity:2,minQty:2,unitCents:6500,lineCents:13000}],
   ...(status==='approved'?{invoice:{number:'BAR-'+id,issuedAt:supplierDay(),dueAt:supplierDay(30)}}:{}),
  };
  await h.db.prepare('INSERT INTO bw_orders VALUES(?,?,?,?)').bind(id,account.id,JSON.stringify(order),order.revision).run();
  return order;
 }
 async function invite(email,rights,locations='all') {
  await h.command('company.invite',{accountId:account.id,email,name:email.split('@')[0],policy:{rights,locations,perOrderLimitCents:null,approvalLimitCents:null},reason:'Reviewed trade account permissions.'});
  const who = {as:await h.signIn(email,'existing')};
  const invitation = h.mail.requests.findLast(row => row.message.subject==='Your company buyer invitation' && row.message.to.includes(email)).message;
  const link = new URL(invitation.text.match(/https?:\/\/[^\s<>]+\/app\?[^\s<>]+/)[0]);
  const result = await h.command('company.accept',{invitationId:link.searchParams.get('companyInvitation'),token:link.searchParams.get('companyToken')},who);
  return {who,result};
 }
 return {h,account,buyer,shipTo,seedOrder,invite,order:await seedOrder('issued-invoice')};
}

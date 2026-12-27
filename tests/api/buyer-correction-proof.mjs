import assert from 'node:assert/strict';
import { csvRows } from './line-sheet-fixture.mjs';

// Use the mixed-unit catalog in units.test.mjs. Stop at supplier review.
export async function proveBuyerCorrection(h, buyer) {
 const reference = 'BINDING-17';
 const lines = [
  {sku:'TEE-1', unit:'case', quantity:1},
  {sku:'TEE-1', unit:'each', quantity:6},
  {sku:'TAPE-1', unit:'yard', quantity:3},
 ];
 const draft = {accountId:'cedar', reference, lines, requestId:'prepare-binding'};
 const invalid = await h.command('order.prepare', {...draft,lines:[lines[0],lines[0]]}, {...buyer,status:400});
 assert.equal(invalid.error.code, 'LINES');
 const first = await h.command('order.prepare', draft, buyer);
 // The reply was lost. Field ordering does not change the identity of a request.
 const retry = await h.command('order.prepare', {requestId:draft.requestId, lines, reference, accountId:'cedar'}, buyer);
 assert.deepEqual([retry.id, retry.revision], [first.id, first.revision]);
 assert.equal((await h.command('order.prepare', {...draft, lines:lines.slice(1)}, {...buyer,status:409})).error.code, 'CHANGED');
 const orderId = first.id, path = `/api/barrow/orders/${orderId}`;
 const submit = {orderId, revision:first.revision};
 const submitted = await h.command('order.submit', submit, buyer);
 assert.equal((await h.command('order.submit', submit, buyer)).revision, submitted.revision);
 assert.equal(submitted.totalCents, 17999);
 const read = (suffix, who) => h.api(path + suffix, undefined, who);
 const download = async (number, who) => (await h.request(`${path}/confirmations/${number}.csv`, who)).text();
 const original = await download(1, buyer);
 const revise = {orderId, revision:submitted.revision, requestId:'cut-binding', changes:[{line:2,quantity:1.5}]};
 const refuse = async (patch, code = 'INPUT', status = 400) =>
  assert.equal((await h.command('order.revise', {...revise,...patch}, {...buyer,status})).error.code, code);
 for (const [line,quantity] of [[0,0],[0,0.5],[0,1000001],[1,6],[2,'1.5000001'],[2,'1.500001'],[3,2]]) {
  await refuse({changes:[{line,quantity}]});
 }
 await refuse({changes:[{line:0,quantity:9}]}, 'STOCK', 409);
 await refuse({changes:[...revise.changes,...revise.changes]});
 await refuse({changes:[{line:1,quantity:4,unit:'case'}]});
 await refuse({changes:[{line:1,quantity:4,sku:'TAPE-1'}]});
 await refuse({changes:[{line:1,quantity:4,requestedDate:'2098-02-12'}]});
 await refuse({lines:lines.slice(1)});
 await refuse({reference:'different-po'});
 assert.equal((await h.command('order.revise', revise, {status:403})).error.code, 'BUYER_REQUIRED');
 assert.equal((await read('', buyer)).revision, submitted.revision);
 assert.equal((await read('/confirmations', buyer)).confirmations.length, 1);

 // Refusals did not consume the request ID. A retry after a commit does not write again.
 const [corrected, duplicate] = await Promise.all([h.command('order.revise', revise, buyer),h.command('order.revise', revise, buyer)]);
 assert.equal(duplicate.revision,corrected.revision);
 assert.equal((await h.command('order.revise', revise, buyer)).revision, corrected.revision);
 assert.equal(corrected.totalCents, 17500);
 assert.deepEqual(corrected.lines.slice(0,2), submitted.lines.slice(0,2));
 assert.deepEqual([corrected.lines[2].quantity,corrected.lines[2].baseQuantity,corrected.lines[2].lineCents], [1.5,'1.3716',500]);
 await refuse({changes:[{line:2,quantity:2}]}, 'CHANGED', 409);
 await refuse({requestId:'stale-view', changes:[{line:1,quantity:4}]}, 'CHANGED', 409);
 const second = await h.command('order.revise', {orderId,revision:corrected.revision,changes:[{line:1,quantity:4}]}, buyer);
 assert.deepEqual([second.id,second.status,second.totalCents], [orderId,'submitted',15500]);
 assert.deepEqual(second.lines[0], submitted.lines[0]);
 assert.deepEqual(second.lines[2], corrected.lines[2]);
 assert.equal(new Set([first,submitted,corrected,second].map(row=>row.revision)).size, 4);
 await refuse({}, 'CHANGED', 409);

 for (const who of [buyer, {}]) {
  const current = await read('', who);
  assert.deepEqual([current.revision,current.lines,current.totalCents], [second.revision,second.lines,15500]);
  const history = await h.api('/api/barrow/orders/history?po=' + reference, undefined, who);
  assert.deepEqual(history.orders.map(row=>[row.id,row.revision,row.totalCents]), [[orderId,second.revision,15500]]);
  assert.deepEqual(history.latestConfirmations[orderId], {number:3,stage:'revised'});
  const {confirmations} = await read('/confirmations', who);
  assert.deepEqual(confirmations.map(({number,stage,snapshot:s})=>[number,stage,s.revises,s.orderRevision,s.totalCents]), [
   [1,'submitted',undefined,submitted.revision,17999], [2,'revised',1,corrected.revision,17500], [3,'revised',2,second.revision,15500],
  ]);
  assert.deepEqual(confirmations.map(c=>c.snapshot.lines), [submitted.lines,corrected.lines,second.lines]);
  assert.deepEqual(confirmations.slice(1).map(c=>c.snapshot.changes), [
   [{line:2,sku:'TAPE-1',unit:'yard',before:{quantity:3,lineCents:999},after:{quantity:1.5,lineCents:500}}],
   [{line:1,sku:'TEE-1',unit:'each',before:{quantity:6,lineCents:6000},after:{quantity:4,lineCents:4000}}],
  ]);
  const trail = (await read('/timeline', who)).entries.filter(entry=>entry.confirmation);
  assert.deepEqual(trail.map(e=>[e.confirmation,e.confirmationDetail.stage,e.confirmationDetail.changes]),
   confirmations.map(c=>[c.number,c.stage,c.snapshot.changes]));
  assert.equal(await download(1, who), original);
  const csv = csvRows(await download(3, who)).rows;
  assert.deepEqual(csv.map(r=>[r.sku,r.unit,r.quantity,r.base_quantity,r.line_cents]), [
   ['TEE-1','case','1','12','11000'], ['TEE-1','each','4','4','4000'], ['TAPE-1','yard','1.5','1.3716','500'],
  ]);
  assert.ok(csv.every(r=>r.confirmation===orderId+'-C3' && r.order_revision===second.revision && r.order_total_cents==='15500'));
 }
 // Count persisted records independently of the paged views.
 const counts = await h.db.prepare(`SELECT
  (SELECT count(*) FROM bw_orders WHERE json_extract(value_json,'$.reference')=?) AS orders,
  (SELECT count(*) FROM bw_confirmations WHERE order_id=?) AS confirmations,
  (SELECT count(*) FROM bw_audit WHERE subject_id=? AND action='order.revised') AS revisions`)
  .bind(reference,orderId,orderId).first();
 assert.deepEqual(counts, {orders:1,confirmations:3,revisions:2});

 // One millionth of a meter per micro. The yard line meets the shared SKU minimum.
 const tiny = await h.command('order.prepare', {accountId:'cedar',reference:'SELVEDGE-64',
  lines:[{sku:'TAPE-1',unit:'micro',quantity:1},lines[0],lines[2]]}, buyer);
 const start = await h.command('order.submit', {orderId:tiny.id,revision:tiny.revision}, buyer);
 assert.deepEqual([start.lines[0].baseQuantity,start.totalCents], ['0.000001',12000]);
 const maximum = {orderId:tiny.id,revision:start.revision,requestId:'increase-micro'};
 await refuse({...maximum,changes:[{line:0,quantity:'1000000.000001'}]});
 const full = await h.command('order.revise', {...maximum,changes:[{line:0,quantity:1000000}]}, buyer);
 assert.deepEqual([full.lines[0].baseQuantity,full.totalCents], ['1',1011999]);
 assert.deepEqual(full.lines.slice(1),start.lines.slice(1));
 const cut = await h.command('order.revise', {orderId:tiny.id,revision:full.revision,changes:[{line:2,quantity:'1.501250'}]}, buyer);
 assert.deepEqual([cut.lines[2].baseQuantity,cut.lines[2].lineCents,cut.totalCents], ['1.372743',500,1011500]);
 assert.deepEqual(cut.lines.slice(0,2),full.lines.slice(0,2));
 assert.deepEqual((await h.api(`/api/barrow/orders/${tiny.id}/confirmations`)).confirmations.map(c=>c.snapshot.lines),
  [start.lines,full.lines,cut.lines]);
}

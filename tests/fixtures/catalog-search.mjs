import assert from 'node:assert/strict';
import { installation, stock, accountValue } from '../api/harness.mjs';
const variantsFor = count => Array.from({length:count},(_,i)=>({id:'synthetic-barrow-'+i,version:1,sku:'STYLE-'+String(i).padStart(5,'0'),name:'Wholesale cotton shirt '+i,barcode:'synthetic-barrow-barcode-'+i,unit:'case',packSize:'1',archived:false,createdAt:'2026-10-23T00:00:00.000Z'}));

export async function catalogFixture(t,count=32,bindings={}) {
 const pier=await installation({pier:true});t.after(()=>pier.close());
 const products=await stock(pier);
 const items=variantsFor(count);
 // Populate the real pinned Pier's fixture store; all discovery reads go through its HTTP Worker.
 for(let offset=0;offset<items.length;offset+=100)await pier.db.prepare(`INSERT INTO pier_records SELECT 'items',json_extract(value,'$.id'),1,value FROM json_each(?)`).bind(JSON.stringify(items.slice(offset,offset+100))).run();
 const h=await installation({bindings:{PIER_ORIGIN:pier.origin,PIER_SESSION:pier.cookie,...bindings}});t.after(()=>h.close());
 return { pier, products, ...await installSearchFixture(h, products.customer.id, items) };
}

async function installSearchFixture(h, customerId, items) {
 const value={...accountValue(customerId),prices:[{sku:'OAT-1',unitCents:6500,minQty:2},...items.map(item=>({sku:item.sku,unitCents:1200,minQty:1}))]};
 // Large fixtures exceed the account editor's batch cap; this is fixture creation, never a product import claim.
 await h.db.prepare('INSERT INTO bw_accounts VALUES(?,?,?)').bind('cedar',JSON.stringify(value),'synthetic-barrow-account-revision').run();
 const variants=Object.fromEntries(items.map((item,i)=>[item.sku,{style:'Cotton',color:i%2?'Blue':'Red',size:i%3?'M':'L'}]));
 await h.db.prepare("INSERT INTO bw_settings VALUES('variant-attributes',?,?)").bind(JSON.stringify(variants),'synthetic-barrow-attributes-revision').run();
 const buyer={as:await h.signIn('buyer@example.test')};
 const search=(query={},options=buyer)=>h.api('/api/barrow/catalogue/search?'+new URLSearchParams({accountId:'cedar',...query}),undefined,options);
 return {h,items,value,buyer,search};
}

// The built-app journey shares the scale data and exercises Barrow's full
// HTTP/D1 stack. Its only external dependency is Pier's read-only stock edge.
export async function browserCatalogFixture(t) {
 const items = variantsFor(10000), target = items[9997];
 const added = { id: 'added-variant', sku: 'NEW-BLUE-L', name: 'Blue woven shirt', unit: 'case' };
 const sizes = ['S', 'M'].map(size => ({ id: `tee-${size}`, sku: `TEE-${size}`, name: `Cotton tee ${size}`, unit: 'case' }));
 const order = (itemId, promiseDate, quantity, received) => ({ id: `po-${itemId}-${promiseDate}-${quantity}`, status: 'committed', promiseDate, lines: [{ itemId, quantity, received }] });
 const origin = 'https://pier.example.test', session = 'synthetic-barrow-pier-session';
 const state = {
  items: [{ id: 'oats', sku: 'OAT-1', name: 'Toasted oat granola', unit: 'case' }, ...items, added, ...sizes],
  positions: ['oats', target.id, added.id, ...sizes.map(item => item.id)].map(itemId => ({ itemId, locationId: 'stock', status: 'sellable', available: itemId === 'tee-M' ? '8' : '20' })),
  locations: [{ id: 'stock', kind: 'bin', warehouse: 'Main' }],
  parties: ['cedar', 'wren'].map(id => ({ id, kind: 'customer' })),
  orders: [],
  // Both sizes arrive on one day; size S also has a later receipt and one without a date.
  purchaseOrders: [order('tee-S', '2027-04-10', '4'), order('tee-S', '2027-04-10', '3', '1'), order('tee-M', '2027-04-10', '5'),
   order('tee-S', '2027-04-24', '2'), order('tee-S', null, '7')],
 };
 const h = await installation({
  built: true, https: true, bindings: { PIER_ORIGIN: origin, PIER_SESSION: session },
  networkEdge(request) {
   if (new URL(request.url).origin !== origin) return;
   assert.equal(request.method, 'GET');
   assert.equal(request.url, origin + '/api/pier/state');
   assert.equal(request.headers.get('cookie'), session);
   return Response.json(state);
  },
 });
 t.after(() => h.close());
 const setTargetStock = available => {
  state.positions.find(position => position.itemId === target.id).available = available;
 };
 return { target, added, sizes, setTargetStock, ...await installSearchFixture(h, 'cedar', items) };
}

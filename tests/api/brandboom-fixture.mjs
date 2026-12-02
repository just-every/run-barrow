import { accountValue } from './harness.mjs';
import { companyXls } from './nuorder-company-fixture.mjs';
import { sparkFixture } from './sparklayer-fixture.mjs';
import { csv, wizWorkbook } from './wizcommerce-fixture.mjs';

export const brandboomProducts = () => companyXls('Products',[
 ['UPC','SKU Number','Style ID','Option Code','Size','Wholesale (USD)','Case Pack','Order Increment','Image','Inventory'],
 ['','BB-OAT','OAT','Natural','Case','72.25','2','2','','99'],
 ['','','PEAR','Green','Case','40.00','','','','15'],
]);
export const brandboomCustomers = (zip='11201') => companyXls('Customers',[
 ['Type','Customer Code 1','Customer Code 2','Company Name','Address Name','Address 1','Address 2','City','State','Zip','Country','Email','Customer Note'],
 ['B','00301','HQ','Cedar Street Pantry','East billing','100 Court Street','','Brooklyn','NY','11201','US','buyer@example.test','Source billing note'],
 ['S','00301','EAST','Cedar Street Pantry','East receiving','200 Court Street','Suite 1','Brooklyn','NY',zip,'US','receiving@example.test',''],
 ['','00302','','Cedar Street Pantry','West store','300 Court Street','','Brooklyn','NY','11201','US',['west','example.test'].join('@'),''],
]);
export function brandboomOrders(format='csv',openTotal='130.00') {
 const rows=[
  ['Order Number','Customer Code 1','SKU Number','Style ID','Option Code','Size','Order Status','Shipment Status','Currency','Order Total','Shipping','Order Date','Quantity','Net Unit Price','Open Quantity','Open Merchandise Total','Buyer Note'],
  ['BB-100','00301','BB-OAT','OAT','Natural','Case','Complete','Partially Shipped','USD','310.00','10.00','2026-10-01','4','65.00','2',openTotal,'Original, exact bytes'],
  ['BB-100','00301','','PEAR','Green','Case','Complete','Partially Shipped','USD','310.00','10.00','2026-10-01','1','40.00','0','',''],
  ['BB-200','00302','','PEAR','Green','Case','Complete','Not Shipped','CAD','120.00','','2026-10-02','3','40.00','','120.00',''],
  ['BB-300','00302','BB-OAT','','','','Invoiced','Shipped','USD','130.00','','2026-10-03','2','65.00','0','0.00',''],
 ];
 const columns={price:'Net Unit Price'};
 if(format==='xlsx') {
  const dateColumn=rows[0].indexOf('Order Date');
  for(const row of rows.slice(1))row[dateColumn]=new Date(row[dateColumn]);
  const {base64}=wizWorkbook('split',{entityOnly:true,entities:{Cover:[['Brandboom order exports']],Details:rows}});
  return {name:'orders.xlsx',base64,sheet:'Details',columns};
 }
 if(format==='xls') return {...companyXls('Orders',rows),columns};
 return {name:'orders.csv',base64:Buffer.from('\uFEFF'+csv(rows)).toString('base64'),columns};
}

export async function brandboomFixture(t, options={}) {
 const {h,pier}=await sparkFixture(t,options);
 const west=await pier.command('party.save',{name:'Cedar West',kind:'customer'});
 await pier.command('item.save',{sku:'PEAR-1',name:'Green pears',unit:'case',packSize:'1'});
 const value=accountValue(west.id,['west','example.test'].join('@'));
 const input={
  tenant:'synthetic-barrow-showroom',
  products:brandboomProducts(),customers:brandboomCustomers(),orders:brandboomOrders(),
  accounts:{'00301':'cedar','00302':'west'},
  skus:{'BB-OAT':'OAT-1','PEAR|Green|Case':'PEAR-1'},
  nativeAccounts:{west:{...value,prices:[...value.prices,{sku:'PEAR-1',unitCents:4100,minQty:1}]}},
 };
 const endpoint='/api/barrow/imports/brandboom';
 const preview=(source=input)=>h.api(endpoint+'/preview',source);
 const apply=(report,source=input,status=200)=>h.api(endpoint+'/apply',{...source,fingerprint:report.fingerprint,reason:'Reviewed source IDs, addresses and open line values.'},{status});
 return {h,pier,input,endpoint,preview,apply};
}

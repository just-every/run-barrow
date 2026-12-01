import { companyXls } from './nuorder-company-fixture.mjs'
import { wizWorkbook } from './wizcommerce-fixture.mjs'

export function pepperiInput(format = 'xlsx') {
  const rows = [
    ['Parent Code', 'Item Code', 'Pepperi ID', 'Description', 'Variant Color', 'Case Quantity', 'Order Multiple'],
    ['', 'PP-OATS', '201', 'Oat granola', '', '', ''],
    ['PP-OATS', 'PP-OATS-B', '202', 'Oat granola', 'Blue', '6', '3'],
    ['', 'PP-TEA', '203', 'Black tea', '', '4', '2'],
  ]
  const items = format === 'xls' ? companyXls('Items', rows) : wizWorkbook('split', {entityOnly: true, entities: {Items: rows}})
  const xml = ({ id, internal, currency, total, qty, item, itemId, unitPrice, subtotal, shipping = '0.00', discount = '0', tax = '0' }) =>
    `<?xml version="1.0" encoding="UTF-8"?>
<SalesTransaction>
  <TransactionHeader>
    <TransactionHeaderFields><WrntyID>${internal}</WrntyID><ExternalID>${id}</ExternalID><Type>Sales Order</Type><Status>Submitted</Status><Date>2026-11-20T13:00:00Z</Date><DeliveryDate>2026-11-25</DeliveryDate></TransactionHeaderFields>
    <AccountFields><AccountExternalID>PP-CEDAR</AccountExternalID><AccountWrntyID>1198</AccountWrntyID><AccountName>Cedar &amp; Co</AccountName></AccountFields>
    <Totals><Currency>${currency}</Currency><SubTotalAfterItemsDiscount>${subtotal}</SubTotalAfterItemsDiscount><ShippingAmount>${shipping}</ShippingAmount><DiscountPercentage>${discount}</DiscountPercentage><TaxPercentage>${tax}</TaxPercentage><GrandTotal>${total}</GrandTotal><Quantity>${qty}</Quantity></Totals>
  </TransactionHeader>
  <TransactionLines>
    <TransactionLine>
      <TransactionLineFields><UnitsQuantity>${qty}</UnitsQuantity><UnitPriceAfterDiscount>${unitPrice}</UnitPriceAfterDiscount><TotalUnitsPriceAfterDiscount>${subtotal}</TotalUnitsPriceAfterDiscount><TransactionWrntyID>${internal}</TransactionWrntyID><TransactionExternalID>${id}</TransactionExternalID><LineNumber>1</LineNumber></TransactionLineFields>
      <ItemFields><ItemExternalID>${item}</ItemExternalID><ItemWrntyID>${itemId}</ItemWrntyID></ItemFields>
    </TransactionLine>
  </TransactionLines>
</SalesTransaction>`
  return {
    tenant: 'synthetic-pepperi-shop',
    items: {name:`pepperi-items.${format}`, base64: items.base64, columns: {id: 'Pepperi ID', increment: 'Order Multiple'}},
    currencyForSymbol: 'USD',
    orders: [
      {name: 'pp-order-12.txt', xml: xml({id:'PP-12', internal:'5512', currency:'$', total:'82.35', qty:'6', item:'PP-OATS-B', itemId:'202', unitPrice:'12.35', subtotal:'74.10', shipping:'8.25'})},
      {name: 'pp-order-13.xml', xml: xml({id:'PP-13', internal:'5513', currency:'CAD', total:'34.40', qty:'4', item:'PP-TEA', itemId:'203', unitPrice:'9.1000', subtotal:'36.40', discount:'10', tax:'5'})},
    ],
    customers: { 'PP-CEDAR': 'cedar' },
    variants: { '202': 'OAT-1', '203': 'TEA-1' },
  }
}

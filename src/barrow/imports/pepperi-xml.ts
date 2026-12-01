import { SaxesParser } from 'saxes'
import { fail, text } from '../model'
import { sourceMoney, sourceQuantity } from './platform-csv'

type Element = { name: string; value: string; children: Element[] }
export type PepperiOrderFile = { name: string; xml: string }

export function readPepperiOrder(file: PepperiOrderFile, currencyForSymbol: string) {
  const name = text(file?.name, 'Pepperi order filename', 200)
  const invalid = (message: string): never => fail('IMPORT_PEPPERI_XML', `${name}: ${message}`, 400)
  if (/[\\/]/.test(name) || typeof file.xml !== 'string' || !file.xml.length)
    invalid('Supply the outbound order XML as text.')

  let root: Element | undefined
  const stack: Element[] = []
  const parser = new SaxesParser({ xmlns: true })
  let elements = 0
  parser.on('error', () => invalid('The order XML is malformed.'))
  parser.on('doctype', () => invalid('XML document types and entities are unsupported.'))
  parser.on('processinginstruction', () => invalid('XML processing instructions are unsupported.'))
  parser.on('xmldecl', declaration => {
    if (declaration.encoding && !/^utf-?8$/i.test(declaration.encoding)) invalid('Export the XML in UTF-8.')
  })
  parser.on('opentag', tag => {
    if (++elements > 10000 || stack.length >= 16) invalid('The order XML is too complex.')
    const element: Element = { name: tag.local, value: '', children: [] }
    const parent = stack.at(-1)
    if (parent) parent.children.push(element)
    else root = element
    stack.push(element)
  })
  const append = (value: string) => {
    const parent = stack.at(-1)
    if (parent) parent.value += value
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => { stack.pop() })
  parser.write(file.xml).close()

  const child = (parent: Element | undefined, ...names: string[]) => {
    const matches = parent?.children.filter(element => names.includes(element.name)) ?? []
    if (matches.length > 1) invalid(`Expected a single ${names.join(' or ')} field group.`)
    return matches[0]
  }
  const scalar = (parent: Element | undefined, ...names: string[]) => {
    const element = child(parent, ...names)
    if (element?.children.length || (element?.value.length ?? 0) > 200)
      invalid(`Expected plain text in ${names[0]}.`)
    return element?.value.trim() ?? ''
  }
  if (root?.name !== 'SalesTransaction') invalid('Expected a Pepperi outbound SalesTransaction document.')
  const header = child(root, 'TransactionHeader')
  const fields = child(header, 'TransactionFields', 'TransactionHeaderFields')
  const account = child(header, 'AccountFields')
  const totals = child(header, 'Totals')
  const externalId = scalar(fields, 'ExternalID')
  const internalId = scalar(fields, 'WrntyID')
  const id = text(externalId || internalId, `${name} transaction ID`, 200)
  const customerExternalId = scalar(account, 'AccountExternalID')
  const customerInternalId = scalar(account, 'AccountWrntyID')
  const customerId = text(customerExternalId || customerInternalId, `${name} customer ID`, 200)
  const sourceCurrency = scalar(totals, 'Currency')
  const currency = /^[A-Z]{3}$/.test(sourceCurrency) ? sourceCurrency : currencyForSymbol
  if (!/^[A-Z]{3}$/.test(currency)) invalid('Set the ISO currency code for this export’s currency symbol.')
  const totalCents = sourceMoney(scalar(totals, 'GrandTotal'), `${name} grand total`)
  const subtotal = scalar(totals, 'SubTotalAfterItemsDiscount')
  const subtotalCents = subtotal ? sourceMoney(subtotal, `${name} subtotal after item discounts`) : undefined
  const shippingCents = sourceMoney(scalar(totals, 'ShippingAmount') || '0', `${name} shipping`)
  const taxCents = sourceMoney(scalar(totals, 'TaxAmount') || '0', `${name} tax`)
  const discountCents = sourceMoney(scalar(totals, 'DiscountAmount') || '0', `${name} order discount`)
  const exportedQuantity = scalar(totals, 'TotalQuantity', 'Quantity')
  const lines = child(root, 'TransactionLines')?.children ?? []
  if (!lines.length || lines.length > 500 || lines.some(line => line.name !== 'TransactionLine'))
    invalid('Supply one to 500 TransactionLine records per order.')

  const errors: string[] = []
  const converted = lines.map((line, index) => {
    const item = child(line, 'ItemFields')
    const lineFields = child(line, 'TransactionLineFields')
    const itemCode = scalar(item, 'ItemExternalID')
    const itemInternalId = scalar(item, 'ItemWrntyID')
    if (!itemCode && !itemInternalId) invalid(`Line ${index + 1} has no Pepperi item reference.`)
    const lineExternalId = scalar(lineFields, 'TransactionExternalID')
    const lineInternalId = scalar(lineFields, 'TransactionWrntyID')
    if ((lineExternalId && externalId && lineExternalId !== externalId) ||
        (lineInternalId && internalId && lineInternalId !== internalId))
      invalid(`Line ${index + 1} refers to a different transaction.`)
    const quantity = sourceQuantity(scalar(lineFields, 'UnitsQuantity'), `${name} line ${index + 1} units`)
    const unitCents = sourceMoney(scalar(lineFields, 'UnitPriceAfterDiscount') || scalar(lineFields, 'UnitPrice'), `${name} line ${index + 1} unit price`)
    const amount = scalar(lineFields, 'TotalUnitsPriceAfterDiscount')
    const lineCents = quantity * unitCents
    if (!Number.isSafeInteger(lineCents) || lineCents > 1000000000000)
      invalid(`Line ${index + 1} exceeds the supported exact cents range.`)
    if (amount && sourceMoney(amount, `${name} line ${index + 1} total`) !== lineCents)
      errors.push(`Order ${id} line ${index + 1} total differs from quantity × unit price.`)
    return { itemCode, itemInternalId, quantity, unitCents, lineCents, row: index + 1, original: {
      ItemExternalID: itemCode, ItemWrntyID: itemInternalId, LineNumber: scalar(lineFields, 'LineNumber'),
      DeliveryDate: scalar(lineFields, 'DeliveryDate'), UOMQuantity: scalar(lineFields, 'UOMQuantity'),
    } }
  })
  const quantity = converted.reduce((sum, line) => sum + line.quantity, 0)
  const lineCents = converted.reduce((sum, line) => sum + line.lineCents, 0)
  const plannedTotalCents = lineCents + shippingCents + taxCents - discountCents
  const declaredQuantity = exportedQuantity ? sourceQuantity(exportedQuantity, `${name} order quantity`) : quantity
  if (declaredQuantity !== quantity)
    errors.push(`Order ${id} exported quantity differs from the sum of its lines.`)
  if (subtotalCents !== undefined && subtotalCents !== lineCents)
    errors.push(`Order ${id} subtotal after item discounts differs from the sum of its lines.`)
  if (plannedTotalCents !== totalCents)
    errors.push(`Order ${id} grand total ${totalCents} does not match the reconciled ${plannedTotalCents} cents.`)

  return {
    id, customerId, currency, totalCents, plannedTotalCents, shippingCents, sourceQuantity: declaredQuantity, errors, lines: converted,
    status: scalar(fields, 'Status'), date: scalar(fields, 'Date'),
    sourceFacts: { externalId, internalId, customerExternalId, customerInternalId, sourceCurrency,
      lineCents, taxCents, discountCents, deliveryDate: scalar(fields, 'DeliveryDate') },
    artifact: { name, xml: file.xml },
  }
}

import { fail, text, type Price } from '../model'
import { binaryWorkbook } from './nuorder-xls'
import { sourceQuantity } from './platform-csv'
import { readPepperiOrder, type PepperiOrderFile } from './pepperi-xml'
import type { PlatformSource } from './sparklayer'
import type { AccountValue } from './validation'
import { workbookSheets } from './wizcommerce'

const columns = { id: 'Item Code', itemCode: 'Item Code', parentCode: 'Parent Code', internalId: 'Pepperi ID', casePack: 'Case Quantity', increment: 'Increment' }
const maxWorkbookBytes = 512 * 1024
const maxOrderBytes = 256 * 1024

export type PepperiInput = {
  tenant: string
  items: { name: string; base64: string; sheet?: string; columns?: Partial<typeof columns> }
  orders: PepperiOrderFile[]
  currencyForSymbol?: string
  customers?: Record<string, string>
  variants?: Record<string, string>
}
type Item = {
  row: number; id: string; itemCode: string; internalId: string; parentCode: string; parent: boolean; sku: string;
  casePack?: number; increment?: number
}
type OrderReport = {
  name: string; id: string; customerId: string; accountId: string; currency: string; status: string; quantity: number;
  lineCount: number; totalCents: number; plannedTotalCents: number; shippingCents: number
}
export type PepperiSource = {
  sheet: string; columns: string[]; items: Item[]; orders: OrderReport[]; errors: string[];
  customers: Array<{ id: string; accountId: string }>
}

async function readItems(file: PepperiInput['items']) {
  const name = text(file?.name, 'Pepperi item workbook filename', 200)
  if (typeof file.base64 !== 'string' || file.base64.length > 4 * Math.ceil(maxWorkbookBytes / 3) || !/\.xlsx?$/i.test(name))
    fail('IMPORT_WORKBOOK', 'Supply a Pepperi XLSX or XLS workbook of at most 512 KiB.', 400)
  const sheets = /\.xls$/i.test(name) ? binaryWorkbook(file) : await workbookSheets(file)
  const sheetName = file.sheet ? text(file.sheet, 'Pepperi worksheet name', 100) : sheets.length === 1 ? sheets[0].sheet : ''
  const sheet = sheets.find(candidate => candidate.sheet === sheetName)
  if (!sheet) fail('IMPORT_SHEET', 'Enter the exact worksheet name from the item export.', 400)
  const [header, ...data] = sheet.data
  if (!header?.length || header.length > 100 || header.some(cell => typeof cell !== 'string' || !cell.trim() || cell.length > 100) || new Set(header).size !== header.length)
    fail('IMPORT_COLUMNS', 'The item export needs distinct, nonempty column headings.', 400)
  if (data.length > 500) fail('IMPORT_ROWS', 'Supply at most 500 item rows per workbook.', 400)
  const headings = header as string[]
  const selection = { ...columns, ...file.columns }
  for (const [key, heading] of Object.entries(file.columns ?? {}))
    if (!Object.hasOwn(columns, key) || !headings.includes(heading))
      fail('IMPORT_COLUMNS', `Item mapping ${key} must name an exact workbook heading.`, 400)
  if (!headings.includes(selection.id))
    fail('IMPORT_COLUMNS', `The item key column "${selection.id}" is missing. Select a column from your export.`, 400)

  const rows = data.flatMap((cells, index) => {
    if (!cells.some(cell => cell != null && cell !== '')) return []
    const row = index + 2
    const field = (key: keyof typeof columns) => {
      const value = cells[headings.indexOf(selection[key])]
      if (value == null) return ''
      if (typeof value !== 'string' && typeof value !== 'number')
        fail('IMPORT_CELL', `Item row ${row} ${selection[key]} requires text or a number.`, 400)
      if (String(value).length > 200) fail('IMPORT_CELL', `Item row ${row} ${selection[key]} exceeds 200 characters.`, 400)
      return String(value).trim()
    }
    const id = text(field('id'), `Item row ${row} key`, 200)
    const rules: Pick<Price, 'casePack' | 'increment'> = {}
    for (const key of ['casePack', 'increment'] as const) {
      const value = field(key).replace(/\.0+$/, '')
      if (!value || value === '0') continue
      const quantity = sourceQuantity(value, `Item row ${row} ${selection[key]}`)
      if (quantity > 10000) fail('IMPORT_QUANTITY', `Item row ${row} ${selection[key]} exceeds 10000 units.`, 400)
      rules[key] = quantity
    }
    return [{ row, id, itemCode: field('itemCode'), internalId: field('internalId'), parentCode: field('parentCode'), ...rules }]
  })
  if (!rows.length) fail('IMPORT_EMPTY', 'Supply at least one Pepperi item row.', 400)
  const keys = [rows.map(row => row.id), rows.map(row => row.itemCode).filter(Boolean), rows.map(row => row.internalId).filter(Boolean)]
  if (keys.some(values => new Set(values).size !== values.length))
    fail('IMPORT_DUPLICATE', 'Pepperi item keys and item codes must be unique in the export.', 400)
  const selected = new Set(Object.values(selection))
  const unprojected = headings.filter(heading => !selected.has(heading))
  return { sheet: sheet.sheet, headings, rows, unprojected, otherSheets: sheets.filter(candidate => candidate !== sheet).map(candidate => candidate.sheet), artifact: { name, base64: file.base64 } }
}

function mapping(input: unknown, label: string) {
  if (input === undefined) return new Map<string, string>()
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 500)
    fail('IMPORT_MAPPING', `Supply ${label} mappings as source keys and exact Barrow IDs.`, 400)
  const pairs = Object.entries(input).map(([key, value]) => [text(key, `${label} source key`, 200), text(value, `${label} target`, 160)] as const)
  const mappings = new Map(pairs)
  if (mappings.size !== pairs.length) fail('IMPORT_MAPPING', `The ${label} mappings repeat a source key.`, 400)
  return mappings
}

export async function parsePepperi(input: PepperiInput): Promise<PlatformSource> {
  const tenant = text(input?.tenant, 'Source tenant', 100)
  const customerMap = mapping(input.customers, 'customer')
  const variantMap = mapping(input.variants, 'variant')
  const symbol = input.currencyForSymbol === undefined ? '' : text(input.currencyForSymbol, 'Currency for symbols', 3)
  if (symbol && !/^[A-Z]{3}$/.test(symbol)) fail('IMPORT_CURRENCY', 'Enter a three-letter ISO currency code.', 400)
  if (!Array.isArray(input.orders) || !input.orders.length || input.orders.length > 30)
    fail('IMPORT_SOURCE', 'Supply one to 30 Pepperi outbound order XML files.', 400)
  const encoder = new TextEncoder()
  const orderBytes = input.orders.reduce((size, file) => size + (typeof file?.xml === 'string' ? encoder.encode(file.xml).length : 0), 0)
  if (orderBytes > maxOrderBytes) fail('IMPORT_SIZE', 'The order XML files exceed 256 KiB in total.', 400)

  const workbook = await readItems(input.items)
  const parentCodes = new Set(workbook.rows.map(row => row.parentCode).filter(Boolean))
  const errors: string[] = []
  const usedSkus = new Set<string>()
  const items = workbook.rows.map((row): Item => {
    const parent = parentCodes.has(row.itemCode || row.id)
    const sku = parent ? '' : variantMap.get(row.id) ?? ''
    if (row.parentCode && parent) errors.push(`Item ${row.id} is both a parent style and a child variant.`)
    if (!parent && !sku) errors.push(`Map Pepperi variant ${row.id} to a Barrow SKU.`)
    if (sku && usedSkus.has(sku)) errors.push(`Barrow SKU ${sku} is mapped to more than one Pepperi variant.`)
    if (sku) usedSkus.add(sku)
    return { ...row, parent, sku }
  })
  const itemCodes = new Map(items.filter(item => item.itemCode).map(item => [item.itemCode, item]))
  const itemIds = new Map(items.map(item => [item.id, item]))
  const internalIds = new Map(items.filter(item => item.internalId).map(item => [item.internalId, item]))
  const files = input.orders.map(file => readPepperiOrder(file, symbol))
  const symbols = new Set(files.map(file => file.sourceFacts.sourceCurrency).filter(value => value && !/^[A-Za-z]{3}$/.test(value)))
  if (symbols.size > 1) fail('IMPORT_CURRENCY', 'Split files with different currency symbols into separate Pepperi batches.', 400)
  if (files.reduce((count, file) => count + file.lines.length, 0) > 500)
    fail('IMPORT_ROWS', 'Supply at most 500 combined Pepperi order lines.', 400)
  const docIds = new Set<string>()
  const customers = new Map<string, string>()
  const documents: PlatformSource['documents'] = []
  const orders = files.map(file => {
    const { id, customerId, currency, sourceQuantity, totalCents, plannedTotalCents, shippingCents, status, date, sourceFacts } = file
    for (const [kind, key] of [['display', id], ['external', sourceFacts.externalId], ['internal', sourceFacts.internalId]]) {
      if (key && docIds.has(`${kind}:${key}`)) fail('IMPORT_DUPLICATE', `The batch repeats Pepperi order ${id}.`, 400)
      if (key) docIds.add(`${kind}:${key}`)
    }
    const accountId = customerMap.get(customerId) ?? ''
    customers.set(customerId, accountId)
    const lines = file.lines.flatMap(line => {
      const byCode = itemCodes.get(line.itemCode)
      const byId = internalIds.get(line.itemInternalId)
      const item = byCode ?? byId
      if (item && ((item.itemCode && line.itemCode && item.itemCode !== line.itemCode) ||
          (item.internalId && line.itemInternalId && item.internalId !== line.itemInternalId))) {
        errors.push(`Order ${id} has conflicting Pepperi item references on line ${line.row}.`)
        return []
      }
      if (!item || item.parent) {
        errors.push(`Order ${id} line ${line.row} references ${line.itemCode || line.itemInternalId}, which has no sellable item row.`)
        return []
      }
      return item.sku ? [{
        sku: item.sku, quantity: line.quantity, unitCents: line.unitCents, row: line.row, original: line.original,
      }] : []
    })
    errors.push(...file.errors)
    if (accountId && lines.length === file.lines.length && !file.errors.length)
      documents.push({ id, accountId, type: 'order', currency, totalCents: plannedTotalCents, shippingCents, status, date, tracking: '', sourceFacts, lines, originals: [] })
    return { name: file.artifact.name, id, customerId, accountId, currency, status, quantity: sourceQuantity, lineCount: file.lines.length, totalCents, plannedTotalCents, shippingCents }
  })
  for (const [id, accountId] of customers) if (!accountId) errors.push(`Map Pepperi customer ${id} to a Barrow account.`)
  for (const [id] of customerMap) if (!customers.has(id)) errors.push(`Customer mapping ${id} has no corresponding order in this batch.`)
  for (const [id] of variantMap) if (!itemIds.has(id) || itemIds.get(id)?.parent) errors.push(`Variant mapping ${id} has no sellable workbook row.`)

  const retainedFields = [...new Set(files.flatMap(file => [...file.retainedFields]))].sort()
  const reportedFields = retainedFields.slice(0, 30).map(path => `Order field “${path}” is retained in the XML only.`)
  if (retainedFields.length > reportedFields.length)
    reportedFields.push(`${retainedFields.length - reportedFields.length} additional field paths are retained in the original XML only.`)
  return {
    system: 'pepperi', tenant, documents, lists: [], artifacts: [workbook.artifact, ...files.map(file => file.artifact)],
    pepperi: { sheet: workbook.sheet, columns: workbook.headings, items, orders, errors, customers: [...customers].map(([id, accountId]) => ({ id, accountId })) },
    rejectedFields: [...workbook.unprojected.map(heading => `Item column “${heading}” is retained in the workbook only.`),
      ...workbook.otherSheets.map(sheet => `Worksheet “${sheet}” is retained in the workbook only.`), ...reportedFields],
    scope: { from: null, to: null, filters: [], fullTenant: false }, incomplete: true,
    missing: ['Only the uploaded items and orders are included. Set up customer accounts and current price books separately in Accounts or with the Move in trade-account CSV.',
      'These exports supply no saved lists.'],
  }
}

export function checkPepperiTargets(source: PepperiSource, accounts: Map<string, AccountValue>, errors: string[]) {
  errors.push(...source.errors)
  const targets = new Set([...accounts.values()].flatMap(account => account.prices.map(price => price.sku)))
  const mapped = source.items.filter(item => item.sku && targets.has(item.sku))
  for (const item of source.items)
    if (item.sku && !targets.has(item.sku)) errors.push(`Mapped SKU ${item.sku} for Pepperi item ${item.id} has no current Barrow account price.`)
  return {
    accounts: [...accounts].map(([id, account]) => ({ id, name: account.name })),
    skus: [...targets].sort(),
    mapped,
  }
}

import { companyEmail } from '../company-policy'
import { locationValue, type LocationValue } from '../locations'
import { fail, Problem } from '../model'
import { binaryWorkbook } from './nuorder-xls'

export type BrandboomWorkbook = { name: string; base64: string }

type AddressKind = 'bill-to' | 'ship-to'
type Card = {
 row: number
 name: string
 email: string
 rank: number
}
export type BrandboomAddress = { row: number; subCode: string; kind: AddressKind; value: LocationValue }
type Customer = { code: string; cards: Card[]; addresses: BrandboomAddress[] }

const columns = {
 type: ['type'],
 code: ['customercode1', 'customercode'],
 subCode: ['customercode2', 'subcode'],
 name: ['addressname'],
 email: ['email', 'emailaddress', 'buyeremail'],
 line1: ['street1', 'address1'],
 line2: ['street2', 'address2'],
 city: ['city'],
 state: ['state', 'stateprovince'],
 zip: ['zip', 'zipcode', 'postalcode', 'zippostalcode'],
 country: ['country', 'countrycode'],
}
const headerKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
const cardKinds: Record<string, AddressKind[]> = { B: ['bill-to'], S: ['ship-to'], '': ['bill-to', 'ship-to'] }
const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

export function parseBrandboomCustomers(workbook: BrandboomWorkbook) {
 const sheets = binaryWorkbook(workbook).filter(sheet => sheet.data.some(row => row.some(cell => cell.trim())))
 if (sheets.length !== 1) fail('BRANDBOOM_SHEET', 'Use the single customer worksheet from Brandboom’s Download Customers export.', 400)
 const data = sheets[0].data
 const headerRow = data.findIndex(row => row.some(cell => cell.trim()))
 const headers = data[headerRow].map(cell => cell.trim())
 if (headers.some(header => /password|credential|secret|token|session/i.test(header)))
  fail('BRANDBOOM_COLUMNS', 'Remove authentication material from the workbook before upload.', 400)

 const keys = headers.map(headerKey)
 const indices = Object.fromEntries(Object.entries(columns).map(([field, aliases]) => {
  const matches = keys.flatMap((key, index) => aliases.includes(key) ? [index] : [])
  if (matches.length > 1) fail('BRANDBOOM_COLUMNS', `The workbook has multiple columns for ${field}. Keep one.`, 400)
  return [field, matches[0] ?? -1]
 })) as Record<keyof typeof columns, number>
 if ((['type', 'code', 'name', 'email'] as const).some(field => indices[field] < 0))
  fail('BRANDBOOM_COLUMNS', 'Expected Brandboom customer columns Type, Customer Code 1, Address Name and Email.', 400)
 const mapped = new Set(Object.values(indices))
 const retainedColumns = new Set(headers.filter((header, index) => header && !mapped.has(index)))

 const customers = new Map<string, Customer>()
 const cardsSeen = new Map<string, { row: number; cells: string }>()
 const errors: string[] = [], warnings: string[] = []
 let rows = 0, repeatedRows = 0, sourceLocations = 0, repeatedLocations = 0, skippedAddresses = 0
 for (const [offset, row] of data.slice(headerRow + 1).entries()) {
  const cells = row.map(cell => cell.trim())
  if (!cells.some(Boolean)) continue
  cells.forEach((cell, index) => {
   if (cell && !headers[index]) retainedColumns.add(`Unnamed column ${index + 1}`)
  })
  rows++
  const number = headerRow + offset + 2
  const get = (field: keyof typeof columns) => cells[indices[field]] ?? ''
  const code = get('code'), subCode = get('subCode'), type = get('type').toUpperCase()
  if (!code || code.length > 100 || subCode.length > 100 || /[\u0000-\u001f\u007f]/u.test(code + subCode)) {
   errors.push(`Row ${number}: enter a Customer Code 1 and use at most 100 characters per customer code.`)
   continue
  }
  if (!Object.hasOwn(cardKinds, type)) {
   errors.push(`Row ${number} (${code}): Type must be B, S or blank.`)
   continue
  }
  const key = JSON.stringify([code, subCode, type])
  const rowText = JSON.stringify(Array.from({ length: Math.max(headers.length, cells.length) }, (_, index) => cells[index] ?? ''))
  const prior = cardsSeen.get(key)
  if (prior) {
   if (prior.cells === rowText) {
    repeatedRows++
    warnings.push(`Row ${number} (${code}): identical to row ${prior.row}; counted once.`)
   } else {
    errors.push(`Row ${number} (${code}): conflicts with row ${prior.row} for the same Type and Customer Code 2. Correct the cards or give distinct locations their own sub-codes.`)
   }
   continue
  }
  cardsSeen.set(key, { row: number, cells: rowText })
  let customer = customers.get(code)
  if (!customer) {
   customer = { code, cards: [], addresses: [] }
   customers.set(code, customer)
  }
  const name = get('name'), email = companyEmail(get('email'))
  if (email && (email.length > 254 || !validEmail.test(email) || /[\u0000-\u001f\u007f]/u.test(email)))
   errors.push(`Row ${number} (${code}): correct the invalid Email value.`)
  customer.cards.push({ row: number, name, email, rank: type === 'B' ? 0 : type === '' ? 1 : 2 })

  const address = { name, line1: get('line1'), line2: get('line2'), city: get('city'), state: get('state'), zip: get('zip') }
  const country = headerKey(get('country'))
  const kinds = cardKinds[type]
  try {
   if (!country && !Object.values(address).slice(1).some(Boolean)) {
    warnings.push(`Row ${number} (${code}): no address supplied.`)
    continue
   }
   sourceLocations += kinds.length
   if (country && !['us', 'usa', 'unitedstates', 'unitedstatesofamerica'].includes(country))
    fail('BRANDBOOM_ADDRESS', 'Only US locations can be loaded into Barrow.', 400)
   for (const kind of kinds) {
    const value = locationValue(kind, address)
    const previous = customer.addresses.find(place => place.kind === kind && place.subCode === subCode)
    if (previous) {
     if (JSON.stringify(previous.value) === JSON.stringify(value)) {
      repeatedLocations++
      warnings.push(`Row ${number} (${code}): repeats the ${kind} address from row ${previous.row}.`)
     } else
      errors.push(`Row ${number} (${code}): ${kind} address conflicts with row ${previous.row}; use distinct Customer Code 2 values.`)
    } else {
     customer.addresses.push({ row: number, subCode, kind, value })
    }
   }
  } catch (cause) {
   if (!(cause instanceof Problem)) throw cause
   skippedAddresses += kinds.length
   warnings.push(`Row ${number} (${code}): address retained in the workbook only. ${cause.message}`)
  }
 }
 if (!rows) fail('BRANDBOOM_EMPTY', 'The customer workbook contains no data rows.', 400)
 const parsed = [...customers.values()].map(({ code, cards, addresses }) => {
  const name = [...cards].sort((a, b) => a.rank - b.rank).find(card => card.name)?.name ?? ''
  for (const card of cards) {
   if (card.name && card.name !== name && !addresses.some(address => address.row === card.row))
    warnings.push(`Row ${card.row} (${code}): Address Name retained in the workbook only.`)
  }
  return {
   code,
   name,
   emails: [...new Set(cards.map(card => card.email).filter(Boolean))].sort(),
   rows: cards.map(card => card.row),
   addresses,
  }
 })
 return {
  rows, repeatedRows, sourceLocations, repeatedLocations, skippedAddresses, retainedColumns: [...retainedColumns],
  errors, warnings, customers: parsed,
 }
}

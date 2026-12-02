import { companyEmail, type CompanyPolicy } from '../company-policy'
import { locationValue } from '../locations'
import { fail, Problem, text } from '../model'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import { nuorderTable, type NuorderTable } from './nuorder'
import { stableId } from './validation'

export type BrandAdminInput = {
 layout: 'brand-admin'
 buyerAccess: Record<string, { state: 'active'; policy: CompanyPolicy } | { state: 'inactive' }>
 accounts: Record<string, { id: string; pierCustomerId: string; email: string }>
}
export type Omission = { entity: 'buyers' | 'locations' | 'buyerRepAssignments'; row: number; sourceId: string; reason: string }
const addressColumns = ['ADDRESS TYPE', 'ADDRESS DESCRIPTION', 'ADDRESS LINE 1', 'ADDRESS LINE 2',
 'ADDRESS CITY', 'ADDRESS STATE', 'ADDRESS ZIP', 'ADDRESS COUNTRY', 'BILLING CODE', 'SHIPPING CODE',
 'DEFAULT BILLING', 'DEFAULT SHIPPING']
const companyColumns = ['COMPANY CODE', 'NAME', 'CURRENCY CODE', 'ACTIVE', 'PAYMENT TERMS', 'PRICE SHEET']
const buyerColumns = ['CUSTOMER CODE', 'NAME', 'EMAIL']

export function sourceEmail(value: unknown) {
 const email = companyEmail(text(value, 'Source email', 254))
 if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('IMPORT_EMAIL', 'Supply a valid exact source email.', 400)
 return email
}
export function sourceTerms(value: string) {
 const terms = /^(?:Net ?)?(\d{1,3})$/i.exec(value)
 if (!terms || Number(terms[1]) > 365) fail('IMPORT_TERMS', 'Payment Terms must name Net 0 through Net 365; credit status is retained only.', 400)
 return Number(terms[1])
}
export function companyCurrency(value: string, row: number) {
 if (!['USD', 'CAD', 'EUR', 'GBP'].includes(value)) fail('IMPORT_CURRENCY', `Company row ${row} needs an explicit supported ISO currency.`, 400)
 return value
}
export function checkSourceHeaders(headers: string[]) {
 if (headers.some(column => /password|credential|secret|token|session/i.test(column))) fail('IMPORT_AUTHORITY', 'Remove authentication material from the supplied export.', 400)
}

async function readExport(file: NuorderTable, required: string[], kind: string) {
 const rows = await nuorderTable(file)
 if (!rows.length || file.columns) fail('IMPORT_COLUMNS', `Supply the populated Brand Admin ${kind} export with its original headers.`, 400)
 const headers = Object.keys(rows[0].fields)
 checkSourceHeaders(headers)
 const missing = required.filter(key => !headers.includes(key))
 if (missing.length) fail('IMPORT_COLUMNS', `Missing ${kind} columns: ${missing.join(', ')}.`, 400)
 return rows
}

export async function parseBrandAdmin(input: BrandAdminInput & { companies: NuorderTable; buyers: NuorderTable }) {
 if (!input.buyerAccess || typeof input.buyerAccess !== 'object' || Array.isArray(input.buyerAccess)) {
  fail('IMPORT_ACCESS', 'Supply an explicit buyerAccess object based on reviewed source access.', 400)
 }
 const [companyRows, buyerRows] = await Promise.all([
  readExport(input.companies, ['COMPANY CODE', 'NAME', 'CURRENCY CODE', 'ACTIVE'], 'companies'),
  readExport(input.buyers, buyerColumns, 'buyers'),
 ])
 const companies = new Map<string, ReturnType<typeof company>>(), companyFacts = new Map<string, string>()
 const locations = new Map<string, ReturnType<typeof place>>(), defaults = new Set<string>()
 const buyers = new Map<string, {code:string; email:string; name:string; row:number; state?:'active'|'inactive'; policy?:CompanyPolicy}>()
 const errors: string[] = [], omissions: Omission[] = []
 const value = (f: Record<string, string>, key: string) => f[key]?.trim() ?? ''

 function company(f: Record<string, string>, row: number, code: string) {
  const target = Object.hasOwn(input.accounts ?? {}, code) ? input.accounts[code] : undefined
  if (!target) errors.push(`Customer ${code} needs an explicit account, contact email and Pier customer mapping`)
  for (const field of ['DEFAULT DISCOUNT','SURCHARGE']) {
   const adjustment = value(f,field)
   if (adjustment && !/^0+(?:\.0+)?%?$/.test(adjustment)) {
    errors.push(`Customer ${code} has a source ${field} that changes prices. This import cannot activate those adjusted prices.`)
   }
  }
  const active = value(f, 'ACTIVE').toUpperCase()
  if (active !== 'Y' && active !== 'N') fail('IMPORT_FIELD', `Company row ${row} ACTIVE must be Y or N.`, 400)
  return {
   code, name: text(f.NAME, 'Customer name', 160), email: target ? sourceEmail(target.email) : '',
   currency: companyCurrency(value(f, 'CURRENCY CODE'), row),
   termsDays: sourceTerms(value(f, 'PAYMENT TERMS')), priceList: value(f, 'PRICE SHEET'),
   archived: active === 'N', rep: '', catalogs: [] as string[],
   accountId: target ? stableId(target.id) : '', pierCustomerId: target ? stableId(target.pierCustomerId, 'Pier customer') : '',
  }
 }
 function place(f: Record<string, string>, code: string, kind: 'bill-to' | 'ship-to', sourceId: string) {
  if (!['US', 'USA', 'UNITED STATES'].includes(value(f, 'ADDRESS COUNTRY').toUpperCase())) {
   fail('ADDRESS', 'Barrow only supports US delivery and billing addresses.', 400)
  }
  const flag = value(f, kind === 'bill-to' ? 'DEFAULT BILLING' : 'DEFAULT SHIPPING').toUpperCase()
  if (!['', 'Y', 'N'].includes(flag)) fail('ADDRESS', 'The source default marker must be Y, N or blank.', 400)
  return { code, sourceId, kind, isDefault: flag === 'Y', value: locationValue(kind, {
   name: value(f, 'ADDRESS DESCRIPTION') || value(f, 'ADDRESS LINE 1'),
   line1: value(f, 'ADDRESS LINE 1'), line2: value(f, 'ADDRESS LINE 2'),
   city: value(f, 'ADDRESS CITY'), state: value(f, 'ADDRESS STATE'), zip: value(f, 'ADDRESS ZIP'),
  }) }
 }

 for (const { fields, row } of companyRows) {
  const code = text(fields['COMPANY CODE'], 'Company code', 100)
  const facts = canonicalJson(Object.fromEntries(Object.entries(fields).filter(([key]) => !addressColumns.includes(key) && key !== 'ADDRESS PHONE')))
  if (!companies.has(code)) {
   companies.set(code, company(fields, row, code))
   companyFacts.set(code, facts)
  } else if (companyFacts.get(code) !== facts) errors.push(`Company row ${row} changes company fields for ${code}`)
  if (![...addressColumns, 'ADDRESS PHONE'].some(key => value(fields, key))) continue
  const type = value(fields, 'ADDRESS TYPE').toUpperCase() || 'BOTH'
  const kinds = ({ BOTH: ['bill-to', 'ship-to'], BILLING: ['bill-to'], SHIPPING: ['ship-to'] } as const)[type as 'BOTH' | 'BILLING' | 'SHIPPING']
  if (!Array.isArray(kinds)) {
   omissions.push({ entity: 'locations', row, sourceId: code, reason: 'Unrecognized address type; retain the source row' })
   continue
  }
  for (const kind of kinds) {
   const sourceId = value(fields, kind === 'bill-to' ? 'BILLING CODE' : 'SHIPPING CODE')
    || 'address-' + sha256(canonicalJson(['ADDRESS LINE 1','ADDRESS LINE 2','ADDRESS CITY','ADDRESS STATE','ADDRESS ZIP','ADDRESS COUNTRY'].map(key => value(fields,key))))
   try {
    const location = place(fields, code, kind, text(sourceId, 'Source address code', 100))
    const key = JSON.stringify([code, kind, sourceId]), defaultKey = JSON.stringify([code, kind])
    const prior = locations.get(key)
    if (prior) {
     if (canonicalJson(prior) !== canonicalJson(location)) errors.push(`Company row ${row} conflicts with address ${sourceId} of ${code}`)
     omissions.push({ entity: 'locations', row, sourceId, reason: 'Repeated source address' })
     continue
    }
    if (location.isDefault && defaults.has(defaultKey)) errors.push(`Company row ${row} repeats the default ${kind} of ${code}`)
    if (location.isDefault) defaults.add(defaultKey)
    locations.set(key, location)
   } catch (error) {
    if (!(error instanceof Problem)) throw error
    omissions.push({ entity: 'locations', row, sourceId: sourceId || code, reason: error.message })
   }
  }
 }
 for (const { fields, row } of buyerRows) {
  const code = text(fields['CUSTOMER CODE'], 'Buyer customer code', 100)
  const email = sourceEmail(fields.EMAIL), name = text(fields.NAME, 'Buyer name', 120), sourceId = `${code} / row ${row}`
  for (const column of Object.keys(fields).filter(key => /^SALES REP \d+\s*$/i.test(key) && value(fields,key))) {
   omissions.push({entity:'buyerRepAssignments',row,sourceId,reason:`${column.trim()} retained only; Barrow assigns reps at company scope`})
  }
  const prior = buyers.get(email)
  if (prior) {
   if (prior.code !== code || prior.name !== name || canonicalJson(buyerRows.find(entry => entry.row === prior.row)!.fields) !== canonicalJson(fields)) {
    errors.push(`Buyer row ${row} conflicts with buyer row ${prior.row}; resolve the exact-email identity`)
   }
   omissions.push({ entity: 'buyers', row, sourceId, reason: 'Repeated source buyer email' })
   continue
  }
  const access = Object.hasOwn(input.buyerAccess, email) ? input.buyerAccess[email] : undefined
  if (access !== undefined && !['active', 'inactive'].includes(access?.state)) fail('IMPORT_ACCESS', 'Buyer access must be reviewed as active or inactive.', 400)
  const target = companies.get(code)
  if (!target) errors.push(`Buyer row ${row} names unknown company ${code}`)
  const reason = target?.archived ? 'Source company is archived' : !access ? 'Export does not establish current access; owner verification absent'
   : access.state === 'inactive' ? 'Reviewed source buyer is inactive' : null
  if (reason) omissions.push({ entity: 'buyers', row, sourceId, reason })
  buyers.set(email, { code, email, name, row, ...(!reason && access?.state === 'active' ? { state: 'active', ...(access.policy === undefined ? {} : {policy:access.policy}) } : {}) })
 }
 for (const email of Object.keys(input.buyerAccess)) {
  if (!buyers.has(email)) errors.push('A buyerAccess entry has no exact email in the buyer export')
 }
 const rejectedFields = [
  ...Object.keys(companyRows[0].fields).filter(key => ![...companyColumns, ...addressColumns].includes(key)).map(key => `companies: ${key} retained only`),
  ...Object.keys(buyerRows[0].fields).filter(key => !buyerColumns.includes(key)).map(key => `buyers: ${key} retained only`),
 ]
 return { companies: [...companies.values()], buyers: [...buyers.values()], locations: [...locations.values()],
  errors, rejectedFields, companyRows: companyRows.length, buyerRows: buyerRows.length, omissions }
}

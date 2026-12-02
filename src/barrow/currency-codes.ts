// Currencies accepted for new price books. AUD is readable on historical records.
export const bookCurrencies = {
 USD: 'US dollars',
 CAD: 'Canadian dollars',
 EUR: 'Euros',
 GBP: 'British pounds',
 NZD: 'New Zealand dollars',
} as const

export type BookCurrency = keyof typeof bookCurrencies
export type RecordedCurrency = BookCurrency | 'AUD'

export const bookCurrencyCodes = Object.keys(bookCurrencies) as BookCurrency[]
export const recordedCurrencyCodes: RecordedCurrency[] = [...bookCurrencyCodes, 'AUD']

export function isBookCurrency(value: unknown): value is BookCurrency {
 return typeof value === 'string' && Object.hasOwn(bookCurrencies, value)
}

export function isRecordedCurrency(value: unknown): value is RecordedCurrency {
 return value === 'AUD' || isBookCurrency(value)
}

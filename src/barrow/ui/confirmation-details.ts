import type { Confirmation, LineChange } from '../confirmations'
import type { RecordedCurrency } from '../currency-codes'
import { money } from './types'

export function lineChangeText(change: LineChange, currency: RecordedCurrency, showAmounts = true) {
 const { line, sku, unit, before, after } = change
 const same = before.quantity === after.quantity
 const quantity = same ? String(after.quantity) : `${before.quantity} → ${after.quantity}`
 const amounts = showAmounts ? ` · ${money(before.lineCents, currency)} → ${money(after.lineCents, currency)}` : ''
 return `line ${line + 1} ${sku} ${quantity} ${unit ?? 'units'}${same ? ' (quantity unchanged)' : ''}${amounts}`
}

export function confirmationChange({ changes, revises, currency, priceDisplay }: Pick<Confirmation['snapshot'], 'changes' | 'revises' | 'currency' | 'priceDisplay'>) {
 if (!changes?.length) return ''
 const label = revises ? `Revises C${revises}` : 'Earlier confirmation not recorded'
 return `${label}: ${changes.map(change => lineChangeText(change, currency ?? 'AUD', priceDisplay?.confirmation !== 'retail')).join(' · ')}`
}

import type { Line } from './model'
import type { Promotion } from './promotion-pricing'

export type OfflineDraftBasis = {
 creditRevision: string | null
 termsDays: number
 promotions: Promotion[]
}

export type OfflineDraft = {
 key: string
 actorId: string
 accountId: string
 profileId?: string
 reference: string
 deliveryLocation: string
 shipToId?: string
 requestedDate?: string
 cancelAfter?: string
 instructions?: string
 lines: {sku: string; quantity: number; buyerSku?: string}[]
 currency: string
 creditRevision: string | null
 /** Older device queues did not record the effective terms. */
 termsDays?: number
 prices: ReturnType<typeof offlinePrices>
}

export function offlinePrices(lines: Line[]) {
 return lines.map(({sku,itemId,unit,unitCents,lineCents}) => ({sku,itemId,unit,unitCents,lineCents:lineCents!}))
}

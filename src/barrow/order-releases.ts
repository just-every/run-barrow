import type { Bindings } from '../auth.server'
import { commit, digest } from './access'
import { account } from './accounts'
import { requireActiveAccount } from './account-profile'
import { resolveBuyingProfile } from './buying-profiles'
import { companyOrderScope } from './company-access'
import { requireCompanyRight } from './company-policy'
import { fail, Problem, requirePerson, requireSupplier, supplier, supplierDate, text, type Account, type Actor, type Order } from './model'
import { buildOrderDraft, nextNumber, orderCommand, orderDraftStatements } from './orders'
import { catalogue } from './pier'
import { deliveryOptions, deliveryTotal, selectDelivery, shippingGuard } from './shipping'
import { staffCommandGate } from './staff-access'
import { prepareLines } from './unit-lines'
import { quantityMicro } from './units'
import { termsAtSubmission } from './sales-terms'
import { now } from './clock'

export type ReleaseGroupLink = {
 id: string
 reference: string
 position: number
 count: number
 minimumCents: number
 requestHash: string
 pendingSubmission?: true
}

type ReviewedRelease = {
 reference: string
 requestedDate: string
 cancelAfter: string
 shipTo: NonNullable<Order['shipTo']>
 lines: Order['lines']
 merchandiseCents: number
 minimumCents: number
 shipping: Awaited<ReturnType<typeof deliveryOptions>>
}

export type ReleaseReview = {
 releases: ReviewedRelease[]
 currency: NonNullable<Order['currency']>
 fingerprint: string
}

export type ReleaseGroup = {
 id: string
 reference: string
 count: number
 orders: (Pick<Order, 'id' | 'status' | 'reference' | 'shipTo' | 'requestedDate' | 'cancelAfter' | 'currency' | 'totalCents' | 'delivery'> & {position: number})[]
 problems: {orderId: string; message: string}[]
}

const maxReleases = 8

export function releaseGroupLink(order: Order) {
 const { releaseGroup } = order
 if (!releaseGroup) return undefined
 const { requestHash, pendingSubmission, ...link } = releaseGroup
 return link
}

async function groupOrders(env: Bindings, actor: Actor, groupId: string) {
 const scope = companyOrderScope(actor)
 return (await env.DB.prepare(`SELECT value_json FROM bw_orders
  WHERE json_extract(value_json,'$.releaseGroup.id')=?
   AND json_extract(value_json,'$.status')<>'superseded'${scope.sql}
  ORDER BY json_extract(value_json,'$.releaseGroup.position')`)
  .bind(groupId, ...scope.values).all<{value_json:string}>()).results.map(row => JSON.parse(row.value_json) as Order)
}

function summarize(orders: Order[], problems: ReleaseGroup['problems'] = []): ReleaseGroup {
 const group = orders[0]?.releaseGroup
 if (!group) fail('NOT_FOUND', 'Release group not found.', 404)
 return { id: group.id, reference: group.reference, count: group.count, problems, orders: orders.map(order => {
  const { id, status, reference, shipTo, requestedDate, cancelAfter, currency, totalCents, delivery } = order
  return { id, status, reference, shipTo, requestedDate, cancelAfter, currency, totalCents, delivery, position: order.releaseGroup!.position }
 }) }
}

export async function readReleaseGroup(env: Bindings, actor: Actor, id: string) {
 requirePerson(actor)
 return summarize(await groupOrders(env, actor, text(id, 'Release group', 64)))
}

type Allocation = {sku: string; unit?: string; quantity: number; buyerSku?: string}

const allocationKey = (line: Allocation) => JSON.stringify([line.sku, line.unit])

function allocations(value: unknown, profile: Account['buyingProfile']): Allocation[] {
 if (!Array.isArray(value) || !value.length || value.length > 100) fail('LINES', 'Choose between one and 100 lines.', 400)
 if (value.some(line => line?.profileId !== undefined && line.profileId !== (profile?.id ?? '') || line?.brandId !== undefined && line.brandId !== profile?.brandId))
  fail('SELLER_MIX', 'Every cart and release line must belong to the selected buying profile.')
 const lines = value.map(line => ({
  sku: text(line?.sku, 'SKU', 100), quantity: Number(quantityMicro(line?.quantity)) / 1000000,
  ...(line?.unit === undefined ? {} : { unit: text(line.unit, 'Selling unit', 32) }),
  ...(line?.buyerSku ? { buyerSku: text(line.buyerSku, 'Buyer SKU', 60) } : {}),
 }))
 return lines
}

function indexAllocations(lines: Allocation[]) {
 const indexed = new Map(lines.map(line => [allocationKey(line), line]))
 if (indexed.size !== lines.length) fail('LINES', 'List each SKU and selling unit once in the cart or release.', 400)
 return indexed
}

async function reviewReleases(env: Bindings, actor: Actor, p: any, firstId?: string) {
 const base = await account(env.DB, actor, text(p.accountId, 'Account'))
 const { selected } = await resolveBuyingProfile(env.DB, actor, base, p.profileId ?? base.buyingProfile?.id)
 requireActiveAccount(selected)
 await requireCompanyRight(env.DB, actor, selected.id, 'purchaser')
 const available = await catalogue(env, selected)
 const baseUnits = new Map(available.items.map(item => [item.sku, item.unit]))
 const normalized = (input: unknown) => allocations(input, selected.buyingProfile).map(line => ({ ...line, unit: line.unit ?? baseUnits.get(line.sku) }))
 const cart = normalized(p.cart), indexed = indexAllocations(cart)
 const remaining = new Map(cart.map(line => [allocationKey(line), quantityMicro(line.quantity)]))
 if (!Array.isArray(p.releases) || p.releases.length < 2 || p.releases.length > maxReleases)
  fail('RELEASES', `Split the cart into two to ${maxReleases} releases.`, 400)

 const releases = p.releases.map((release: any) => ({
  shipToId: text(release?.shipToId, 'Ship-to location', 60),
  requestedDate: text(release?.requestedDate, 'Requested delivery date', 10),
  cancelAfter: text(release?.cancelAfter, 'Cancel-after date', 10),
  reference: text(release?.reference, 'Purchase order reference', 100),
  ...(release?.instructions ? { instructions: text(release.instructions, 'Instructions', 1000) } : {}),
  lines: [...indexAllocations(normalized(release?.lines)).values()].map(line => {
   const key = allocationKey(line), amount = quantityMicro(line.quantity)
   const original = indexed.get(key), balance = remaining.get(key) ?? 0n
   if (!original || amount > balance) fail('ALLOCATION', `${line.sku} exceeds the quantity in the cart for that selling unit.`, 400)
   remaining.set(key, balance - amount)
   return { ...original, quantity: line.quantity }
  }),
 }))
 if ([...remaining.values()].some(quantity => quantity !== 0n)) fail('ALLOCATION', 'Allocate every unit in the cart to a release.', 400)
 if (releases.reduce((sum: number, release: {lines: Allocation[]}) => sum + release.lines.length, 0) > 100)
  fail('LINES', 'Use at most 100 allocated lines across the releases.', 400)

 prepareLines(cart, available.items, supplierDate(await now()))
 const drafts = [], reviewed: ReviewedRelease[] = []
 const ids = firstId ? /^(.+)-(\d+)$/.exec(firstId) : null
 for (const [index, release] of releases.entries()) {
  const id = ids ? `${ids[1]}-${Number(ids[2]) + index}` : String(index)
  const draft = await buildOrderDraft(env, actor, { ...release, accountId: selected.id, profileId: selected.buyingProfile?.id }, {
   basis: { accountRevision: base.revision, currency: available.currency }, release: { id, available },
  })
  const order = draft.order
  const minimumCents = draft.selected.value.minimumCents
  const shipping = await deliveryOptions(env, { account: draft.selected, currency: order.currency, lines: order.lines, shipTo: order.shipTo })
  drafts.push(draft)
  reviewed.push({ reference: order.reference, requestedDate: order.requestedDate!, cancelAfter: order.cancelAfter!,
   shipTo: order.shipTo!, lines: order.lines, merchandiseCents: order.totalCents, minimumCents, shipping })
 }
 const fingerprint = await digest(JSON.stringify({
  accountId: selected.id, accountRevision: selected.revision, profile: selected.buyingProfile,
  currency: available.currency, terms: drafts.map(draft => [draft.order.termsDays, draft.order.creditPolicySnapshot]),
  releases: reviewed, instructions: releases.map((release: { instructions?: string }) => release.instructions),
  billTos: drafts.map(draft => draft.order.billTo),
 }))
 return { drafts, review: { releases: reviewed, currency: available.currency, fingerprint } satisfies ReleaseReview }
}

async function actOnReleases(env: Bindings, actor: Actor, orders: Order[], action: 'order.submit' | 'order.approve', payload: Record<string, unknown> = {}) {
 const problems: ReleaseGroup['problems'] = []
 const outcomes = []
 for (const order of orders) {
  const eligible = action === 'order.submit' ? order.status === 'draft' && order.releaseGroup?.pendingSubmission
   : (order.status === 'submitted' && payload.retryOnly !== true) || (order.status === 'reserving' && !order.pierOrderId)
  if (!eligible) { outcomes.push(order); continue }
  try {
   await staffCommandGate(env, actor, action, { orderId: order.id })
   outcomes.push(await orderCommand(env, actor, action, { ...payload, orderId: order.id, ...(action === 'order.submit' ? { revision: order.revision } : {}) }) as Order)
  } catch (error) {
   const message = error instanceof Problem ? error.message
    : error instanceof Error && error.message.includes('D1_ERROR') ? 'This release changed or could not be saved. Check its current status and retry.' : undefined
   if (!message) throw error
   problems.push({ orderId: order.id, message })
   // The approval can have been persisted before the transport failure.
   outcomes.push(order)
  }
 }
 if (problems.length) return summarize(await groupOrders(env, actor, orders[0].releaseGroup!.id), problems)
 return summarize(outcomes)
}

export async function orderReleaseCommand(env: Bindings, actor: Actor, type: string, p: any) {
 requirePerson(actor)
 if (type === 'order.release-approve') {
  requireSupplier(actor)
  const orders = await groupOrders(env, actor, text(p.groupId, 'Release group', 64))
  if (!orders.length) fail('NOT_FOUND', 'Release group not found.', 404)
  return actOnReleases(env, actor, orders, 'order.approve', { retryOnly: p.retryOnly === true })
 }

 if (supplier(actor)) fail('BUYER_REQUIRED', 'The account purchaser must review and confirm a release group.', 403)
 const accountId = text(p.accountId, 'Account')
 await requireCompanyRight(env.DB, actor, accountId, 'purchaser')
 if (type === 'order.release-preview') return (await reviewReleases(env, actor, p)).review

 const key = text(p.key, 'Release confirmation key', 80)
 if (!/^[a-zA-Z0-9_-]+$/.test(key)) fail('INPUT', 'Use a plain release confirmation key.', 400)
 if (p.acknowledged !== true) fail('RELEASE_REVIEW', 'Confirm the reviewed releases before submitting.', 400)
 const groupId = await digest(JSON.stringify([actor.id, accountId, key]))
 const requestHash = await digest(JSON.stringify([p.profileId, p.cart, p.releases, p.fingerprint, p.deliveries, p.termsAcceptance]))
 const submit = (orders: Order[]) => actOnReleases(env, actor, orders, 'order.submit', { termsAcceptance: p.termsAcceptance, deliveryAcknowledged: true })
 async function replay() {
  const previous = await groupOrders(env, actor, groupId)
  if (!previous.length) return undefined
  // Before terms were included in the key, a saved group could only be read by replay.
  const legacyHash = await digest(JSON.stringify([p.profileId, p.cart, p.releases, p.fingerprint, p.deliveries]))
  const recorded = previous[0].releaseGroup?.requestHash
  if (recorded === requestHash) return submit(previous)
  if (recorded === legacyHash) return summarize(previous)
  fail('RELEASE_KEY', 'This confirmation key belongs to a different cart review.')
 }
 const previous = await replay()
 if (previous) return previous

 const firstId = await nextNumber(env.DB)
 const { drafts, review } = await reviewReleases(env, actor, p, firstId)
 if (p.fingerprint !== review.fingerprint) fail('RELEASE_CHANGED', 'Prices, locations or delivery options changed. Review the releases again.')
 if (!Array.isArray(p.deliveries) || p.deliveries.length !== drafts.length) fail('RELEASE_REVIEW', 'Review delivery for every release.', 400)
 const terms = await termsAtSubmission(env, actor, drafts[0].selected, drafts[0].order.id, p.termsAcceptance, (await now()).toISOString())
 const statements: D1PreparedStatement[] = [terms.guard]
 for (const [index, draft] of drafts.entries()) {
  const order = draft.order, release = review.releases[index]
  if (order.totalCents < release.minimumCents) fail('MINIMUM', `Release ${index + 1} is below its merchandise minimum.`)
  order.delivery = await selectDelivery(env, { account: draft.selected, currency: order.currency, lines: order.lines, shipTo: order.shipTo }, p.deliveries[index])
  order.totalCents = deliveryTotal(order.lines, order.delivery)
  order.releaseGroup = { id: groupId, reference: `RG-${groupId.slice(0, 12).toUpperCase()}`, position: index + 1, count: drafts.length, minimumCents: release.minimumCents, requestHash, pendingSubmission: true }
  statements.push(shippingGuard(env.DB, order.delivery), ...orderDraftStatements(env, actor, draft))
 }

 // The durable group is written as one batch. Submission then reuses the individual policy and credit doors.
 try { await commit(env.DB, actor, statements) }
 catch (error) { const saved = await replay(); if (saved) return saved; throw error }
 return submit(drafts.map(draft => draft.order))
}

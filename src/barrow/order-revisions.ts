import { promotionSettings } from './promotions'
import { orderBuyingProfile } from './buying-profiles'
// ORD-011 slice for ORD-014: the account buyer changes line quantities on a submitted order before the supplier
// accepts it. No stock is reserved yet, so nothing is handed to Pier; the result is one new confirmation revision
// carrying exactly the changed lines. Accepted orders, supplier-started edits, line/date/address changes and
// delivery-priced orders stay with ORD-011.
import type { Bindings } from '../auth.server'
import { account } from './accounts'
import { activeAccountGuard, requireActiveAccount } from './account-profile'
import { catalogue } from './pier'
import { companySubmission } from './company-purchase'
import { now } from './clock'
import { revisedLines, revisionQuantities } from './revision-lines'
import { termsAtSubmission } from './sales-terms'
import { fail, supplier, supplierDate, type Actor, type Order } from './model'

export async function revisedOrder(env: Bindings, actor: Actor, order: Order, p: any) {
 if (supplier(actor)) fail('BUYER_REQUIRED', 'Only the account buyer can revise a submitted order here. Supplier-started edits are not available yet.', 403)
 if (order.status !== 'submitted') fail('REVISION_LOCKED', 'Only a submitted order the supplier has not accepted can be revised. Accepted orders keep their stock reservation unchanged.')
 if (p.revision !== order.revision) fail('CHANGED', 'Refresh the exact order before revising it.')
 if (order.delivery) fail('REVISION_DELIVERY', 'The accepted delivery charge was quoted for the original lines. Prepare a new draft to change quantities.')
 const selected = (await orderBuyingProfile(env.DB,actor,await account(env.DB,actor,order.accountId),order)).selected
 requireActiveAccount(selected)
 if (selected.revision !== order.accountRevision) fail('PRICE_CHANGED', 'The price list or terms changed. Prepare a new draft for review.')
 const quantities = revisionQuantities(order.lines, p.changes)
 if (Object.keys(p).some(field => !['orderId', 'revision', 'changes', 'termsAcceptance', 'requestId'].includes(field)))
  fail('INPUT', 'Only line quantities can change here. Keep the original PO, lines, dates and delivery details.', 400)
 const offers = await catalogue(env, selected), today = supplierDate(await now())
 const promotions = order.showProspect ? [] : (await promotionSettings(env.DB)).offers
 const { lines, changes, totalCents } = revisedLines(order, quantities, offers.items, today, promotions, selected.value.minimumCents)
 const at = (await now()).toISOString(), terms = await termsAtSubmission(env, actor, selected, order.id, p.termsAcceptance, at)
 const submission = await companySubmission(env, actor, { ...order, lines, totalCents })
 if (submission.waiting) fail('COMPANY_APPROVAL', 'This revision needs company approval. Prepare a new draft and submit it for approval.')
 const revised: Order = { ...submission.order, ...(terms.acceptance ? { termsAcceptance: terms.acceptance } : {}), revisedBy: actor.id, revisedAt: at }
 const reason = `Buyer revised ${changes.map(change => `line ${change.line + 1} ${change.sku} from ${change.before.quantity} to ${change.after.quantity}`).join('; ')} before supplier acceptance; no stock was reserved, so nothing was sent to Pier.`
 return { order: revised, changes, reason, guards: [submission.guard, activeAccountGuard(env.DB, selected), terms.guard, ...terms.statements] }
}

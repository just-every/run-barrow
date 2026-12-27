# Orders and invoice documents

The customer prepares an order and submits it for supplier review or places it through self-service net-terms checkout when the supplier has enabled it. Pier reserves the stock. Barrow makes invoice PDF and CSV downloads available once the reservation is complete.

## Prepare and submit

1. Open Catalog as the customer. Review its agreed prices, available stock, per-SKU minimums and order minimum. **Refresh stock** reads Pier again.
2. Enter whole quantities and a purchase order (PO) reference you can find again. The reference is optional. Choose **Prepare draft**. For mixed packs or measured quantities, choose **Order by selling unit**, review the lines carried over from the grid, use **Add another unit line** and choose **Prepare unit draft**. Check [conversions and minimums](SELLING-UNITS.md) across all lines of each SKU.
3. In Orders, review the lines, prices, total and payment terms. Choose **Submit for supplier review** when ready.

Orders are numbered in sequence, the next after the highest number on record (`JV-10438` is followed by `JV-10439`; a new installation starts at `ORD-10001`). The invoice number (`BAR-JV-10439`) and the demo's Pier reference follow it. Every date and time in the app reads in Eastern time, the supplier's zone, marked "ET" when your device's clock reads differently.

If a draft's prices or terms changed after it was written, it cannot be submitted as it stands. Open it in the order pad, settle the change in its row and choose **Prepare draft**: the new draft replaces the old one, which leaves Drafts and is shown only as the new order's "Replaces JV-10431" note. An agent cannot replace a draft; a person must.

### Correct a submitted quantity

1. In **Orders**, use **In review** and **Purchase order / reference**. Match the order number as well as the PO. A PO can have more than one release. Check that the status is **submitted**.
2. Open **Order confirmations**. Read the highest C-number and compare its lines and total with the order. If they differ, refresh Orders before proceeding.
3. As the account purchaser, open **Revise quantities before acceptance** on that order. Match the line number, SKU and selling unit. A case of 12 and six loose items on the same SKU are two different lines. Change only the wrong quantity. Zero cannot remove a line.
4. Check the before and after quantities, amounts and total. A promotion can change another line’s amount even when its quantity stays the same. Review any required sales terms and choose **Save revised quantities** once.
5. Both sides should reopen **Order confirmations** and **Order timeline** on the same order. The new confirmation lists **all** quantities awaiting review. It identifies the earlier confirmation and the changes. The supplier should refresh and compare the latest number, quantities and total before acting. Only an **accepted** confirmation records acceptance. Stock and email have separate outcomes.

For another correction, start from the refreshed order. A stale edit is refused. After a lost reply, [check the original order](ORDER-HISTORY.md) before trying again. **Reorder selected lines** creates a different draft. **Submit as a new release** is for an additional delivery.

This route covers existing quantities before supplier acceptance. It cannot change the PO, SKU, unit, dates or address, add or remove a line, change a quoted line, or revise an order with a selected delivery method, even a free one. Seasonal commitments and fixed releases have their own rules. If the order needs a new quote, new prices, delivery pricing or company approval, coordinate with the supplier before preparing anything else. A new draft leaves the submitted order in place.

### Purchase details

Under **Delivery dates & instructions** in the order pad, add an optional requested delivery date, a cancel-after date and instructions. Dates are Eastern calendar days, cannot be before today, and the cancel-after date cannot be before the requested date. In Orders, attach one PDF, PNG or JPEG purchase order (up to 1 MB) to a draft; it is locked once the order is submitted and only the buyer and the supplier can download it. Through the API, `order.prepare` also takes `requestedDate`, `cancelAfter`, `instructions` and, on each line, `buyerSku` (the buyer's own code, kept as written). Agents cannot attach or read the document.

Submitting a purchase order number already on one of this account's open orders is refused as an accidental repeat. If it is a deliberate further delivery, choose **Submit as a new release of PO …**: the order is recorded as release 2, 3 and so on, with who confirmed it. Pier receives the requested delivery date as its promise date; the other purchase details stay in Barrow.

A draft or a submission for supplier review reserves no stock. Barrow snapshots the commercial details on the order, so later account edits do not rewrite that order's agreed prices and terms.

## Place an order on net terms

In **Data → Credit settings**, the supplier enables self-service checkout for a USD trade account with positive net days and a positive credit limit. In Orders, the buyer selects and accepts priced delivery or pickup, then opens **Review net-terms checkout**. Check the order lines, addresses, delivery window and total before tax. Accept the payment terms and select **Place order on net terms**. Barrow confirms acceptance when Pier has reserved every unit.

If the review asks for company approval, use **Request company approval**. The company approver releases the order to supplier review. If credit blocks checkout, use **Request finance review**, then refresh the checkout review after finance responds. If Pier's response is missing, use **Retry checkout** on the same order.

## Approve and reserve

As the supplier, open Orders and review the submitted order. Choose **Approve & reserve stock**. The server records the approver and sends a durable, idempotent order command to the recorded Pier origin.

Open **Order history & Pier details** for preparation, submission and approval identities, approval time and Pier references.

| Status | Next action |
| --- | --- |
| `draft` | Review and submit the draft. No stock is reserved. |
| `submitted` | The supplier reviews and approves. No stock is reserved yet. |
| `reserving` | If the response is uncertain and no Pier order is confirmed, use **Retry stock reservation** on this same order. If a Pier order is known, use **Refresh stock status**. |
| `shortfall` | Resolve the shortfall and reserve the remainder in Pier, then use **Refresh stock status**. |
| `approved` | Every ordered unit is reserved. Use **Download invoice PDF** or **Download invoice CSV**. |
| `releasing` | The order is cancelled but Pier has not confirmed the stock release. Its units stay out of every buyer's available stock. Use **Retry stock release** or **Refresh release status**. |
| `cancelled` | Pier confirmed the release. The order holds no stock. A linked credit preserves its withdrawn original invoice. |

Never create a second order to recover an uncertain reservation response. The retry action reuses the first order's durable Pier command ID. If the Pier session expires, reconnect Pier and recover the same order.

## Negotiate a quote

On the order pad, enter quantities and choose **Request quote** instead of preparing a draft. The quote appears under **Quotes** on the Orders page with today's prices; nothing is reserved.

As the supplier, choose **Propose quote** (later **Revise quote**). For each line, set the quantity and optionally a quoted unit price in dollars and cents; through the API a line can instead take `discountBps` off its current price. Set the payment terms, a shipping note and the inclusive **Valid through** date (Eastern time). Any price below today's price waits for **Approve discount**, which records your reason in the audit. Until supplier roles exist, the owner or an admin proposes and approves.

The buyer chooses **Accept revision N and place order**. Only the latest approved revision is accepted, only by the account's buyer, and only through its valid-through date. Barrow first rechecks today's pricing rule, quantity rules, the account and live Pier stock. If the pricing rule behind the quote changed, ask for a revised quote. Accepting creates one `submitted` order with the quoted prices and terms; accepting again returns that same order. The supplier then approves it like any other order. A shipping note is descriptive only. When delivery methods are configured, choose the quoted delivery method and warehouse in the proposal; a freight-quote method also needs exact USD cents, dates and a reason. The buyer explicitly accepts the final delivery charge and window, which become part of the order and its invoice. Changed delivery eligibility or a changed default ship-to requires a new quote revision.

Commands: `quote.request {accountId, lines, note?}`, `quote.propose {quoteId, revision, lines:[{sku, unit?, quantity, unitCents? | discountBps?}], validUntil, termsDays?, shipping?, note?}`, `quote.approve {quoteId, revision, number, reason}` and `quote.accept {quoteId, number}`. Read with `GET /api/barrow/quotes` and `GET /api/barrow/quotes/<id>`. Agents cannot read or change quotes. Quotes appear in the data export as `quotes.csv` and `quotelines.csv`.

## Talk through a quote

Open **Conversation** on a quote to write a message the other side reads, with one PDF, PNG or JPEG attachment up to 1 MB. Supplier staff can tick **Internal note** instead: the buyer never sees it, in the app, in a download or in their data export. Messages and notes are kept as written; nothing edits or deletes them, and writing one never changes the quote, so a revision in progress stays valid.

**Revision history** shows who proposed each revision and what it changed against the one before: lines, quantities, amounts, payment terms, shipping note and valid-through date. The buyer can accept only the latest revision; an older one they still have open is refused.

New activity shows as **N new** on the quote, for the other side only: the buyer hears of supplier messages and of a revision once it can be accepted; supplier staff hear of requests, buyer messages, internal notes and acceptance. **Mark read** clears it for everyone on your side. Until reps exist, the owner and admins share the rep's notices. Barrow does not email these notices yet.

Commands: `quote.message {quoteId, body, internal?, attachment?: {name, contentBase64}}` and `quote.read {quoteId}`. `GET /api/barrow/quotes/<id>` returns the quote with its `thread` and your unread `notices`; For attachment downloads, append `/attachments/<entryId>` to the quote prefix `/api/barrow/quotes/<id>`. Entries appear in the data export as `quotemessages.csv`.

## See how quotes convert

Open **Data → Quote conversion** (owner and admins). Choose a period (inclusive days in your reporting time zone; the last 90 days by default) and compare by rep, cohort or product. It counts quotes requested, answered, acceptable, accepted, revised, expired and open; only the one order an accepted quote became counts as revenue, shown with the quote discount and the value of returns Pier recorded, net. Draft orders untouched for 7 days count as abandoned carts, and orders made with **Reorder** give the reorder rate. **How each figure is counted** lists every numerator and denominator. Promoted orders use frozen offer attribution: original net merchandise value less cumulative Pier returns, with discount totals and overlapping per-offer rows; the summary counts each order once. Line-sheet buyer opens and item views are recorded separately. Campaigns remain "not recorded". API: `GET /api/barrow/reports/quotes` with query parameters `from=YYYY-MM-DD` and `to=YYYY-MM-DD`.

## Report sales

Open **Data → Sales by account and product** (owner and admins). Filter by dates (the order's preparation day in your reporting time zone), territory or channel and compare by account, SKU, channel, territory or month. Booked counts submitted orders; shipped is what Pier dispatched, valued at the line's price; invoiced counts invoiced orders. Barrow records no payments or credits yet, so paid and credited read "not recorded" and outstanding is the invoiced amount. Merchandise amounts exclude tax and freight. Separate booked and invoiced freight amounts include delivery plus handling once per order, on its first product line. Add invoiced freight to merchandise invoiced or outstanding to reconcile the invoice; a SKU filter includes freight only with that first line. **Download lines (CSV)** gives one row per order line with links to the order and invoice. API: `GET /api/barrow/reports/sales` and `/api/barrow/reports/sales.csv`, and `GET /api/barrow/orders/<id>`.

## Follow an order

Open **Order timeline** on a submitted order. It lists what Barrow recorded (submitted, accepted, allocated, backordered, cancelled) and what Pier records for the order: each dispatch as a shipment with its reference and units, and each return. Every entry shows where it came from, when, and who. Delivery, holds and closing are shown as not recorded, because no connected source reports them yet; if Pier does not answer, shipments are shown as unknown rather than guessed.

## Cancel an order and release its stock

As a buyer, open **Request cancellation** on an approved order and send a reason. The supplier opens **Review cancellation request** and records a reason to approve or decline it. While the request is pending or declined, the order keeps its reservation. Open **Order timeline** to see the supplier’s decision and when Pier confirms an approved release. If Pier has already dispatched any units, use **Returns and claims** on that order.

As the supplier, choose **Cancel order & release stock** on an `approved` or `shortfall` order and give a reason. Barrow sends one Pier cancellation with the durable command ID `barrow-release-<order>` and keeps the order `releasing` until Pier confirms that every unshipped unit is cancelled and nothing is reserved. If the response is lost, **Retry stock release** repeats the same command, so Pier releases only once; **Refresh release status** reads Pier's order instead.

Until Pier confirms, the units Pier held for the order stay out of the available stock every buyer sees, even if Pier has already freed them.

## Hand the invoice to accounting

Choose **Download invoice PDF** or **Download invoice CSV** on the fully reserved order. Both use the retained invoice number, buyer and PO, selling quantities and units, currency, exact integer minor-unit amounts, recorded delivery charge, terms, issue date and due date. Seller identity comes from the order's buying profile or its retained accepted confirmation. Unknown seller and address fields stay unrecorded. Current catalog, seller, account, address and delivery-setting edits do not rewrite these documents. Historical records without a currency snapshot retain AUD.

Downloads require a currently signed-in person with the account's finance right or scoped supplier finance authority. Purchasing rights alone do not grant invoice access, and agent credentials cannot download either format. The PDF embeds its font and wraps long identities and line descriptions across pages. A cancelled invoice is unavailable until its linked credit exists; the retained original then identifies itself as withdrawn with a linked credit.

Barrow does not add or compute tax; the documents label it as not calculated. Review tax treatment in your existing accounting system. Downloading either format creates no invoice, accounting issue or void, payment, ledger entry or delivery. A partial or pending reservation blocks both formats until every unit is reserved. Existing reviewed erasure, commercial retention and restore safeguards continue to apply.

An [agent credential](AGENTS-API.md) can read catalogs and prepare drafts. A signed-in person submits or places the order, and any required approvals follow the company's and supplier's policies.

## Configure and accept delivery

The supplier opens **Data → Delivery settings**, adds pickup, parcel, freight/LTL or buyer-carrier methods, and saves the settings. Rates are merchant-configured, not live carrier rates. Scope methods by account IDs, ship-to states, eligible warehouses and inclusive merchandise-subtotal bounds. All amounts are integer USD cents. The inclusive free-delivery threshold waives the configured base charge; handling remains payable. A separately recorded freight quote is the binding shipping charge. Windows use calendar days from today in Eastern time.

After preparing a draft, open **Orders → Delivery**. Choose an eligible method and **Use this delivery option**. A method marked **Delivery quote pending** cannot be accepted until the supplier records its charge, window and reason in **Supplier delivery quote**. An own-carrier choice needs the buyer's carrier-account reference; it does not book a carrier or store a credential. The buyer checks the final method, cost and window before submitting. Changed rates or eligibility require renewed review. Submitted orders keep their agreed delivery snapshot, and a fully reserved order's invoice CSV includes one delivery-and-handling line.

Shipping endpoints use the prefix `/api/barrow/shipping/`: read `GET options?orderId=<id>` or `GET options?quoteId=<id>`. The supplier reads `GET /api/barrow/shipping/settings` and saves `shipping.settings {revision, methods}`. A draft takes `shipping.select {orderId, methodId, warehouse, fingerprint, ownCarrierAccount?}` and, for a pending quote, `shipping.quote {orderId, methodId, warehouse, cents, windowStart, windowEnd, reason}`. Submit with `order.submit {orderId, deliveryAcknowledged:true}`. A quote proposal takes `shippingMethodId`, `shippingWarehouse`, an optional `ownCarrierAccount`, and, when needed, `freightQuote {methodId, warehouse, cents, windowStart, windowEnd, reason}`; accept it with `quote.accept {quoteId, number, deliveryAcknowledged:true}`.

## Review a return claim

On an invoiced order, open **Returns and claims**. An entitled company purchaser or approver can request dispatched units from an original line, with a reason and condition. All cases together stay within the original line and connected Pier dispatch quantities. This door accepts text only; keep photos and labels in your separately approved process.

The owner or an admin opens **Review return quantities**, enters the approved quantity, instructions and a decision reason. Approving two of three units opens a separate disputed-remainder task. A changed request needs a fresh revision before approval. Functional supplier-role admission remains unavailable for this door.

Record physical receipt through the connected Pier installation first. **Match physical return receipt** binds its ID and selling-unit quantity to the authorized case. The same physical units cannot satisfy another case. Missing or changed source evidence leaves receipt and credit unresolved. Once approved quantities reconcile, Barrow shows a proposal at the original accepted price, including a replacement line’s original linkage. The proposal issues no credit, refund or stock command; inspection and a separately authorized financial decision remain necessary.

The receipt-review task and disputed-remainder task retain their own owner and contact date in **Next actions**. Refresh and a matched receipt leave the disputed remainder open. A supplier may record an attributed human resolution through the existing task controls.

The commercial export includes `returnclaims` JSON records and `GET /api/barrow/export/returnclaims.csv`, with original order and line identities, currency, revisions, accepted basis, receipt allocation and decision metadata. Company exports follow current order scope and omit internal task and audit history. Agents and functional staff cannot use the return doors. Account erasure removes personal narratives while retaining opaque commercial and physical-receipt linkage; erasing the requesting company person does the same for that person’s narrative. Restored cases remain inactive history.

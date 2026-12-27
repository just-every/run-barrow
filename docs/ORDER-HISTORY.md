# Order history and repeat orders

In **Orders**, filter the history by purchase reference, inclusive date range, ordered SKU or delivery location. Dates use America/New_York. A delivery location is currently a user-entered order label, not a validated postal address; an order without one has no recorded location.

## Return to the original order

After a restart or a lost reply, search **Purchase order / reference** in **Orders → All**. If there was no PO, try **Date, SKU & delivery**. Match the order number and compare the unit on each line. **Order lookup → Load order detail** also shows the full source ID, revision, confirmations and timeline. Reopen the detail for a fresh read. If several orders match, check each number and status before continuing.

- A **draft** can be reviewed and submitted once. If the draft is already there, use that draft.
- On a **submitted** order, open **Order confirmations**. If the latest number already contains the intended quantities, leave it for review. If the save is missing, [revise that order](ORDERS.md#correct-a-submitted-quantity). Refresh a stale view and compare again before editing.
- If the draft is absent and the same form is still open, retry with the same details. After a restart the form’s retry ID is gone. Check the records first. A repeated PO warning is a reason to look for the earlier order.
- If the supplier has already accepted, the buyer cannot revise quantities through this control. Check the accepted confirmation and contact the supplier.

## Make a separate repeat order

Open **Reorder selected lines**, select all or some lines and compare current terms. You can enter an explicit replacement SKU from your current account assortment. The comparison shows original and current prices and currency, minimums, stock, terms and selected-line totals. Unavailable lines and insufficient quantities stay blocked; quantities are never silently raised or substituted. For a separate purchase with different quantities, start a new order in Catalog.

Acknowledge the comparison to prepare a fresh draft. Review and submit it from Orders. The original order stays unchanged and the new draft records its source and acknowledging person. Preparation reserves no stock. If the account, stock or comparison changed, compare and acknowledge again.

## HTTP door

Use a current native session, and the installation's own Origin for POST requests. Buyer history is limited to the buyer's account. Supplier access follows the existing owner/admin authority. Agent credentials cannot acknowledge a reorder.

- `GET /api/barrow/orders/history?po=SPRING&from=2026-04-01&to=2026-04-30&sku=TEE-M&location=flagship` returns matching `orders`. Omit any filter to leave it open.
- `POST /api/barrow/commands` with `type: "order.reorder-preview"` and a payload containing `orderId` and `selections: [{"sku":"TEE-M"},{"sku":"OLD-SKU","replacementSku":"NEW-SKU"}]` returns the current comparison and its `fingerprint`. Select each original and target SKU once.
- Use `type: "order.reorder"` with the same selection, the returned `fingerprint`, `acknowledged: true` and an optional new `reference`. Blockers refuse preparation. A successful result is a draft; the usual `order.submit` and supplier approval doors follow.

The comparison is read-only. Caller-provided prices, quantities and totals never override the original selected quantities or current supplier prices. Existing draft replacement remains a separate action in the order pad.

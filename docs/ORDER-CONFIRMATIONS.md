# Order confirmations (ORD-014)

**Orders → Order confirmations** shows the latest recorded confirmation first. To correct an error, [revise the original order before acceptance](ORDERS.md#correct-a-submitted-quantity). Submission records a snapshot and supplier acceptance records another. A stock reservation retry reuses the accepted snapshot. These are commercial confirmations, not claims of stock reservation, tax calculation, email delivery or carrier delivery. Orders written before this feature have no fabricated historical confirmations.

The same signed-in people who can read an order can list and download its confirmations:

- `GET /api/barrow/orders/<orderId>/confirmations`
- `GET /api/barrow/orders/<orderId>/confirmations/<number>.pdf`
- `GET /api/barrow/orders/<orderId>/confirmations/<number>.csv`

Numbers increase per order. The snapshot keeps the exact order revision, buyer/account, PO, bill-to and ship-to, requested and cancel dates, payment terms, selling-unit lines and conversions, agreed currency and integer cents, delivery method/charge/window where recorded, and total. Later account, price, address, reservation or cancellation changes never rewrite it. Where the account's ORD-015 sales terms were accepted at submission, the snapshot also copies the accepted terms text and the acceptance record (version, how, who, when, printed name and signature digest), so a later terms version never changes it. Confirmation revisions link from the order timeline. Commercial JSON and `confirmations.csv` exports retain the snapshots and download paths; owner archives retain the same records.

In **Line sheets → Order confirmation details**, an owner or admin saves seller legal identity, explicit variant style/color/size attributes and one JPEG per variant. Metadata is removed before hashing; images stay in this installation’s D1 and archives while referenced and are embedded in PDFs, with their SHA-256 named in CSVs. They have no separate download door and contain no buyer data, so buyer erasure leaves them. ct approved this custody as landed on 22 October 2026 at 22:15Z; DATA-001’s media manifest and DATA-004’s malware screening for CAT-002 remain open.

## Read a correction

A **submitted** or **revised** confirmation on a submitted order is awaiting supplier review. **Latest** means the highest recorded number on this order, even when several confirmations show the same time. Each C-number freezes a complete set of lines. Expand an earlier record to compare it. **Order timeline** shows who made each change and when. A supplier’s **accepted** confirmation identifies the quantities accepted, even if a later stock update changes the order revision.

With a configured sender, each confirmation is emailed once with links to that exact revision behind sign-in. Email status describes the sender’s response only. When sending is turned off, the local status can read **rejected** even though no message left Barrow. Restored history never re-sends.

The buyer command `order.revise` takes the order ID, its current opaque `revision` from the order itself, and only the changed lines. The UI starts line numbers at one. The command starts at zero. For example, this changes the third line of an order whose third unit is measured.

```json
{"type":"order.revise","payload":{"orderId":"ORD-10001","revision":"CURRENT_ORDER_REVISION","requestId":"cut-binding-1","changes":[{"line":2,"quantity":1.5}]}}
```

Supply `termsAcceptance` when required. The buyer must use the existing SKU and selling unit on each line, list each index once and change its quantity. A refused request leaves the order and all confirmations intact.

For an ordinary buyer `order.prepare` or `order.revise`, an optional `requestId` can contain 1–100 letters, digits, hyphens or underscores. The form keeps one for an unchanged attempt until the reply and refresh succeed. The same buyer can repeat the same command and payload with that ID after a lost reply. A committed request returns the same order while its revision is current. Changed details or a later order revision give a conflict. Refresh and review before starting a new request with a new ID. A rejected attempt consumes no ID. Use the original order ID to retry `order.submit`.

## Two-reader check

Use a disposable book with sending disabled, no delivery pricing and no promotions. The [mixed-unit fixture](../tests/api/units.test.mjs) has TEE-1 at USD 110 per case of 12 or USD 10 each, and TAPE-1 at USD 3.33 per yard (0.9144 meter). Use PO **BINDING-17** with a fresh book. The [correction check](../tests/api/buyer-correction-proof.mjs) records these results.

| Buyer action on the same order | Supplier sees | Total |
| --- | --- | --- |
| Submit one case, six each and three yards | C1 submitted | USD 179.99 |
| Set line 3 to 1.5 yards | C2 revises C1. Binding converts to 1.3716 meters and rounds to USD 5.00. | USD 175.00 |
| Set line 2 to four each from the latest view | C3 revises C2. The case and measured line are unchanged. | USD 155.00 |

Before C2, try 1.500001 yards. The conversion is inexact and C1 must stay current. If testing by command, repeat the successful C2 request with the same request ID and original order revision to simulate a lost reply. Check that it returns C2’s order revision. After C3, the same retry must report a conflict and leave C3 in place.

Have the second reader reopen **Orders** and search by PO. Check for one matching order, two revisions and three confirmations. Compare the C1 and C3 CSVs, the latest lines and the timeline. Stop at supplier review. An acceptance would require a separate supplier action. Neither submission nor revision reserves stock.

## Bulk per-line CSV

In supplier Orders, use the existing status/history filters, open **Bulk confirmation CSV** and **Load current view** (up to 50 orders). Select individual recorded orders or **Select all recorded**. Choose exactly one numbered confirmation for each selected order; the latest recorded number is initially selected. Drafts and historical orders without confirmations are shown but cannot be included. Loading a different view clears the selection.

Choose an existing named layout or use the installation default, then download one CSV. The file keeps the chosen layout's column order and appends any missing `order`, `order_revision`, `confirmation` columns. Every row comes from the explicitly selected immutable confirmation, in selection order and then snapshot line order. It does not reread current prices or combine currencies or selling units. Missing revisions, duplicate orders, empty-line snapshots and any unauthorized order refuse the whole file.

The corresponding authenticated HTTP doors are `POST /api/barrow/confirmations/selection` with `{ "orderIds": ["ORDER_ID"] }` and `POST /api/barrow/confirmations/export.csv` with `{ "confirmations": [{ "orderId": "ORDER_ID", "number": 1 }], "layout": "LAYOUT_ID" }`. Omit `layout` for the current default. Existing individual-confirmation account authority applies to every selected order; agents are refused, and explicit layout selection is supplier-only. Browser POSTs use the installation origin.

Use **Manage named layouts** to save ordered columns as a per-line or size-matrix layout and make one the default. Buyer downloads follow the default; supplier staff can choose a named layout. Layouts and their default are retained in archives. A size matrix splits rows by ship window and selling unit, with recorded sizes as quantity columns.

To select a season, enter its exact published line-sheet season and choose **Load season orders**, then select the recorded revisions. More than 50 orders refuses rather than truncating. **Download style, color and size totals** sums their base quantities by style, color, size and base unit, naming every source confirmation. Per-line and matrix downloads retain exact snapshot values and source order/revision identities; none of these exports changes an order or stock.

PRI-008 records optional variant MSRP and separate confirmation-PDF/order-CSV price display preferences with the prepared order. Each confirmation freezes them. Wholesale-only omits MSRP and margin; retail-only omits wholesale unit/line price columns; both includes exact MSRP and gross margin. Every order total remains wholesale. See [line sheets and retail prices](LINE-SHEETS.md).

For orders with recorded PRI-008 display preferences, monetary CSV exports retain an explicit ISO `currency` column even when a named layout omits it. This also applies to bulk price handoffs; chosen metadata columns keep their order.

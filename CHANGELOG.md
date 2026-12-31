# Changes

## 0.1.9 — 2026-12-31

On the order pad, select a style to see how many units are expected in each size and when. Sizes arriving on the same day now appear separately. Each size also lists later receipts and any quantity with an unknown date. Available stock stays separate.

Preserve the current database, settings, migration history, branding and independent erasure journal. Rebuild the app. No migrations are required. To return, stop the app and test signed v0.1.8 on an isolated copy with current data and delivery disabled. That version combines incoming quantities across sizes by date. Keep later work and do not replay orders.

## 0.1.8 — 2026-12-18

- The order pad puts quantities and price decisions first. The size matrix reads Style, Price, the sizes, Units and Line total, and neighbouring sizes with the same price share one price label, on the matrix and on the selected style card. On phones each style is a card whose quantity boxes carry their size, and stock wraps into rows of four.
- The running total, minimum and terms moved from below the matrix into one bar with the draft actions (CSV, Saved lists, Request quote, Prepare draft) above it. On large screens that bar stays in view under the top bar, and on tall phones the total stays at the top.
- Scan or type SKU and Scan barcode to add have visible labels and are grouped with Scan with camera before the purchase order, ship-to, delivery label and Delivery dates & instructions, which moved from below the matrix to the top of the pad. A Review price change button takes you to the first price change still to settle, and on narrower screens Edit quantities and Back to draft actions jump between the matrix and the actions.
- Draft page buttons appear only when there is more than one page of drafts. On phones, a supplier without buying profiles sees the current draft on one button that opens the draft and price book choices. Changing the buying profile keeps keyboard focus on its selector.
- Orders shows the order history first. One purchase order / reference search sits above it, and the date, SKU and delivery filters fold under Date, SKU & delivery, marked Filtered when in use. Order lookup (formerly Operational order search) keeps the tracking number direct, folds company, PO, external ID, SKU and sort, and can close its results.
- Order lookup, order notices and their preferences, seasonal retirement review, sell-through planning, style impact preview and bulk confirmation CSV move into a tools column beside the history, or below it on narrower screens with a link to jump there.
- For suppliers, Move in, Data, Audit, Team and Settings (those the person may open) form a separate Administration group in the top navigation. The keyboard focus outline stays inside the navigation.

There are no migrations. Prices, orders and stored records are unchanged.

## 0.1.7 — 2026-12-14

Saved drafts with fractional quantities now explain how Barrow rounds each line before adding it to the total. Prices and saved orders are unchanged.

## 0.1.6 — 2026-12-12

Business can verify the active owner and revoke individual agent tokens. With mail off, only the owner receives a one-use invitation link to share manually. Barrow adds storefront branding, seasonal assortments and private lookbooks, offline orders and scanning, split releases, net terms, prebook deposits, invoice reminders, parcel tracking, cancellation and return credits, and imports from Brandboom, Pepperi and Shopify B2B.

Also includes trade show intake, catalog search, credit reviews, resale certificate renewals, invoice delivery, replacement orders, setup content and account erasure improvements. Preserve branding and the original erasure journal. Apply migrations 0082 through 0091 in order.

## 0.1.5

- The default signed-in storefront, page titles and staff report and quote email subjects use the setup name. Published storefront identities still apply.
- Pin rer 0.2.161 (from 0.2.144): `rer setup` then `rer deploy` publishes the setup name with no commit step.

## 0.1.4

- Deploy without an email provider with `MAIL_PROVIDER=none`. The owner can get a one-use sign-in link with `rer signin`.
- Pin rer 0.2.144 and adopt Base's Business policy stop and decision relay changes.
- Publish the production demo from the released tag.

## 0.1.3

Barrow's work since 0.1.2 (25 Oct), released so its demo opens current code. 28 migrations are added (0051_buying_profiles.sql … 0080_order_notices.sql, all listed in RELEASE.json); the RER CLI pin is 0.2.96.

- Wholesale orders: seasonal prebooks with linked fulfillment releases, seasonal credit holds with a reviewed finance release, finance credit limits, and buyer payment promises.
- Money records: deposit exports reconcile and keep linked financial events; deposit commission no longer overlaps after corrected returns; storefront price display is honoured in selling-unit orders.
- Integrations: QBO source revisions stay owned until reconciliation, linked QBO invoices are confirmed after page updates, Xero scope admission is repaired, and the human-reviewed versioned wholesale entity exchange is complete.
- Agent door: populated carts are preserved in native MCP order forms across signed agent policies; a deactivated sponsor's requests are refused.
- Privacy: account erasure redacts personal native order attribution and return narratives in audit and current revisions; invoice PDFs render retained Unicode buyer names.

## 2026-10-19

- Rebuilt the workspace as the owner-picked order pad: one top bar, a large style card beside a size matrix (styles down, sizes across, Units and Line $), a price change settled inside its own row, and a sticky footer with the running total. Accounts, orders, move-in, data, sign-in and setup take the same look.
- The order pad groups SKUs that end in a size into one style row, jumps to a scanned or typed SKU, and opens a draft to re-prepare it at today's prices.
- New orders record their currency (USD); the invoice CSV reads it, and earlier records keep AUD.
- The demo tells Juniper & Vale's Atlanta market week with US stockists and USD prices.

## 2026-10-16

- Built the picked market-awning design across the run-site homepage, native sign-in and setup, and all wholesale workspace screens. Shared self-hosted Barlow type and tokens replace Outfit and teal styling.
- Added on-site Markdown guides for getting started, trade accounts, ordering, move-in, agent drafts and backup/restore, with the Run Barrow path at `/run`. Installed `/` remains the Lobby.
- Added the run-site deployment configuration and workflow with publishing disabled by default. Updated the pinned RER CLI to 0.2.21.

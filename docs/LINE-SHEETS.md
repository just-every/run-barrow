# Seasonal line sheets and retail prices

Open **Line sheets** in the installed app. The supplier owner, admin or a currently scoped sales manager publishes a separate share for each trade account. Its signed-in purchasers and currently authorized supplier staff can read it; knowing a link never grants another account's prices. Revoking the share closes its page, PDF, order form, activity and new-order doors. Existing orders and their immutable confirmations remain commercial history.

Each account has one active [price book](PRICING.md). **Accounts → Edit account** edits wholesale prices, optional per-variant MSRP in integer minor units, the ISO currency, and separate confirmation PDF and order CSV price preferences. Leave an MSRP entry out to record it as absent. In **Line sheets → Import recipient price book**, paste this CSV (blank MSRP means absent):

```csv
sku,currency,unitCents,msrpCents,minQty
TEE-BLUE-S,USD,1201,2402,1
TEE-BLUE-M,USD,1201,,1
TEE-BLUE-3XL,USD,1601,3202,1
```

Every row in a recipient book has the same currency. Import replaces that account's current assortment and requires its current revision. **Export price book with packing rules** appends `casePack,increment`. Use that header to set the rules in whole base units. An empty packing cell clears that rule. **Export price book CSV** uses the five-column format. Importing that format retains packing rules for existing SKUs. The export prefixes formula-like SKUs with an apostrophe for spreadsheets. If the SKU starts with apostrophes followed by `=`, `+`, `@` or `-`, add one more leading apostrophe when writing the CSV by hand, for example `''+TRAY` for `'+TRAY`.

Both CSV formats include only the effective prices. They omit scheduled revisions, configured selling units, pricing rules, order-value minimums and the USD conversion basis. Import retains selling units and rules for matching SKUs in the destination's current book when its currency stays the same. Use a [Barrow backup](BACKUP-RESTORE.md) to carry all settings to another installation.

Each currency needs a separately priced recipient book. If the account has an order-value minimum, scheduled prices, a conversion basis, configured selling units or pricing rules, change its currency in **Edit account** and review the affected amounts there. The older whole-account CSV format has no currency column and refuses updates to non-USD accounts.

In **Publish line sheet or lookbook**, choose **Seasonal line sheet** and set the name, season, exact eligible SKUs, inclusive ship window and price columns. Both displays gross margin `(MSRP − wholesale) / MSRP`, rounded half up to a basis point (two decimal percent places). Missing or zero MSRP has no margin. MSRP never feeds wholesale order, quote, invoice, tax, payment or commission calculations.

Publication freezes the recipient book, price display and revision. Stock remains an observation from Pier. A changed account book requires a newly published sheet before preparing another order; the old sheet and issued confirmations keep their recorded prices. Confirmation preferences are frozen when the order is prepared. The complete administrative data export remains a complete commercial record.

A size run or fixed assortment is a named set of exact SKU quantities, for example:

```json
[{"id":"spring-run","name":"Spring size run","kind":"run","lines":[{"sku":"TEE-BLUE-S","quantity":1},{"sku":"TEE-BLUE-M","quantity":2},{"sku":"TEE-BLUE-3XL","quantity":1}]}]
```

Use `kind: "assortment"` for a fixed case assortment. Ordering one pack expands exactly those quantities into variant lines. Each size keeps its own wholesale/MSRP and stock rules. An unavailable size blocks the cart; Barrow never moves its quantity to another size. Choose a displayed minimum/case correction explicitly.

On a phone, enter variant quantities or pack counts, then **Preview sheet cart**. **Keep reviewed cart for merge** saves a cart within that screen; choose Merge or Replace for the next preview. **Matrix order form CSV** downloads a fillable style-by-size form. Upload it through the same preview, resolve duplicate/hidden SKU and quantity problems, and prepare only a ready cart. Preparation rechecks current prices and Pier stock. Submit the resulting draft in Orders; supplier approval hands exact SKU/base quantities to Pier.

**Account PDF** includes only the configured price columns, ISO currency, recipient and revision. Orders provides the recorded confirmation PDF and CSV with their independently configured columns. Order totals remain wholesale even when the document shows retail prices.

**Data → Quote conversion → Line-sheet engagement per buyer** shows authenticated buyer opens, visible-item view observations and SKU observations for the report period. Supplier previews do not count. Currency selection keeps quote/order money in one recorded currency, without conversion.

CAD vertical cart forms label their `unitPrice` with an explicit `currency` column; USD forms retain the existing `unitPriceUsd` column. Both upload through the same exact-quantity preview. Existing USD delivery methods are refused for CAD quotes and orders; they are never relabeled or converted implicitly.

For orders with recorded PRI-008 display preferences, monetary CSV exports retain an explicit ISO `currency` column even when a named layout omits it. This also applies to bulk price handoffs; chosen metadata columns keep their order.

## Publish a private shoppable lookbook

Choose the trade account and **Shoppable lookbook** in the publication form. Select the price display and ship window, then add one or more collections. Each collection can have a JPEG image with alternative text and an MP4 clip with a description. JPEGs can be up to 200 KiB each after metadata removal. Keep all media in a lookbook within 768 KiB. Buyers play clips on the signed-in publication page.

Enter each hotspot on a new line as `SKU, horizontal percentage, vertical percentage`. For example, `TEE-BLUE-S, 25, 50` places the marker a quarter of the way across the image and halfway down. Collections without an image present the hotspots as product links. Publish for the selected account. Its approved buyers can open the lookbook in **Line sheets**, and scoped staff can present it from the same view.

Hotspots lead to the usual product quantity controls. Buyers see their current prices, minimums and availability, preview a cart, and submit the resulting draft in **Orders**. Retired variants are marked unavailable and can't be ordered through the lookbook. **Data → Quote conversion → Presentation engagement per buyer** shows buyer opens, views and SKU observations.

Campaigns can use a published lookbook as their source. The signed-in recipient sees the editorial media and their own current prices. An archive retains the media with its publication and restores the share revoked.

## Rebuild a migration presentation

A recipient sheet may include **Presentation collections**, a JSON object with a `title`, `introduction` and `sections`. Each section has `title`, `text` and exact `skus` from the sheet. The account share displays those collections with product links and a private PDF with its recorded primary JPEGs. Each available product link leads to the native variant quantities. Barrow rebuilds these documents from the approved source assortment.

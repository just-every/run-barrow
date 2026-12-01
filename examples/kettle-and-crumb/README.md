# Kettle & Crumb Wholesale

Kettle & Crumb is an invented independent Auckland bakery delivering to 40 cafés. Its dispatch team groups cafés into early Central and North Shore van runs. Croissants travel in trays of six. Cafés can order individual sourdough loaves and pay on seven-day terms.

## Set up a rehearsal

1. Use an empty Barrow checkout. For the Lobby and sign-in name and colour, pass the `setup` fields in [settings.json](settings.json) with `OWNER_EMAIL` and `MAIL_PROVIDER: "none"` in a private mode-0600 answers file. Run `rer setup --answers /absolute/path/answers.json --non-interactive`, then `rer dev` from the checkout. Open the private owner link on that computer and finish setup. For storefront-only review, start with `rer dev` and finish the ordinary owner setup.
2. Open `/app` as owner. In **Settings → Storefront identity**, enter the name, brick accent and white canvas from the example. Under **Storefront navigation**, set Bakery range, Range sheets and Wholesale orders. Use the sample HTTPS support URL for local review. Enter a reason, confirm review and publish. The storefront uses the published identity for the purchaser. Seller identity on invoices is configured separately.
3. In Pier, create two customer parties and receive `KC-CROISSANT` and `KC-SOURDOUGH` into sellable stock, counted as individual pastries and loaves. Connect [the Pier stock desk](../../README.md#connect-the-stock-desk). In Barrow, create the two example trade accounts manually with those exact Pier IDs. Select **NZD** for the price book and enter the route name in **Territory**. Leave structured billing and delivery locations unset for this local exercise. The public application and structured address workflows currently assume US inputs.
4. For each account, choose it under **Line sheets → Import recipient price book**, paste [price-book.csv](price-book.csv) and import it. Rows replace the recipient assortment. The same policy can be entered directly on either account as `KC-CROISSANT,260,6,6,6` and `KC-SOURDOUGH,720,1` under **Agreed prices**.
5. Search **Accounts** for `central dawn` and check the account card. In **Data → Download your commercial records**, check `territory` and `currency` in Accounts (CSV) and the packing rules in Prices (CSV).
6. As the linked buyer, open **Bakery range** and try ordering seven croissants. The order is refused with a valid quantity suggestion. Choose 12, a two-tray order at NZD 31.20, and submit it from **Wholesale orders**. A supplier approves and Pier reserves exactly 12 individual croissants. Download the invoice and check its NZD currency and 3120 minor-unit total.

The buyer must sign in with the email that owns the account. For local review using the built-in member persona, create the sample account with `member@dev.localhost` as its email from the start and use `rer dev --as member`. Territory groups accounts for review and export. The dispatch team still schedules its van runs in its own dispatch process.

## Preserve the adaptation

Keep the example inputs or your own adaptation commits. Use [the backup and upgrade guide](../../docs/BACKUP-RESTORE.md) to restore the published storefront, account territories, NZD book and exact packing rules with the current erasure journal. In a rehearsal restore, verify the same route search, stock rules and invoice amounts before upgrading. Keep the same Pier origin when restoring order history for continued fulfillment.

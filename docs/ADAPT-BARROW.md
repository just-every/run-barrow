# Adapt Barrow for your business

Start with [Get started](GETTING-STARTED.md) and sign in to the installed `/app` as owner. You can verify the settings and export below before connecting Pier. Use test accounts for the first pass.

## Publish buyer-facing branding

1. Open **Settings → Storefront identity**. Enter the merchant display name and the complete HTTPS support URL. Choose an accessible accent and page colour.
2. Under **Storefront navigation**, rename or reorder the three buyer pages. Keep a distinct label for each page. To replace the mark, choose a JPEG already accepted by this installation.
3. Enter a publication reason, confirm the review and select **Publish storefront identity**. Open `/app` as a buyer in a separate browser profile to check its title, header, colours, support link and navigation.

These settings cover the signed-in storefront. The signed-out Lobby and auth screens use the setup answers `APP_NAME` and `PRIMARY_COLOR`, saved to `src/branding.json`. The Lobby's description comes from `src/identity.ts`, which also supplies identity to the public run site. Recorded seller identity and commercial documents have separate settings. Keep project and deployment IDs when working on the seed.

For scripted setup on your own installation, read the current `branding.revision` from `GET /api/barrow/storefront/settings`. As the signed-in owner, send `storefront.save` through `POST /api/barrow/commands` with the new display name, support URL, `accent`, `canvas`, that revision, `reviewed: true` and a reason. Supply `navigation` entries with `page` values `catalog`, `sheets` and `orders` if you change the labels. A stale revision requires reload and review before retry.

## Categorise trade accounts

Use **Accounts → Add trade account → Account tags** for business categories such as replenishment site. Pick a naming convention your team can reuse, for example `site:central`. Search for the tag in **Find trade accounts**, then check **Data → Download your commercial records → Accounts (CSV)** for the `tags` column. See [trade accounts](ACCOUNTS.md) for the field format and exports.

Tags are account metadata. Use operational labels that are suitable for the people who can read the account. Use existing price, location and staff settings to control what people can buy or see.

## Apply an order rule per account

In the same account form, choose the price book currency and set the minimum order in that currency's minor units. For example, `4500` represents £45 in a GBP book. New accounts start at zero. The minimum is checked against the priced order at preparation and submission. Verify the account card and export, then try below and at the minimum with a live Pier connection and an agreed SKU that has stock. See [orders and invoices](ORDERS.md).

For repeatable examples, keep your business values in a separate example or your own edition and apply them through the settings and account commands. [Brightpath Physio](../examples/brightpath-physio/README.md) uses this approach for four Leeds clinics.

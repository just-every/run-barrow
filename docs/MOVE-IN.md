# Trade account move-in

The server-only entry point is `src/barrow/imports/index.ts`. It uses the real
Base import-kit D1 engine copied, without tests or modifications, from
`references/gr-barrow-1/base/modules/import-kit/src` at committed Base revision
`fc0e1041efa55771142bbb57c4ab4743147e264d`. The copy is in
`src/modules/import-kit/src`. `0015_import_kit.sql` materializes every schema
export in `initializeD1ImportStorage` order, including preparation steps,
stream origins, legacy receipt conversion, native staging, custody revisions,
reversal fences and retirement. Apply it through the normal migration path.
The Worker requires the foundation's `nodejs_compat` support.

## File shape

Use UTF-8 CSV with these exact case-sensitive headers, in this order:

```csv
accountId,name,email,pierCustomerId,termsDays,minimumCents,sku,unitCents,minQty
trade-river,River Grocer,buyer@river.example,pier-river,14,10000,APPLE-BOX,2500,2
trade-river,River Grocer,buyer@river.example,pier-river,14,10000,PEAR-BOX,3000,1
```

`accountId` is the source system's stable non-email ID and becomes the native
`bw_accounts.id`; changing an email does not change the account identity.
`pierCustomerId` is the exact, explicitly supplied Pier party ID. Both IDs use
letters, digits, dot, underscore, colon or dash, starting with a letter or digit,
and are at most 100 characters. No customer matching or guessing occurs.

Repeat an account row for each unique SKU. All repeated account fields must
agree. An account without prices has all three price columns empty. Email is
lowercase, trimmed and valid; names preserve business capitalization and must
be nonempty trimmed text. Different accounts cannot share an email, including
existing native accounts. The parent-owned native unique index also enforces
email uniqueness during concurrent transactions.

All money is integer cents, zero or greater. `termsDays` is a nonnegative
integer; `minQty` is a positive integer. Decimal prices, currency symbols,
exponents, signs and leading zeros are rejected. Numeric values must fit safe
JavaScript integers. Each account has at most 200 prices and each SKU appears
once per account. Files are at most 256 KiB, 1000 account/price rows and 200
distinct accounts. BOM, CRLF and ordinary CSV quoting are supported. Unknown
columns, mismatched counts, conflicting duplicates and broken quotes reject.

Every dry run reconciles the source against the planned Barrow records:
accounts, price rows and the USD sums of unit-price and order-minimum cents on
both sides, with new, updated and unchanged accounts. Each price SKU must be an
active item in the connected Pier catalog; an unknown SKU is an error naming the
account and SKU, and when Pier cannot be read the dry run says the check did not
run and apply refuses. Apply records the owner/admin's approval of the exact
fingerprint, with those counts and sums, in the commercial audit (MOVE-007).

The fixture `fixtures/trade-accounts.csv` is illustrative input for a human
move-in (its SKUs must exist in the connected Pier); it is never loaded automatically and creates no sign-in grants,
invitations, orders, messages, background jobs or Pier mutations.

## Native integration

The parent supplies `bw_accounts(id TEXT PRIMARY KEY, value_json TEXT NOT NULL,
revision TEXT NOT NULL)` and `bw_orders.account_id`. Every account JSON has
exactly `{name,email,pierCustomerId,termsDays,minimumCents,prices}`; each price
has exactly `{sku,unitCents,minQty}`. Reuse `validateAccountValue` for manual
account editing. Revisions must change on every manual write.

Each exported action takes a real D1 binding and a trusted actor `{id,role}`
obtained from the native authenticated server handler. Each action checks that
the current `oa_operators` row is active, that its stored role equals the
actor's role, and that it is owner/admin. The kit repeats this SQL authority
predicate within atomic batches and SELECT fences. Route guards alone do not
authorize these functions. Never accept the actor, native erase SQL or
checkpoint SQL from a browser payload.

1. Call `dryRunAccountImport(db,actor,{csv,namespace?})`. It returns
   `{plan,fingerprint,counts,diagnostics}` without database mutations. Show the
   account changes, counts, diagnostics and fingerprint for explicit human
   review. An invalid file throws an error with a product error `code`.
2. After the human approves, call
   `applyAccountImport(db,actor,{csv,namespace?,fingerprint})`. It rebuilds the
   reviewed plan and refuses changed source, changed account snapshots or a
   different fingerprint. It saves retained originals, source ownership,
   before-images and provenance through `createD1ImportJob`, then applies.
   Input cannot supply an executable plan. The operation key is derived from
   the approved fingerprint; exact resubmission resumes its durable job.
3. Each call commits at most one batch of ten accounts. Repeat the identical
   approved apply request while `job.state` is `queued` or `applying`, showing
   `checkpoint/total`, until `completed`. Do not retry failures automatically;
   surface the conflict and let the operator choose the next action. A failed
   request leaves prior successful batches durable.
4. `listAccountImports(db,actor,limit=50)` returns the newest journals (limit
   1–100). `getAccountImport(db,actor,id)` returns `{job,originals,undoReport}`
   with digest-checked original bytes and the native kit's reversal report.
5. `undoAccountImport(db,actor,id)` reverses a completed import. Repeat only
   while the returned state is `undoing`, until `undone`. A later order
   referring to any imported account blocks undo; an order arriving during
   preflight also fails the transaction's dependency guard. Full native
   values and revisions are fenced, so an operator edit is preserved. A
   newer import must be undone before its predecessor. Partial apply is not
   silently rolled back; fix the conflict and explicitly resume its request.

The effective source namespace is the supplied namespace (default
`barrow-trade-accounts`) plus the exact file SHA-256. Each distinct export can
supersede an unchanged earlier imported account, while the native account ID
stays stable. Custody is bound to the durable installation trade administration
grant, so an active owner/admin can inspect and undo jobs after restore; no
restored operator row ID is trusted. The reviewed payload includes complete
native before-images to detect edits made without changing revision. The thin
adapter uses Base's internal validated `stored` reader only to restore those
reviewed snapshots for an explicit resume; publication remains the public kit
engine and exact SQL guards.

## Person erasure and portability

Call `retireAccountImportCustody(db,actor,{accountId,email,nativeStatements,
checkpoint})` from the native account erasure handler. `email` is the exact
lowercase identifier from the native erasure plan, never a substring. Supply
the native deletion/redaction plan as inert `{sql,params}` statements and the
real portability module's `redactionStatements()` mapped to the same shape.
For an account with no retained order dependency, the native deletion includes
`DELETE FROM bw_accounts WHERE id=?`; any order retention or redaction is the
native erasure planner's responsibility. Do not commit native deletion first.

The wrapper calls Base `retireD1ImportCustody` with target
`{kind:'account',id:accountId}`, exact `values:[email]`, exact retained payload
matching and exact CSV email-column matching. It removes affected account
records and reversal before-images throughout custody, withdraws entire
affected originals (a shared file may contain peer accounts), retires headers
that contain the exact identifier, and writes the value-free erasure journal.
Native SQL, custody changes and the portability checkpoint commit in one D1
batch with current owner/admin authority. Export the complete kit tables and
erasure journal with domain data and portability's journal/epochs; older
archives must be rejected by portability's existing restore fence. A missing
checkpoint fails closed. Do not fabricate a checkpoint or recreate custody
from sanitized source after erasure.

No test suite, build, dev server or heavy process was run by this subsystem
lane; the integrating parent owns the targeted real-D1 and transport checks.

Account price books use USD integer cents; the catalog API labels that currency and each new order snapshots it. CSV amounts are not converted. Legacy order records retain their recorded currency (AUD when the old record has no currency field), including after restore.

## Shopify B2B customers

In Shopify admin, open **Customers**, filter the segment with
`companies IS NOT NULL`, and export the matching customers as **Plain CSV file**.
Keep the exported column names and UTF-8 encoding. [Shopify’s export guide](https://help.shopify.com/en/manual/customers/import-export-customers)
and [B2B segment filter reference](https://help.shopify.com/en/manual/customers/customer-segmentation/reference-guide/shopify-segments#companies)
show the export and filter.

In Barrow, sign in as owner and open **Move in → Shopify B2B customers**. Enter
the source store’s `myshopify.com` domain, upload the CSV and select **Read
customer CSV**. Choose one primary profile per company. Confirm its company
name and enter the numeric company ID from Shopify’s company page and the exact
customer ID from Pier. Select the US default address as a ship-to if you have
confirmed its purpose. Preview the mappings, possible duplicate companies,
skipped rows and **Fields not imported**. Enter a reason and apply the reviewed
fingerprint.

New accounts are on hold in USD for terms and price review. In **Accounts**,
use **Send invitation** when the primary buyer is ready to accept access. The
store and Shopify company ID identify each account. Reapplying preserves
existing records. Resolve duplicate or missing email rows in Shopify or leave
them unselected.

The CSV supplies the account email and company name and can supply one US
ship-to. The review lists populated fields left out by row, including contact
names, phones, marketing consent, lifetime totals, tax flags, notes, tags and
metafields. Skipped rows are omitted entirely. Shopify’s export does not include
the company IDs, other company locations, catalogs, terms or individual orders.
The owner’s audit and source-import record retain the approved plan, omitted
column names and file digest. Keep the original CSV for your records.

Files can contain up to 500 rows and 256 KiB, with up to 25 selected profiles
per review. For larger exports, split the CSV into files with the same header.

## Pepperi item and order move-in

Sign in as the owner and choose **Move in → Source system → Pepperi**.

1. Set up the destination trade accounts and current SKU prices in **Accounts**.
   To use the trade-account CSV on this page, map your supplied customer and price
   exports to the Barrow columns above first. Pepperi order history prices stay
   with their source orders.
2. Run Advanced Export of Items in Pepperi. Include Item Code and Parent Code for a matrix. You can include Pepperi ID and
   parent style rows. Upload the XLSX or Excel 97–2003 XLS workbook and use
   **Workbook sheet and columns** for custom headings or a workbook with several
   sheets. The default case-pack heading is **Case Quantity**. Select the
   increment heading if your export uses a different name from **Increment**.
   [Pepperi item export instructions](https://support.pepperi.com/hc/en-us/articles/201855438-Advance-Export-of-Items)
3. Upload one or more UTF-8 outbound sales order files. Use Pepperi's default
   `SalesTransaction` XML attachment or file-exchange export. The file can have
   an `.xml` or `.txt` extension. If totals contain a currency symbol instead of
   an ISO code, enter the currency code for those files. Upload different
   symbols in separate batches, including when the same symbol represents
   different currencies. Keep a stable tenant
   identifier for the source installation. [Pepperi XML export instructions](https://support.pepperi.com/hc/en-us/articles/115002233227-Export-Order-File-with-XML-extension-not-txt-extension)
4. Preview to see the source keys, then choose an existing Barrow account for
   each customer and an existing SKU for each sellable item. Use the same
   Barrow account for a Pepperi customer across batches. Parent rows are
   retained as styles. Preview again and compare source and planned counts,
   quantities and currency totals. Check the displayed case packs and increments
   against each account's minimums. For dated price books, align those rules in
   Accounts first. For minor-unit totals, the adapter checks line quantity and
   effective unit price, then applies supplied order discounts, tax and shipping.
5. Enter the approval reason, confirm the reviewed fingerprint and apply.
   Review the fields that remain only in the original workbook or XML.
   Barrow retains the workbook, XML and orders in the owner export's
   `sourceimports` and `sourcehistory`. The applied order history is independent
   of live Barrow orders and Pier reservations. Replaying an approval or uploading
   the same orders in renamed files keeps one history row per source order.

A batch accepts up to 500 item rows in a workbook of up to 512 KiB and up to 30
order files totalling 256 KiB and 500 lines. Upload the outbound workflow XML for
orders. Pepperi's order-history update CSVs are used to load data into Pepperi.

## NuORDER reviewed source batch

The owner selects **NuORDER** in the existing Move in manifest form. The native
HTTP doors are `POST /api/barrow/imports/nuorder/preview` and
`POST /api/barrow/imports/nuorder/apply`. This is a supplied export adapter,
not a claim that every brand uses one standard NuORDER archive.

The JSON manifest contains `tenant`, `products`, `orders`, `authority`, `scope`
and optional `images` and `lists`. Each source table is either `{name,csv}` or
`{name,base64,sheet}` for an XLSX or Excel 97–2003 binary XLS workbook, with an exact sheet name. The binary reader accepts ordinary values and native Excel dates; formulas, encryption, macros and external workbook links are refused. Each table accepts `columns`,
a mapping from the logical field below to the brand's actual source header.
Unrecognized source columns are retained verbatim and reported as retained only.
CSV files are bounded to 256 KiB and 500 rows; workbooks to 1 MiB before parsing,
with formula and unsafe archive refusal inherited from the existing workbook reader. The complete NuORDER manifest is bounded to 18 MiB; split larger supplied exports into separately reviewed batches.

| Logical product field | Default source header |
| --- | --- |
| id, style, color, size | Product ID, Style Number, Color, Size |
| upc, season, archived | UPC, Season, Archived |
| casePack, increment | Case Pack, Increment |

`Archived` is explicitly `true` or `false`. Active products must map to existing
active Pier SKUs; source UPC must match Pier's barcode. Archived product metadata
is retained as a removed listing. Pier remains the product and stock authority;
this importer creates neither stock nor Pier items. Style, color, size, UPC and
season remain in the retained source and catalog metadata. Case packs and
increments feed the existing account quantity rules for entitled SKUs, including
products absent from the imported order lines. No source product adds an account price.

| Logical order field | Default source header |
| --- | --- |
| id, customerId, productId | Order Number, Company Code, Product ID |
| currency, total, shipping | Currency, Order Total, Shipping |
| status, date, quantity | Status, Order Date, Quantity |
| unitPrice, openQuantity | Wholesale Price, Open Quantity |
| po, shipStart, shipEnd | Customer PO, Ship Start, Ship End |

Order rows repeat their header and contain one mapped product each. An optional
`type` mapping defaults to `Type`; a supplied value other than `Order` refuses. Currency is
an explicit ISO code, amounts are exact decimal currency units, and open quantity
is a nonnegative whole number no larger than ordered quantity. Conflicting repeated
headers and duplicate mapped order lines refuse. `authority` uses `system: supplied`
with explicit `customers` from source company IDs to native account IDs and
`products` from source product IDs to Pier SKUs. `scope` declares ISO dates or
null in `from` and `to`, `filters` and `fullTenant`. Optional `lists` use the
existing supplied list CSV shape: desired quantities only, initially private,
repriced through the current cart preview, included in reconciliation and export.

Downloaded JPEGs use `images: [{name,base64}]`. The default `imageRule` is
`{style}_{color}_{slot}.jpg`; a supplied rule may also use `{size}` or `{upc}`.
It must include a style or UPC key and a slot. Slots 1 through 9 match exact
filenames to supplied product variants; omitting size attaches to all matching
sizes. A later upload replaces its exact variant slot without adding a duplicate.
Slot 1 feeds the existing primary document image. Other slots remain private
catalog references. Existing ORD-014 JPEG sanitization, the 200 KiB limit and
installation-only custody apply; identical sanitized bytes share one media row.

An unmatched downloaded JPEG is held privately in the retained source batch,
separately from retrieval failures. A later approved import for the same tenant
rechecks held names against the new products and rule. The source batch and its
held bytes travel in owner archives. Each batch accepts fifty files or URLs and
a tenant retains at most five hundred held filenames through this door; full
CAT-010 archive batches are still separate work.

For an export-supplied URL, use `{name,url,style}` instead of base64 and explicitly
set `retrieveImages: true` and `imageHosts: ["media.example.test"]`. Each URL must
name an exact declared public HTTPS host, with no credentials, query, fragment or
custom port. Both address families are resolved over authenticated HTTPS; every returned address must be public. A TLS socket connects to the checked address with the original hostname, so a later DNS change cannot redirect it to a private address. Redirects are refused. The five-second bound includes resolution, TLS and body streaming; transferred body bytes stop at 204 KiB, before the 200 KiB sanitized limit, and both preview and apply retrieve the current bytes. Changed
bytes invalidate the old approval. Only images that fail retrieval or JPEG
validation appear in `missingImages`, by source style, filename and safe reason;
nonmatching downloaded files appear in `heldImages`. A failed URL cannot silently
reuse older held bytes. No image is served on a new public download door and no
malware verdict is claimed. CT approved this owner-operated migration boundary with riders on 27 October 2026; broader catalog-media delegation and delivery remain separate receiving duties.

Optional `priceBooks` entries each name a mapped `customerId` and a separately
supplied `file` in the same CSV or workbook table shape. Logical fields `productId`,
`currency`, `unitPrice` and `minQty` default to `Product ID`, `Currency`,
`Wholesale Price` and `Minimum Quantity`; explicit `columns` map brand headers.
Each account receives one current USD or CAD book of active mapped products,
with exact decimal source prices and whole minimum quantities. The preview
compares source and planned row counts and sums of unit cents per book; only
fingerprint approval replaces the current account book. Product packs and
increments still apply. Dated book revisions, configured selling units or pricing rules require review
through the native account door before replacement. Historical order prices never
activate a current book and remain unchanged when a supplied current book changes.

After applying, use the native Line sheets publishing door to rebuild a CAT-003
recipient document from the imported SKU assortment, current book, season and ship
window. Its PDF retains that recipient snapshot. The optional **Presentation collections** field rebuilds editorial text and product collections on that same recipient share. Its hotspots link to eligible native products, its PDF embeds the approved primary JPEGs, and price, stock, current book and share-revocation checks remain active. For new editorial images, video and positioned hotspots, use the [native shoppable lookbook editor](LINE-SHEETS.md#publish-a-private-shoppable-lookbook).

For example, publish the imported SKU assortment with this optional presentation:

```json
{"title":"Spring presentation","introduction":"Approved imported assortment.","sections":[{"title":"Pantry collection","text":"Source products rebuilt for this buyer.","skus":["OAT-1"]}]}
```

When a source ledger is supplied, add `receivables` with `file`, `mappings` and optional `dispositions`. The table's logical fields `id`, `orderId`, `customerId`, `currency` and `balance` default to `Invoice ID`, `Order Number`, `Company Code`, `Currency` and `Balance`; `file.columns` maps other brand headers. Every invoice must name a supplied order with the same mapped company and currency. Original columns and artifacts stay in private source custody and the owner export.

Map each source invoice ID to an issued native order ID to compare independently against its recorded invoice outstanding after captured-principal allocations and applied credits. The preview shows source and planned counts and exact per-currency balances. A missing, duplicate, foreign-account or wrong-currency target refuses activation. A balance difference requires its own explicit owner disposition; changing the native invoice or financial records invalidates the reviewed fingerprint. Alternatively, map an invoice to `retain-history` and give its disposition: that balance remains labeled source ledger history and grants no native collection authority. The source ledger remains authoritative; recorded native outstanding is not proof of provider-confirmed unpaid balances. Applying the comparison never issues invoices, allocates money or rewrites a native balance.

```json
{"receivables":{"file":{"name":"ledger.csv","csv":"Invoice ID,Order Number,Company Code,Currency,Balance\ninvoice-1,NU-1,store-1,USD,100.00\n"},"mappings":{"invoice-1":"retain-history"},"dispositions":{"invoice-1":"Retain source collection authority; create no native debt."}}}
```

Preview writes nothing. It names original columns, product and archived counts,
image-slot targets, held filenames, retrieval failures by style, supplied current books, retained-only fields, missing entities, line and list counts,
per-currency order value and open quantities. Apply requires the exact fingerprint
and a nonempty owner reason; stale source or native data refuses. Approval is
recorded as `import.approved`. All order records are labeled retained source
history, including open ones. Replay creates no second history record or list,
and imports never reserve stock, issue an invoice, collect payment or send mail.
NuORDER retailer-network orders stop arriving at cutover. Companies and buyers
remain MOVE-009's. Missing source exports and provider rights remain labeled boundaries; this adapter makes no provider-access, legal-adequacy or malware claim. Broader media delivery, catalog delegation, manifests, erasure and scanning remain with their named receiving clauses.


## Brandboom customer workbooks

In Brandboom, sign in with access to the relevant customer list. From the
Visitor’s Page, open **Customers → Download Customers**. In Barrow, sign in as
owner and open **Move in → Brandboom customers**. Enter a consistent name or ID
for the Brandboom account, upload its customer `.xls` file (up to 1 MiB and
500 rows) and preview. Enter each customer's exact Pier customer ID. If a
customer has multiple emails, choose the account email. If its email is blank,
enter the verified email. Preview again, review the mappings and row messages,
then enter an approval reason and apply. [Brandboom's export instructions](https://support.brandboom.com/en/articles/14121862-import-or-export-customers-in-bulk)

Barrow groups cards by **Customer Code 1** and uses **Customer Code 2** for
separate locations. **Type** `B` creates a bill-to, `S` creates a ship-to and
a blank type creates both. Use text cells for codes and ZIPs with leading zeros.
The preview compares source cards and bill-to and ship-to entries with the
Barrow accounts and locations planned for creation. It reports repeated cards,
incomplete and non-US addresses, alternate emails and columns kept in the
original workbook only, including populated cells without a header. Conflicting
cards and account identity collisions block apply. The owner can retrieve the
original workbook and its report at `/api/barrow/export/sourceimports.csv`.

Accounts arrive on hold with empty price lists. Set terms and prices in
**Accounts**. **Send invitation** invites the selected email as a purchaser
with a zero per-order limit. Use **Company users** to review other rights,
limits or additional buyers. Reapplying
the same workbook and mappings returns the existing import reference. Use
**Accounts** and **Locations** for changes to an already imported customer.
Erasure retires shared workbook custody. Later workbooks for the same Brandboom
source account can import customers outside the retired batches.

This export supplies customer cards. Importing products, prices and terms,
orders and financial history requires separate sources. Lookbook layouts and
images are also outside the customer workbook.

## NuORDER Company and Buyer workbooks

In **Move in**, choose **NuORDER companies and buyers**. Upload a JSON manifest
with `tenant`, `companies`, `buyers`, `locations`, `accounts`, `reps`,
`priceLists`, `catalogs` and `effectiveOn`. The three source tables accept
`{name, csv}` or `{name, base64, sheet}` with an exact sheet name for XLSX or
values-only Excel 97–2003 XLS. Each table accepts at most 500 data rows;
workbooks retain the existing 1 MiB limit. Formulas, macros, links and embedded
objects are refused. Original source tables and explicit mappings remain in
private installation custody and the owner's source-import export and archive.

Use the documented source headers below, or each table's `columns` object to
map a named semantic key to an exact brand-specific header. For example, a
NuORDER export headed Company Code uses `companies.columns: {code: "Company Code"}`.
Unknown columns
are listed as retained-only fields in preview. Authentication material must be
removed from the export: password, credential, secret, token and session
columns refuse intake. No source flag imports sign-in or company authority.

| Table | Semantic key | Default source column | Native target |
| --- | --- | --- | --- |
| Companies | code | Customer Code | Stable identity within the exact source tenant |
| Companies | name | Customer Name | Account name |
| Companies | email | Company Email | Immutable native account email; normalized exact-email collision review |
| Companies | currency | Currency | Explicit USD, CAD, EUR, GBP or NZD; no inferred conversion |
| Companies | terms | Payment Terms | Net 0 through Net 365; account terms only |
| Companies | rep | Sales Rep | Named active Native rep and dated ACC-006 primary assignment |
| Companies | priceList | Price List | Explicit reference to a reviewed existing native account's current price book |
| Companies | catalogs | Catalogs | Semicolon-separated source labels mapped to native assortment labels |
| Buyers | code | Customer Code | Linked company |
| Buyers | email | Buyer Email | Stable exact-email invitation identity within the source company |
| Buyers | name | Buyer Name | Pending ACC-002 invitation display name |
| Locations | code | Customer Code | Linked company |
| Locations | id | Location Code | Stable source location key within that company |
| Locations | kind | Type | `bill-to` or `ship-to` |
| Locations | name | Location Name | Address display name |
| Locations | line1 | Address 1 | Required street address |
| Locations | line2 | Address 2 | Optional second street line |
| Locations | city | City | Required city |
| Locations | state | State | US state or territory code |
| Locations | zip | Postal Code | State-consistent ZIP format, not carrier verification |
| Locations | deliveryInstructions | Delivery Instructions | Optional ship-to instructions |

Supply one Companies row per customer code and one Buyers row per exact buyer
email. Locations is a separate table or workbook sheet, with one row per
location code: include every supplied billing address and both stores when a
company has two ship-tos. A duplicate company code is an error, not a second
location. The first supplied location of each kind becomes its default only
when no native default exists. Later imports preserve native address edits,
archiving and defaults.

`accounts` maps each source code to `{id, pierCustomerId}`. Those are deliberate
native identities, never inferred from a company name or email. `reps` maps an
exact source label to an active native rep's user ID. `priceLists` maps a source
price-list label to the native account whose current book supplies its prices
and order minimum; its ISO currency must match the source company's currency.
A referenced book with dated revisions is refused, and a first import cannot
replace a target's dated pricing or configured selling rules; resolve those
through Accounts before selecting the reviewed current book.
`catalogs` maps source labels to the existing assortment labels used in Accounts;
these labels grant no additional product or user authority. `effectiveOn` is the
explicit reviewed YYYY-MM-DD start date of the primary rep assignment. Existing
primary assignments must be resolved through the native Rep assignments screen;
the importer never transfers or revives an ended assignment.

Preview shows source and planned counts for companies, buyers, locations, rep
assignments, referenced books and catalog assignments. Currency totals compare
price-row counts, exact integer unit-price cents and order-minimum cents from
the explicitly referenced native books against planned accounts. These are
reference-book totals, not balances, receivables or a source credit-limit claim.
Missing billing or delivery source records, rejected fields, unknown references,
duplicate codes and email collisions are explicit. Preview writes no native
record and sends no invitation. The fingerprint fences the source bytes,
column mappings, identity claims, book revisions, rep grants and native state.
Changed state requires a new preview and approval.

Before apply, the signed-in owner reviews every listed buyer and explicitly
approves each invitation alongside the exact fingerprint and an attributed
reason. The importer uses ACC-002's existing single-use, exact-email, seven-day
invitation: purchaser rights, all company locations, zero per-order and approval
limits, no administrator rights. A fresh native sign-in and explicit acceptance
are still required. Supplier identities, other companies' identities and
unrelated pending memberships refuse the import invitation rather than silently
joining or replacing them. Broader rights are reviewed separately in Accounts.

Companies, locations, rep assignments and source custody commit together.
Invitations then commit individually with a stable source link in the same
transaction as the invitation. After interruption, repeat the **same manifest,
fingerprint and explicit approval**: committed entities and invitations stay
unchanged, and only the remaining reviewed invitations are requested. A lost
mail response is not resent by replay. Native edits are preserved. Changed
source identity or location contents are refused after import and must use
native review controls. Restored approvals cannot resume under a different
native owner identity; restored memberships and assignments remain inactive.
Erasing a buyer retires matching source custody and blocks stale replay and
older-archive restoration through DATA-003's current independent journal.

Owner JSON and per-kind CSV exports include `companyusers`,
`companyinvitations`, `repassignments`, accounts, prices, locations and
`sourceimports`. Invitation exports contain no token, token digest or login
material. Source custody and company authority records remain owner-only;
buyer exports retain their existing account and finance scope.

This slice does not establish access to a real NuORDER tenant or source-use
rights. Equivalent NuORDER API reads and source credit-status activation remain
owed by MOVE-009. Credit status is a retained-only field; it does not grant
credit, set a hold or release one. Saved lists and product pack or increment
rules use the existing NuORDER history importer, ORD-002 and PRI-003, with
MOVE-007 reconciliation. Extra manifest sections refuse this bounded door
instead of silently discarding those entities. No order, payment, automatic
provider financing approval or outreach other than the explicitly approved
ACC-002 invitations is created.

## Pepperi Accounts workbook

In Pepperi Web Admin, open **Accounts → Import** and click the export arrow to
download your existing Accounts workbook. Use the single-sheet XLS or XLSX
export for standalone customers. [Pepperi's export instructions](https://support.pepperi.com/hc/en-us/articles/203508333-Upload-Accounts-without-chain-stores-branches)

As a Barrow owner, open **Move in → Source system → Pepperi accounts** and
upload the workbook. Use the Pepperi organization ID as `tenant` and list each
exported Account ID with its exact Pier customer ID. Supply a reviewed email
for any account whose export email is blank.

```json
{
  "tenant": "12345",
  "accounts": {
    "0007": { "pierCustomerId": "pier-plain-air" },
    "ST-003": { "pierCustomerId": "pier-ines", "email": "orders@despensaines.example" }
  }
}
```

Preview the import, review the mappings, then enter a reason and apply the
reviewed fingerprint. Barrow uses `Account ID` (or `ExternalID`), `Name` (or
`Account Name`), `Email` (or `Email Address` or `E-mail`) and optional `City`
and `State`. Keep IDs with leading
zeros as text. For customized export headers, add a `columns` object with the
exact workbook headings, such as `{"code":"Customer Number","name":"Store"}`.
The optional mapping keys are `code`, `name`, `email`, `city` and `state`.
Each workbook can contain up to 200 distinct accounts and 500 data rows and
must be at most 1 MiB. Split dense workbooks if the original and review exceed
the retention limit. The preview reconciles the source and planned account counts,
names repeated rows, and lists every unmapped column with its populated row count.
Barrow retains those fields in the original workbook, including addresses,
dates and price-list names. This door creates no location records and applies
no source prices or terms. Conflicting duplicates or identities already in use
block apply. Review chain stores and branches separately.
[Pepperi's account field reference](https://support.pepperi.com/hc/en-us/articles/201854908-Explanation-of-Account-Fields)

Imported accounts start on hold with empty price lists and zero defaults for
payment days and order minimums. Set prices and terms in **Accounts** before
activating and inviting buyers. Replaying the same workbook and mapping returns
the existing import reference. Use **Accounts** to edit imported profiles. The
original workbook and review appear in the owner's `sourceimports` data export
and the installation archive. Erasing an imported account or one of its company
users retires the batch's original and review. An unused account can be removed
through the existing account erasure door.

## Brandboom reviewed exports

In **Move in**, select **Brandboom**. Use exports from one showroom and give
it a stable showroom ID. Upload the original product XLS, customer XLS, and
detailed order CSV, XLS or XLSX. Review the customer IDs, address destinations,
product mappings, source and planned totals, and diagnostics before approving
the fingerprint. The Brandboom import journal lets the owner download the
original files and see the saved field diagnostics.

- **Products.** In Products, choose **Export Products** in the product status
  menu. If you cannot see Export, have the showroom owner grant **Edit
  Products**. The variant table uses **Style ID**, **Option Code**, **Size**
  and **SKU Number**. It also reads **UPC**, **Season**, **Wholesale Price**
  or **Wholesale (USD)**, **Case Pack**, **Order Increment** and **Inactive**
  when supplied. Source wholesale prices are retained for review. Existing
  Barrow listings keep their visibility and price books keep their prices.
  Pack rules apply to active source SKUs already priced for the mapped
  accounts. Inactive variants remain available for historical order mapping.
- **Customers.** On the Visitors page, choose **Customers → Download
  Customers**. Use **Customer Code 1** (or **Customer ID**) as the company
  identity. **Type** `B` means billing, `S` means shipping, and a blank
  **Type** maps a populated address to both. Use **Customer Code 2** to
  identify multiple locations of the same kind for one customer. Separate
  cards for the same customer can carry different buyer emails. Review
  **Address Name**, **Address 1**, **Address 2**, **City**, **State**, **ZIP**
  and **Country**. Review errors identify the source file, row and field;
  correct the export before applying. Barrow format-checks US addresses.
- **Orders.** A Brandboom account owner enables CSV or Excel downloads in
  **Account Settings → Settings**. From Orders or the order form, export a
  detailed template with a header row and one row per variant line. Include
  **Order ID** or **Order Number**, the same customer ID column as in the
  customer export, **SKU Number** or style/option/size, **Order Status**,
  **Shipment Status**, **Currency**, **Order Total**, **Quantity** and **Unit
  Price**. Include **Open Quantity** on each line of partially shipped orders.
  Include **Open Merchandise Total** where your template supplies it so Barrow
  can compare it against open quantities times historical unit prices.
  When that total is absent, Barrow labels the source value as calculated
  from the lines. Without an explicit open quantity, an unshipped commitment
  uses the ordered quantity and a shipped order uses zero. Shipping and the
  original order totals appear separately. Use Excel date cells or ISO
  calendar days, and decimal amounts without currency symbols.
- **Images and presentations.** To retain embedded order images in the original,
  Brandboom documents duplicating a template, adding **Image** to the product
  table and saving as Excel. The journal keeps those original bytes. Brandboom
  move-in reports absent image files and lookbook layouts separately. Upload
  usable images through Catalog and rebuild presentations in Line sheets.

Enter your exact customer mapping in the JSON field. Two customers with the
same company name must map to separate accounts by ID. When a product SKU
already matches Pier, a separate SKU mapping is optional. Use `Style ID|Option
Code|Size` as the mapping key for a variant exported without a SKU Number.
Use empty segments for blank option codes or sizes.

```json
{
  "accounts": {"store-101": "east-store", "store-202": "west-store"},
  "skus": {"source-red-small": "RED-S"},
  "statuses": {"Ready to pack": "open"},
  "orders": {"sheet": "Details", "columns": {"price": "Net Unit Price"}}
}
```

The optional `statuses` mapping accepts `open`, `partial` or `closed` for
exact source labels. Brandboom's Open and Reopen statuses describe unplaced
orders. Void also has no open commitment. Complete and Invoiced describe the
order stage, so include Shipment Status or Open Quantity for those rows,
or supply an explicit status mapping for the batch. Each file setting accepts
`sheet` for an exact worksheet name and `columns` for logical field overrides.
Columns and worksheets outside the mapping are called out in the report and
kept in the original. Set `fullShowroom` only when the exports cover the whole showroom.
For a new Barrow account, the optional `nativeAccounts` object is keyed by
the mapped Barrow account ID. Supply the same account fields used in Accounts,
including the exact Pier customer ID, a distinct email and the reviewed prices.
An existing account can be mapped with no creation proposal.

Apply retains order history with its source status, line prices and quantities.
It adds reviewed addresses and any approved new accounts or catalog metadata.
Existing catalog listings stay under native management. Importing history
does not initiate stock reservations, payments or buyer invitations.

Each table supports up to 500 rows. The original CSV is bounded to 256 KiB,
workbooks to 1 MiB each, and the combined request and journal to about 1.5 MB.
Use values-only workbooks. Split larger exports into independently reviewable
batches that each contain the customer IDs and SKUs needed by their orders.

The owner HTTP routes are `POST /api/barrow/imports/brandboom/preview`,
`POST /api/barrow/imports/brandboom/apply` and `GET /api/barrow/imports/brandboom`.
The request contains `tenant` for the showroom ID, `products`, `customers`
and `orders` as `{name,base64,sheet?,columns?}`, and the mappings above.
Apply includes the preview fingerprint and the owner's reason.

[Brandboom product export](https://support.brandboom.com/en/articles/14115937-export-product-information) ·
[Brandboom customer export](https://support.brandboom.com/en/articles/14121862-import-or-export-customers-in-bulk) ·
[Brandboom order export](https://support.brandboom.com/en/articles/14121367-export-orders-as-csv-excel-or-other-files) ·
[Brandboom order and shipment statuses](https://support.brandboom.com/en/articles/14120881-understand-order-shipment-payment-and-export-status-labels)

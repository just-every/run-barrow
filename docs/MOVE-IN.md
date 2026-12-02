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

`Archived` accepts NuORDER’s `Y` and `N` or the mapped `true` and `false`. Active products must map to existing
active Pier SKUs; source UPC must match Pier's barcode. Archived, disabled and cancelled variants stay unavailable for new orders.
Their order lines remain in history even if the SKU is absent from today's book.
The catalog retains the removed listing when Pier no longer has the variant. Pier remains the product and stock authority;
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

Order rows repeat their header and contain one mapped product each. Order and
ship dates accept ISO dates and the US month/day/year dates used in the export.
An offset-bearing ISO order timestamp preserves its offset. An optional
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
window. Its PDF retains that recipient snapshot. The optional **Presentation collections** field rebuilds editorial text and product collections on that same recipient share. Its hotspots link to eligible native products, its PDF embeds the approved primary JPEGs, and price, stock, current book and share-revocation checks remain active. This rebuild does not copy incumbent private layouts. CAT-004 still owns broader video, editorial-media composition and its complete lookbook capability.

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
Map a product custom link column to `externalLink` or an order attachment
column to `attachment` to get a per-record disposition under
`catalog.retainedLinks`. Barrow keeps the original link text in the private
export, reports the target file as uncarried, and does not fetch or publish it.
Repeated copies of an order-level link identify one file. Read the scoped
commercial summaries in **Orders → Imported NuORDER orders**. Buyers with
company-wide purchasing access see their own company's summaries. Buyers
restricted to ship-tos see historical rows only when the native order scope
can establish the ship-to. The owner can review the original notes and links
in the private source export.

NuORDER retailer-network orders stop arriving at cutover. Companies and buyers
remain MOVE-009's. Missing source exports and provider rights remain labeled boundaries; this adapter makes no provider-access, legal-adequacy or malware claim. Broader media delivery, catalog delegation, manifests, erasure and scanning remain with their named receiving clauses.


## Move NuORDER Brand Admin exports with an agent

In NuORDER, download the **Company data**, **Buyer data**, and vertical
**Product Data** files from Brand Admin → Data. Include archived rows where the
export offers that option. Export **Full order details** from Orders and record
the filters used. Each brand can configure its order headers. Keep the files
as downloaded. The import reads CSV, XLSX or values-only XLS.
[Company template](https://helpdesk.nuorder.com/hc/en-us/articles/205620639-Download-Company-data-template-for-brands) ·
[Buyer template](https://helpdesk.nuorder.com/hc/en-us/articles/205631239-Download-Buyer-data-template-for-brands) ·
[Product template](https://helpdesk.nuorder.com/hc/en-us/articles/206318055-Download-Product-data-template-for-brands) ·
[Order export settings](https://helpdesk.nuorder.com/hc/en-us/articles/4411056276763-Order-export-overview)

Use the owner’s signed-in HTTP session to run the script. Keep the session
in a private file outside the checkout. Store original exports and approvals
with the company's private records. The script reports counts and differences
without printing the file contents or session.

```sh
node scripts/move-nuorder.mjs --kind people --base "$BARROW_ORIGIN" --manifest people.json --session-file "$BARROW_SESSION_FILE"
node scripts/move-nuorder.mjs --kind people --base "$BARROW_ORIGIN" --manifest people.json --session-file "$BARROW_SESSION_FILE" --apply "$REVIEWED_FINGERPRINT" --reason "Reviewed company mapping, omitted records and buyer policies"
```

A people manifest references the untouched local files by path. Use
`"sheet":"Companies"` or `"sheet":"Buyers"` with workbooks.

```json
{
  "layout": "brand-admin",
  "tenant": "firth-and-flax",
  "effectiveOn": "2026-12-02",
  "companies": {"path": "companies.csv"},
  "buyers": {"path": "buyers.csv"},
  "accounts": {"00001": {"id": "firth-00001", "pierCustomerId": "pier-00001", "email": "buyer-01@example.com"}},
  "priceLists": {"01": "reviewed-usd-book"},
  "buyerAccess": {
    "buyer-01@example.com": {
      "state": "active",
      "policy": {"rights": ["purchaser"], "locations": "all", "perOrderLimitCents": 40000, "approvalLimitCents": 0}
    },
    "former-buyer@example.com": {"state": "inactive"}
  }
}
```

- The company code and exact buyer email are separate identities. Supply the
  native and Pier IDs and the account contact email explicitly. Both import doors check the company file’s reviewed account mapping. A repeated
  company row contributes its own addresses. A blank address type or `BOTH` contributes a bill-to and
  a ship-to. Billing and shipping defaults follow the source flags.
- A named price sheet must map to a reviewed native book in the source
  currency. The company-format export carries a price sheet reference. Prepare
  the price values separately from the source price sheet or your ERP. A blank
  reference preserves an existing book only in its original currency. Nonzero
  default discounts and surcharges block activation because the referenced book
  alone cannot establish the customer's effective prices. The receipt gives
  cent totals above JavaScript's safe integer range as exact decimal strings.
  Terms accept numeric Net days, including NuORDER's `NET30`. Other terms
  require separate review.
- The Buyer export has no access status or Barrow purchasing policy. Read
  current access independently in NuORDER, then specify each verified active
  buyer's exact permissions and spending limits. Unverified or inactive
  buyers stay in private source custody. An archived company becomes a closed
  Barrow account. The receipt accounts for repeated rows and addresses outside
  Barrow's US location model. The receipt counts each supplied buyer-level
  rep assignment as retained only. Barrow's native rep assignments use company
  scope. Marketing, credit and unsupported company fields stay in the original source.
- Review the preview, including exact buyer policies in Move in or the HTTP
  report, before applying. The owner explicitly approves active memberships
  with the fingerprint. Barrow enrolls these buyers and their mapped rights
  in the same transaction as the companies and locations. It creates no
  invitations, sign-in links or sessions. An inactive or unverified source buyer with current access to the same native account blocks the batch for owner review. Buyers use ordinary Barrow sign-in.
  An existing exact native identity keeps its sign-in. Bring a shared identity
  provider separately if the company needs single sign-on continuity.

Then use `--kind history` with paths for `products` and `orders` and the same
history manifest settings documented above. The product and order columns use
exact export headers. For example, when UPC is present on both files, map
products `id` and orders `productId` to `UPC`. Set `authority.products` to
the owner-reviewed mapping from those UPCs to Pier SKUs. The history preview
uses read-only Pier checks. Apply with that preview's own fingerprint and
reason. The script uses the same routes as Move in. The JSON API accepts
inline `{name,csv}` tables or workbook contents as `{name,base64,sheet}`.
See the committed synthetic fixture and its mappings for an example with
leading zeroes, same-style sizes, archived rows, duplicate records and links.

Preview both batches on a local copy for rehearsal. In an existing
installation, take a Barrow restore point before apply. Preserve each
approved fingerprint and the same files for retries. Resubmitting an applied
batch of local files returns its original receipt. History receipts created
before file fingerprints were stored require a fresh preview. The original
order prices and quantities stay attached to an archived source company without
reopening the account or adding a SKU to its current price book.

## NuORDER mapped company workbooks with invitations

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
| Companies | currency | Currency | Explicit USD, CAD, EUR or GBP; no inferred conversion |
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

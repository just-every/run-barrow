<p><img src="public/brand/mark.svg" alt="" width="56" height="56"></p>

# Barrow

A wholesale ordering portal for US brands and wholesalers, built as the free, open source alternative to NuORDER, Pepperi and Brandboom: each stockist gets its own prices and line sheets, orders come in online, from reps and at trade shows, and every order is followed to delivery and payment. [CONTRACT.md](CONTRACT.md) is the product being built and the live [contract page](https://run-barrow.com/contract) shows how far the code has come. Today trade customers see their own prices and minimums. Suppliers can enable self-service net-terms checkout for approved accounts. **Pier reserves the stock**, and Barrow exports an invoice CSV on the customer's terms. MIT licensed.

## Run locally

Run the one line from the [Run page](https://run-barrow.com/run):

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-barrow
```

Git is required; rer brings Node and pnpm. Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-barrow` does the same. The [getting-started guide](https://run-barrow.com/docs/getting-started) walks through the first launch.

Already cloned Barrow to work on a branch? From that checkout, run `rer dev --detach`. If `rer` is missing, install it first with `curl -fsSL https://runeditrun.com/install.sh | sh`, then add `$HOME/.local/bin` to `PATH`. This keeps your chosen branch and installs the locked dependencies, selects Node 22.20.0, applies D1 migrations and prepares a local owner. See [runtime download recovery](RUN-LOCALLY.md#recover-runtime-downloads) if the first start cannot fetch pnpm or Node.

Allow up to ten minutes on the first start. `RER_READY` is the installed app, and `RER_SITE` is the separate public run site. Open the private `RER_OPEN` link, complete first-run setup and open `/app`. Local development suppresses external email. Use `rer demo` for a fresh, populated workspace. Pier is optional for opening the app and configuring accounts and settings. Live inventory and reservation require a Pier connection. `rer dev --stop` stops this checkout's server.

For a real owner installation, run `npx -y @runeditrun/rer install just-every/run-barrow`, then `rer setup --owner-email you@example.com` and `rer dev` from the checkout. Local review uses the private automatic sign-in link.

An agent can also run `rer setup --answers FILE` with `OWNER_EMAIL` and the shared `company` object in a private JSON file. Use customer-facing text for `company.about` and an HTTPS wholesale website for `company.website`. After the owner claim, signed-out visitors land at `/apply` and can sign in or request a trade account when verification mail is configured. The supplier's Order pad shows the supplied `offers` names as staff notes. Staff review verified applications in Accounts. Supply commercial prices through approved accounts and inventory through Pier.

The first run records the welcome and offer notes once in the installation's database and records an installer event in Audit. The setup fields and first content are written into the checkout for the installed app, so keep private catalogue data, credentials and personal details out of the company object.

## Adapt Barrow for your business

Start with the [adaptation guide](docs/ADAPT-BARROW.md) for buyer-facing branding, account categories and order rules. The [Brightpath Physio example](examples/brightpath-physio/README.md) configures a supplies portal for four Leeds clinics using those settings.

## Public site and guides

The separate run site is built with `rer build --site` into `dist/site`. It introduces Barrow at `/`, provides the install-and-run instructions at `/run`, and renders the [owner guides](docs/README.md) from repository Markdown at `/docs`. An installed checkout keeps the Lobby at `/`. Site publishing is disabled until the run-site gate sets `RUN_SITE_DEPLOY=true`.

## Connect the stock desk

For live inventory and reservations, connect an existing [Pier](https://github.com/just-every/run-pier) installation with items, sellable stock in bins and a customer party. The [test fixture](tests/pier-source.mjs) declares the exact Pier revision used in verification.

1. In Pier, sign in as an owner or stock operator. Open `/api/pier/state` to find exact customer IDs and SKUs. Use Pier's normal purchase order / receipt workflow to receive stock.
2. Save that signed-in request's **Cookie header** from browser developer tools in a private file outside the checkout. It is an expiring credential; give it mode `0600` with `chmod 600 PATH`. Never commit it or paste it into a command argument.
3. Stop Barrow, then connect it:

```sh
rer dev --stop
node scripts/connect-pier.mjs --origin http://127.0.0.1:PIER_PORT --session-file /absolute/path/pier-session.txt
rer dev
```

Use Pier's actual origin and port. Hosted Pier requires HTTPS. The helper checks Pier's current role and stores the connection only in ignored `.dev.vars`. Keep that file private. If Pier expires or revokes the session, reconnect with a current session; Barrow reports the failure and retains approved requests for recovery. Pier does not yet offer a dedicated service credential. Customers never receive the Pier session or its full business state.

## Do the first jobs

- **Accounts:** add a name, lowercase customer email, exact Pier customer ID, terms, minimum order and SKU prices. The price book defaults to USD and also accepts CAD, EUR, GBP and NZD. Enter amounts in integer minor units for the selected currency. Use **Send invitation**. Local demo invitations complete without delivery. Hosted installations deliver invitations through the configured mail provider.
- **Trade shows:** In Order pad → Walk-up prospects, the owner or admin publishes a USD show assortment using active Pier SKUs. Reps open the form while online, then can capture company details, a resale certificate photo and a show basket offline. Keep the signed-in tab open until it syncs. The prospect verifies their email before staff review possible duplicates under Accounts → Trade applications. Approval creates the buyer’s draft. The buyer reviews and submits it in Orders. Supplier order approval requests stock from Pier.
- **Customer Catalog:** enter quantities and a PO reference, prepare a draft, then review and submit it in **Orders**. Other accounts and prices are inaccessible to the customer.
- **Seasonal assortments.** Open Move in → Bulk catalog maintenance and download the catalog workbook. Upload the complete assortment for one company, stage it with a UTC effective time, and preview it as an active named buyer using their standard price book. The listed SKUs go live at that time wherever the company’s approved price books include them. In Orders → Review seasonal retirements, review affected open orders and prebooks with their original product descriptions.
- **Net-terms checkout:** in Data → Credit settings, the supplier can enable self-service for a USD account with positive net days and a credit limit. Buyers select priced delivery, review the before-tax total and accept the terms in Orders. Eligible orders go directly to Pier. Credit holds offer a finance review request, and company approvals go through the company’s review before supplier review.
- **Supplier Orders:** review the fixed prices and terms, then approve orders that need supplier review. Pier makes the reservation. A fully reserved order offers an invoice CSV. A shortfall needs attention in Pier; reserve the remainder there, then **Refresh stock status** in Barrow. A lost response offers **Retry stock reservation**, using the same durable Pier command ID. Never create another order to recover the first one.
- **Move in:** upload [the documented-shape fixture](fixtures/trade-accounts.csv), run a dry run, review the plan, apply it and inspect its journal. Repeated requests resume the same job. Undo preserves native edits and refuses accounts used by orders. Replace the fixture's Pier IDs before placing orders. Details: [move-in format](docs/MOVE-IN.md).
- **Finance:** owners use Data → Credit settings; entitled finance staff use Reports → Credit settings. Set the account currency, net days and limit in integer minor units. Holds name a responsible person and expiry. After reviewing current exposure, release the account up to an explicit ceiling, or name one order for an exception. Any changed exposure source requires a fresh release. Buyers and reps can request an owned finance review from checkout. Invoice aging and finance includes current source-linked exposure and available credit in its page and CSV.
- **Overdue invoice reminders:** a company billing contact opts in under Orders → Invoice reminder emails. In Invoice aging (Data for owners, Reports for finance staff), open the overdue invoice and choose the billing contact and send date. Barrow assigns the follow-up to the staff member who schedules it and rechecks consent, promises and payment activity before sending. The follow-up stays open after the reminder and closes when verified allocations and applied credits cover the invoice. Local development records the reminder in the private outbox.
- **Company agents:** use [the shared MCP door](docs/AGENT-DOOR.md) for policy-governed native reads and validated drafts, with named sponsorship, Pause and audit at `/agents`. People still submit and approve.
- **Data:** issue a seven-day agent credential for [catalog and prepare-order commands](docs/AGENTS-API.md), revoke it, or review a verified account erasure request. Only the owner may erase personal data; submitted commercial evidence remains under its financial floor. Agents cannot submit, approve, import, erase or export invoices. Approval identities remain on orders and in the audit table.

No tax is computed or added. The CSV is a handoff to the existing accounting system, with SKU amounts, issue/due dates, stable invoice number and exact cents. Review its tax treatment there. CSV downloads do not collect money or mark an invoice paid. A backup restored for continued operation must reconnect to the same Pier origin; existing orders refuse a different one.

## Adapt Barrow

Use [account territories](docs/ACCOUNTS.md#agree-the-account-details) to group stockists by service area, and [recipient price books](docs/LINE-SHEETS.md) to share prices and packing rules. [Kettle & Crumb](examples/kettle-and-crumb/README.md) shows an Auckland bakery's buyer-facing storefront, delivery-run categories and whole-tray NZD ordering.

## Back up and restore

Use **Data → Download your commercial records** for scoped CSV or JSON reports. For a restorable installation backup, keep the `rer export` archive, the complete current independent erasure journal, and your adapted source revision. Follow [Back up, restore and upgrade Barrow](docs/BACKUP-RESTORE.md) for the owner setup and journal attachment sequence.

## Deploy to your Cloudflare account

Run `rer deploy --dry-run` to validate and build without provider calls, then `rer deploy` for the actual owner-account deployment. Tests are separate from build and deploy. [deploy.json](deploy.json) declares the Worker and D1 resources and the required environment inputs.

Configure `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `OWNER_EMAIL` for your account. The deploy kit generates the installation secrets, creates resources, applies migrations, sets the public origin and checks health.

To set up Barrow without outbound email, run `MAIL_PROVIDER=none rer deploy`. With the same Cloudflare credentials, run `rer signin` from the checkout, open the private link and confirm sign-in. For a named environment, pass the same `--environment` to both commands. Email links and invitations require a configured mail sender. To use a provider, set `MAIL_PROVIDER`, a verified `MAIL_FROM` and `MAIL_API_KEY` in private environment storage. For the Run Edit Run relay, also set `MAIL_RELAY_URL`. For Cloudflare Email Sending, also set `MAIL_ACCOUNT_ID`.

The Pier connection is optional at setup. Add it later with `rer deploy --set-secret PIER_ORIGIN,PIER_SESSION` using private environment values.

## Development

`rer check --profile first-party` checks the command contract. Before running Verify locally, install the pinned browser with `pnpm exec playwright install chromium` (Linux may also need `--with-deps`). `rer verify` builds, typechecks, then runs the push and nightly shards declared in [verification.json](verification.json) and checks hosted assets. Give the full suite a separate run from [short adaptation checks](RUN-LOCALLY.md#check-an-adaptation). Inventory tests use the pinned public Pier source under `.cache/pier-source`, or an unpacked source archive via `BARROW_PIER_SOURCE`. See [ACCEPTANCE.md](ACCEPTANCE.md), [source lineage](docs/SOURCES.md) and [command contract](SEED-COMMAND-CONTRACT.md).

## Release listing

| Field | Value |
|---|---|
| Listing id (`seed.json.id`) | `barrow` (from `seed.json`) |
| `runUrl` | https://run-barrow.com/run |
| `storesFiles` | `true`: purchase-order documents, quote attachments, trade-application attachments and product images are stored in D1; the independent erasure journal uses the `ERASURE_JOURNAL` R2 bucket. |

The release app capture at `.github/assets/release/barrow-app-1440.png` uses the seed's Juniper & Vale demo records in the real local application. Its SHA-256 is `861c27d2f0f092f5ca2b2f4b12d0e28489858df2abe1371b7d792117cc3c7dea` for the Site source gallery.

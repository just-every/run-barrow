# Juniper Legal

Juniper Legal is a fictional 25-lawyer employment firm in Toronto. This installation sells printed manager training kits to employer clients. Legal files, employee details, advice, and trust accounting belong in the firm's separate systems. Keep course materials and customer references free of case or employee details.

## Configure the example

Use an empty local checkout. The checked-in [setup answers](setup.answers.json) use a fictional owner and local mail. Install dependencies, then run the setup from the checkout root:

```sh
rer install
mkdir -p .rer/local
install -m 600 examples/juniper-legal/setup.answers.json .rer/local/juniper-answers.json
pnpm exec rer setup --answers .rer/local/juniper-answers.json --non-interactive
pnpm exec rer dev
```

See [the local launch guide](../../docs/GETTING-STARTED.md) for launch and sign-in. Finish owner setup if prompted. To exercise stock, connect an existing test Pier with the two employer customers below and receive at least 20 units of `ON-MGR-KIT`. Use the actual Pier customer IDs. Account, branding, report and export review can start before connecting Pier.

| Setting | Value |
| --- | --- |
| Installation name and primary colour, in setup | Juniper Legal, `#166534` |
| Settings → Storefront identity | Juniper Legal · Employer Training, Forest accent, White page |
| Storefront support link | `https://juniper-legal.example/training-support` for the example. Supply a real HTTPS support page before inviting customers. |
| Storefront navigation labels | Catalog → Training kits, Line sheets → Course lists, Orders → Kit orders |
| Line sheets → Order confirmation details | Juniper Legal LLP, 100 Example Avenue, Toronto, ON, Canada. This is a fictional seller address. |
| Account 1 (`lakeview`) | Lakeview Community Housing, `buyer@lakeview.example`, Sales channel `Direct employer` |
| Account 2 (`harbour`) | Harbour Workplace Network, `buyer@harbour.example`, Sales channel `Training partner` |
| Terms and price book for both | CAD, Net 15, minimum order `24000`, agreed price row `ON-MGR-KIT,8000,1` |

In **Storefront identity**, enter a reason, check the review confirmation and publish. The setup name and colour cover the installation shell. Signed-in navigation uses the published storefront values. The legal seller settings apply to newly recorded confirmations. Preview the buyer's signed-in page and a new confirmation separately. Storefront publishing leaves Barrow's logo selected unless you choose an accepted merchant image.

In **Accounts → Add trade account**, enter the account ID and **Sales channel**, then select CAD in **Price book currency**. Leave structured ship-to fields blank for this example. The firm provisions accounts directly, arranges local dispatch outside the portal, and handles tax in its accounting system. In the **Trade account directory**, search for `employer` in **Find trade accounts** and check the channel on the matching card and in the `channel` column of **Data → Accounts (CSV)**.

Use the CAD 240 order minimum to cover one employer delivery. With Pier connected, prepare two kits and expect a minimum-order refusal. Prepare three kits and expect CAD 240. Leave the standard supplier review and Pier reservation in place. Accept only a purchase reference such as `TRAINING-2026-001`.

## Review with a second team member

Use Maya Chen, training coordinator, as an **Analyst** with the **Sales** report on Lakeview only. Set empty warehouse scope and zero allowances. In local review, use the existing `member` persona and grant that exact local member the same policy. Follow the [staff review steps](../../docs/STAFF.md). Compare the Lakeview report and CSV, confirm Harbour and all-account reports are refused, and confirm the backup and Team controls are unavailable. A real staff member receives an invitation at their own mailbox.

## Retain the adaptation

Record the settings above and your exact staff policy in the firm's private operations records. Keep source customizations in the company's Git history and preserve the migration and deployment identities. Sales channel already exists in Barrow's account profile and export. This example uses a generic core change to show and search it in the directory. Published storefront settings, categories and the order minimum are installation data. Setup writes the installation shell branding to `src/branding.json` in the local checkout. Keep that source change in the company copy or reapply the setup answers during recovery. The sample leaves the seed’s tracked branding generic.

Rehearse [the upgrade](../../docs/UPGRADING.md) on a fresh worktree. Follow [the exit and restore checklist](../../docs/BACKUP-RESTORE.md) using a fresh installation, then compare both account IDs and categories, the CAD price and minimum, the storefront labels, and an order total or draft where present. Re-establish staff access only after reviewing the destination's accounts and entitlements.

## Rehearsal results

The v0.1.3 → v0.1.4 merge kept the example answers and shell branding, merged the source lock cleanly, and added only `0081_agent_door_authority.sql` to the migrations. Starting the same installation with the new pin kept both account IDs, storefront and seller settings, prices, and Maya's existing analyst grant. The upgraded account directory found Lakeview by its channel.

The v0.1.3 archive also imported directly into a fresh v0.1.4 checkout after attaching the current source journal. Both account records and their CAD minimums, the legal seller and the buyer's storefront labels and colour survived. The restored analyst started without access. A fresh scoped grant let the member download the Lakeview Sales report. Harbour, the all-account report, commercial export and Team remained unavailable to that member.

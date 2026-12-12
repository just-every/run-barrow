# Back up, restore and upgrade Barrow

## Choose the export you need

| Export | Use it for | Contents |
| --- | --- | --- |
| **Data → Download your commercial records** | Spreadsheet work, reporting, or a handoff to another system | Scoped JSON or separate CSVs for accounts, prices, orders and other commercial records. The price export includes minimum quantities, case packs and increments. These files are reports and cannot be passed to `rer import`. |
| `rer export` | Restore Barrow data into an empty installation | Commercial records and product settings, including the published storefront, account territories, price rules, import custody and erasure checkpoints. |
| Independent erasure journal | Restore safely even after a later erasure | The source's complete current journal from its separate R2 binding. Keep it separately from the archive. |

The archive excludes login identities, sessions, agent credentials, local email, private connection settings and deployment credentials. Some restored integrations and outbound workflows start inactive. Keep the adapted source revision and non-secret setup inputs, including any setup-generated branding in `src/branding.json`, with your recovery inventory. Keep connection credentials in your private configuration store. Treat every data download as private.

## Make a backup

1. Pause writes to the installation. While it is running, download its current journal as the owner using the [journal export command](RETENTION.md#restore-an-archive-or-d1-time-travel).
2. Stop this checkout with `rer dev --stop` or `rer preview --stop`, according to how you started it.
3. Run `rer export --output exports/barrow.rer`. Choose a new filename for each export. Keep this file, the independent journal and the source revision together in your recovery inventory. Refresh the independent journal if an erasure happens later.

## Restore into an empty destination

1. Use a fresh checkout of the same adapted revision first. Keep the Barrow project identity. Run `rer dev` and finish the initial owner setup in that empty installation.
2. As the destination owner, [attach the complete current source journal](RETENTION.md#restore-an-archive-or-d1-time-travel). Use the destination owner session for this step.
3. Stop the destination with `rer dev --stop` and run `rer import --input /absolute/path/barrow.rer --yes`. If you also have a newer Base archive checkpoint from the same source, add `--journal /absolute/path/newer.rer` so import refuses the entire pre-erasure archive.
4. Restart with `rer dev`. Check the published storefront, account categories, price rules and order totals. Compare a fresh commercial download with the source, allowing for known erasure and restored-workflow changes. Reinvite people and issue fresh agent credentials as needed.
5. Before resuming fulfillment, reconnect to the same Pier origin. Existing orders refuse a different source. Use **Data → Diagnostics** to check the connection and inspect any reservation or release awaiting acknowledgment. Use the existing order and its recorded command ID for any recovery.

Import validates the archive and restores into an empty destination. Preserve the source during rehearsal. For an erasure request or a paused restore fence, use [Retention, erasure and independent restore custody](RETENTION.md).

Archived self-service checkout approvals are retained for reference. Enable checkout again for each account in **Data → Credit settings**. Pending self-service orders restore with their checkout and command IDs. Check their original reservations in Pier using **Data → Diagnostics**. Conditional finance releases require a fresh decision after restore.

## Rehearse a seed upgrade

1. Keep your adaptation commits or example inputs in version control. Record the running Git revision, package lock and applied migration set. Back up the installation and verify that the archive and source journal restore at that revision.
2. In a separate checkout, integrate the chosen upstream revision with your adaptation. Keep the existing project, Worker and D1 identities. Preserve the names and bytes of applied migrations. If the adaptation needs a schema change, add a new forward migration after the upstream migrations.
3. In the restored rehearsal installation, stop the app, switch to the integrated revision, run `rer install` and start `rer dev`. Keep the same local state and journal for this upgrade. Re-check the storefront, a representative account and its price rules, export and one buyer order. Run the touched tests and the [seed checks](../README.md#development) with the app stopped.
4. Apply the tested upgrade to the live installation only after taking a current backup. Recovery from a failed schema upgrade uses the previous adapted revision and a verified pre-upgrade archive with the complete current source journal. Keep the failed store available for diagnosis.

## Agent access after recovery

Backups exclude installer grants and local mailbox proof. If a backup predates a token revocation, keep agent access closed until later denials are restored or the affected tokens expire.

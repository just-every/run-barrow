# Export and restore a Barrow installation

## Choose what to take

| Download | Where | What it contains |
| --- | --- | --- |
| Commercial records | **Data → Download your commercial records**, or owner `GET /api/barrow/export.json` and `/api/barrow/export/KIND.csv` | Open records for analysis or transfer, including a JSON manifest with counts and totals. Attachment rows link to the original signed-in download. Fetch those files while source access is available if you're leaving Barrow. These files are not inputs for Move in or `rer import`. |
| Resumable Barrow archive | `rer export --output /private/barrow.rer` | Supported native records, settings, order history, retained documents and import custody. Restore-only. |
| Independent erasure journal | Owner journal export, below | The latest R2 custody record that must accompany a restore. |

Invoice and report CSVs are also available in their own views. Each download inherits the signed-in person's authority. Use the owner for installation-wide commercial export. Pier inventory and provider data have their own custody and export procedures.

Before moving, privately retain the exact code revision, private installation configuration, an access recovery plan, and the latest independent journal. The archive excludes sign-in identities and sessions, agent credentials, private connector settings and local mail. Restored staff grants and selected jobs or integrations are inactive. Re-establish those deliberately. Keep live credentials in their original private storage.

## Make a local backup

1. Stop commercial writes. With Barrow still running, export the source's current independent journal using an [owner session file](RETENTION.md). From the source checkout:

   ```sh
   node scripts/erasure-journal.mjs export --origin http://127.0.0.1:SOURCE_PORT \
     --session-file /private/source-session --file /private/current-journal.json
   ```

   Use the running app's exact origin and a session signed in as its owner.

2. Stop the source server and export to a new path outside the served checkout:

   ```sh
   rer dev --stop
   rer export --output /private/barrow.rer
   ```

   If you started preview, stop it with `rer preview --stop`. Keep the archive, journal, and commercial downloads in private storage. Pause writes through final handoff, or take new exports before cutover.

## Restore into a fresh local installation

1. Open an empty checkout with the same project identity. Start it with `rer dev`, sign in as the destination owner and finish setup if prompted. Keep its own local port. For an upgrade rehearsal, start at the source revision if the target will not import the source archive.
2. Attach the complete current source journal to the running destination:

   ```sh
   node scripts/erasure-journal.mjs attach --origin http://127.0.0.1:DESTINATION_PORT \
     --session-file /private/destination-session --file /private/current-journal.json \
     --confirm JOURNAL --reason 'Owner verified the current source journal'
   ```

3. Stop the destination, import and restart. Keep the destination's D1 and journal binding together.

   ```sh
   rer dev --stop
   rer import --input /private/barrow.rer --yes
   rer dev
   ```

4. Compare the source and destination's account IDs, categories, currency and prices, order IDs and totals, storefront settings, and a representative attachment if used. Download commercial records again and compare business fields. Keep the same Pier origin for existing orders. Use **Data → Diagnostics** to inspect and resume any pending stock commands with their original IDs. [Review and restore staff access](STAFF.md), re-invite buyers and issue fresh agent credentials as needed.

The importer checks integrity and requires an empty business store. Use a separate checkout for routine restore work. [Retention procedures](RETENTION.md) cover erasure and recovery while the serve fence is closed. If you supply a newer archive as `--journal /private/newer.rer`, its Base checkpoint can refuse an older pre-erasure archive in full. Always attach the independent source journal as well.

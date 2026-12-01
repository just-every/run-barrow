# Upgrade an adapted installation

Identify the seed revision at the base of the adaptation and choose a reviewed target release tag. Read its changelog, compare runtime pins, and inspect changes to migrations, authentication, restore policy, and configuration. Use [the backup checklist](BACKUP-RESTORE.md) to capture a current archive and independent journal before changing the installation. Record the source commit, staff access plan, and private configuration. Keep the original checkout and data available until the rehearsal passes.

## Rehearse the merge in a fresh worktree

These commands use the Barrow GitHub URL as the upstream and an example target. Substitute the tag you reviewed. Keep the merge branch local during rehearsal.

```sh
git fetch https://github.com/just-every/run-barrow.git tag v0.1.4
git worktree add -b review/barrow-v0.1.4 ../barrow-upgrade HEAD
cd ../barrow-upgrade
git merge --no-edit v0.1.4
git diff --name-only --diff-filter=U
```

Keep adaptation files in their own directory and customer settings in the installation. A merge usually leaves these untouched. Setup writes the shell branding to `src/branding.json`. Track that file in your company copy if you use setup branding, and review its diff during the merge. If both sides edited a shared app or configuration file, resolve it against the target's current behavior and reapply the smallest adaptation. Resolve generated files from their inputs. If the source lock conflicts, resolve its inputs, stage the intended tree, run `node scripts/edition-authoring/cli.mjs lock` and then `node scripts/edition-authoring/cli.mjs check`. Follow AGENTS.md if CONTRACT.md changed. Use the target's dependency lock and tool pins, or regenerate the package lock with that pinned tool if you intentionally changed package inputs. Inspect the staged diff before finishing the merge.

Keep the project's existing installation, Worker, D1, and journal binding identities. Preserve the names and bytes of all previously applied migrations. If the target appears to change an applied migration, stop and resolve the discrepancy before applying anything. Give any added company migration a distinct filename that sorts after the migrations it depends on.

## Rehearse with data

A Git worktree starts without the original checkout's ignored state. Restore into it using [the fresh-restore sequence](BACKUP-RESTORE.md). Verify the archive first restores under its original version if the target refuses it. In that case restore into a new checkout at the source revision, stop it, update that same rehearsal checkout to the reviewed merge, and let the new runtime apply migrations to its retained local state. Keep R2 and D1 together through this in-place migration. Leave the source installation running at its old version until the cutover window.

Check representative account IDs and category searches, price and order totals in their original currency, published settings, attachments where present, and current erasure journal custody. For a fresh restore, re-invite the scoped teammate and repeat the allowed and denied report checks. An in-place upgrade keeps existing identities and sessions. Check the original teammate's access there as well. Run the touched tests and quick checks from the README.

At cutover, pause writes and take a fresh archive and journal. Use the reviewed merge and repeat the rehearsal checks before reopening access. If migration has already started, recover using the old source revision and its private recovery material in a separate installation. Switching Git revisions alone does not rewind storage.

# Get started

Run Barrow on your computer, connect your existing Pier stock desk, then invite one stockist.

## Open Barrow

Open a terminal and run the line from the [Run page](https://run-barrow.com/run). It installs `rer`, the Run Edit Run command, for you alone, with its own Node if you have no Node 22 or later, then gets Barrow into `run-barrow`, installs everything and starts it:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-barrow
```

Git is required; rer brings Node and pnpm. Already have Node 22 or later? This line does the same:

```sh
npx -y @runeditrun/rer dev just-every/run-barrow
```

If the installer prints a line that puts `rer` on your PATH, run that line too. To start it again later, run the same line from the same folder, or `cd run-barrow && rer dev`. Allow several minutes for the first start. The command installs the locked dependencies, selects Node 22.20.0, applies the local database migrations and prepares a local owner. Open the private `RER_OPEN` link it prints, confirm the first-run owner and open `/app` in that installation.

Keep `RER_OPEN`, `RER_OWNER_OPEN` and sign-in links private. Local development suppresses external email. Stop this checkout's server with `rer dev --stop`.

If setup says the owner was claimed and then reports `Your application is running locally failed`, check whether the container's PID 1 reaps orphaned processes. An exited Workerd process can remain as a zombie and RER's cleanup will time out. Use a container with an init process, or on Linux run the checkout-pinned command under a user-level subreaper:

```sh
tini -s -- pnpm exec rer dev --foreground
```

If you need to rerun explicit setup first, use the same `tini -s --` prefix for `pnpm exec rer setup`. Keep the claimed owner and database. Use `rer describe --json` to check `local.prepared` and `local.ownerSaved`. If using `--answers`, put the mode-0600 file in an ignored checkout path such as `.rer/local/owner-answers.json` and pass that relative path. Treat readiness output containing sign-in URLs as private.

For an installation with your real owner identity, run `npx -y @runeditrun/rer install just-every/run-barrow`, then from the checkout:

```sh
rer setup --owner-email you@example.com
rer dev
```

The installed root is the Lobby. Its action opens sign-in, or first-run setup until the owner is confirmed. These public guides and the Run page belong to the separate run site.

## Connect Pier

Pier needs items, sellable stock in bins and a customer party for the stockist. Receive stock through Pier's purchase order and receipt workflow. Barrow does not maintain another stock ledger.

1. Sign in to Pier as an owner or stock operator. Inspect `/api/pier/state` in that installation for the exact customer IDs and SKUs.
2. In browser developer tools, save that signed-in request's Cookie header to a private file outside the checkout. Restrict it to your user with `chmod 600 /absolute/path/pier-session.txt`. It is an expiring credential: do not commit it or paste it into a command argument.
3. Stop Barrow and run the connection helper, replacing the origin and file path with your own:

```sh
rer dev --stop
node scripts/connect-pier.mjs --origin http://127.0.0.1:PIER_PORT \
  --session-file /absolute/path/pier-session.txt
rer dev
```

Use Pier's actual port. Hosted Pier requires HTTPS. The helper checks the Pier role and saves the connection in ignored `.dev.vars`; keep that file private. Pier currently uses an operator session rather than a dedicated service credential. If it expires or is revoked, reconnect with a current session. Approved requests remain available for recovery.

## Invite a stockist

In Accounts, choose **Add trade account**. Use the exact Pier customer ID, agreed SKU prices, minimums and terms. Then choose **Send invitation**. Follow the [accounts guide](ACCOUNTS.md), then [take the first order](ORDERS.md).

For local buyer review, send the account invitation, then run `rer dev --as buyer@example.test` with that account's exact email. Open the private sign-in link in a separate browser profile. To review a narrower staff role, follow the [staff guide](STAFF.md). Hosted invitations use the configured mail provider.

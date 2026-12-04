# Barrow: agent instructions

Barrow is a Run Edit Run seed at just-every/run-barrow with the run site run-barrow.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Work on Barrow

- Use the company answers in `rer-setup.json` and the first-content takes in
  `src/first-run.json`. Keep answers private. The trade welcome is public;
  supplier offer notes are for staff. Use `MAIL_PROVIDER=development` locally.
- Preserve the project, package, edition, Worker and D1 IDs in
  `rer-project.json`, `package.json`, `edition.json`, `deploy.json` and
  `wrangler.jsonc`. Keep Base copies exact at their recorded revisions.
- Pier owns sellable stock and reservations. Barrow owns customer prices,
  terms and orders. Authorize every private read and write by the current
  actor. Changing an account email must never reassign the buyer identity.
- Agents work within current scoped grants and policy at `/mcp`. People
  submit and approve orders, release credit and authorize erasure. Review
  [agent grants and custody](docs/AGENT-DOOR.md) before changing this boundary.
- Keep the independent erasure journal outside D1. Attach it before restoring
  an archive. See [retention and erasure](docs/RETENTION.md).
- Read `ACCEPTANCE.md` for the product journeys and
  `SEED-COMMAND-CONTRACT.md` for local and deployment effects. Keep the
  200-test cap. Run heavy commands one at a time with nice 15 when the
  one-minute load is at most 36.
- Run [the publication scan](RUN-LOCALLY.md#scan-a-publication-candidate) on
  the exact tree before a public push. Keep screenshots and secrets outside
  the repository. Never read a home environment file or dump the environment.

Lander-Regenerate: node scripts/contract-docs.mjs write

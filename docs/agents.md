# Barrow agent tools

<!-- Generated from agent-surface.json by node scripts/agent-docs.mjs write. -->

Use the installation’s `/mcp` as a wholesale account operator with a current scoped grant.
Read an authorized account and its catalogue, validate a cart, then prepare a draft for a person to submit and approve.
See the [agent door guide](AGENT-DOOR.md) for authentication, consent, policy and audit.

| Tool | Scope | Effect | Policy classes |
| --- | --- | --- | --- |
| `barrow.workspace.read` | `accounts:read` | Read | standard |
| `barrow.accounts.list` | `accounts:read` | Read | standard |
| `barrow.accounts.read` | `accounts:read` | Read | standard |
| `barrow.catalog.read` | `catalog:read` | Read | standard |
| `barrow.orders.read` | `orders:read` | Read | standard |
| `barrow.lists.read` | `lists:read` | Read | standard |
| `barrow.lists.list` | `lists:read` | Read | standard |
| `barrow.cart.preview` | `catalog:read` | Read | standard |
| `barrow.cart.form` | `catalog:read` | Read | standard |
| `barrow.orders.prepare` | `orders:prepare` | Prepare | standard |
| `barrow.proposals.grants` | `proposals:submit` | Read | standard |
| `barrow.proposals.submit` | `proposals:submit` | Prepare | standard |
| `barrow.proposals.read` | `proposals:submit` | Read | standard |
| `barrow.credit.review` | `proposals:submit` | Prepare | standard |

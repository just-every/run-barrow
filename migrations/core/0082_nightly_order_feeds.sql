CREATE TABLE bw_nightly_feeds (
 account_id TEXT PRIMARY KEY REFERENCES bw_accounts(id) ON DELETE CASCADE,
 id TEXT NOT NULL UNIQUE,
 revision TEXT NOT NULL,
 owner_id TEXT NOT NULL,
 owner_version INTEGER NOT NULL,
 config_json TEXT NOT NULL CHECK(json_valid(config_json)),
 starts_at TEXT NOT NULL,
 hour INTEGER NOT NULL CHECK(hour BETWEEN 0 AND 23),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 next_at TEXT NOT NULL,
 cycle_at TEXT,
 last_at TEXT,
 last_error TEXT,
 lease_token TEXT,
 lease_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX bw_nightly_feeds_due ON bw_nightly_feeds(enabled,next_at);
CREATE TABLE bw_nightly_deliveries (
 account_id TEXT NOT NULL REFERENCES bw_nightly_feeds(account_id) ON DELETE CASCADE,
 order_id TEXT NOT NULL REFERENCES bw_orders(id),
 identity TEXT NOT NULL UNIQUE,
 value_json TEXT NOT NULL CHECK(json_valid(value_json)),
 state TEXT NOT NULL CHECK(state IN ('pending','sent','processed')),
 checked_at TEXT NOT NULL DEFAULT '',
 PRIMARY KEY(account_id,order_id)
);
CREATE INDEX bw_nightly_deliveries_poll ON bw_nightly_deliveries(account_id,state,checked_at,order_id);

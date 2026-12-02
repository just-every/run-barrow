CREATE TABLE bw_resale_certificates (
 id TEXT PRIMARY KEY,
 account_id TEXT NOT NULL,
 reference TEXT NOT NULL,
 state TEXT NOT NULL,
 effective_on TEXT NOT NULL,
 expires_on TEXT NOT NULL CHECK(expires_on >= effective_on),
 ship_to_ids TEXT NOT NULL CHECK(json_valid(ship_to_ids)),
 registered_by TEXT NOT NULL,
 registered_at TEXT NOT NULL,
 revision TEXT NOT NULL,
 review_status TEXT NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending','approved','declined')),
 reviewed_by TEXT,
 reviewed_at TEXT,
 review_reason TEXT
);
CREATE INDEX bw_resale_certificates_account ON bw_resale_certificates(account_id, state);

CREATE TABLE bw_invoice_reminder_consent (
 account_id TEXT NOT NULL REFERENCES bw_accounts(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL,
 operator_version INTEGER NOT NULL,
 member_revision TEXT NOT NULL,
 revision TEXT NOT NULL,
 PRIMARY KEY (account_id,user_id)
);

CREATE TABLE bw_invoice_reminders (
 order_id TEXT PRIMARY KEY REFERENCES bw_orders(id),
 account_id TEXT NOT NULL REFERENCES bw_accounts(id),
 contact_id TEXT,
 consent_revision TEXT NOT NULL,
 source_revision TEXT NOT NULL,
 invoice_number TEXT NOT NULL,
 currency TEXT NOT NULL,
 outstanding_cents INTEGER NOT NULL CHECK(outstanding_cents>0),
 paid_cents INTEGER NOT NULL,
 credit_cents INTEGER NOT NULL,
 captures INTEGER NOT NULL,
 send_on TEXT NOT NULL,
 time_zone TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('scheduled','uncertain','accepted','local','stopped','failed','restored')),
 reason TEXT NOT NULL,
 revision TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX bw_invoice_reminders_due ON bw_invoice_reminders(status,send_on,order_id);
CREATE INDEX bw_invoice_reminders_account ON bw_invoice_reminders(account_id);

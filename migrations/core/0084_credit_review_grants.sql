ALTER TABLE bw_agent_proposal_grants ADD COLUMN credit_review INTEGER NOT NULL DEFAULT 0 CHECK (credit_review IN (0,1));

-- A draft is its own receipt. The unique key and the order/audit batch commit together.
CREATE UNIQUE INDEX bw_orders_offline_draft_key
ON bw_orders(account_id, json_extract(value_json,'$.offlineDraft.key'))
WHERE json_extract(value_json,'$.offlineDraft.key') IS NOT NULL;

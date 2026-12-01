-- Every release position has at most one current order, including after a draft is replaced.
CREATE UNIQUE INDEX IF NOT EXISTS bw_orders_release_position
ON bw_orders(json_extract(value_json,'$.releaseGroup.id'), json_extract(value_json,'$.releaseGroup.position'))
WHERE json_extract(value_json,'$.releaseGroup.id') IS NOT NULL
  AND json_extract(value_json,'$.status') <> 'superseded';

/** Review and fence local custody without copying CSV bytes into the erasure plan. */
export const nightlyCustodyQuery = `SELECT COALESCE((SELECT json_object(
 'id',f.id,'revision',f.revision,
 'deliveries',(SELECT json_group_array(json_array(identity,state,checked_at,json_extract(value_json,'$.sha256')))
 FROM (SELECT identity,state,checked_at,value_json FROM bw_nightly_deliveries WHERE account_id=f.account_id ORDER BY order_id)))
 FROM bw_nightly_feeds f WHERE f.account_id=?),'null') AS value`

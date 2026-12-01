/** The retained CSV can contain personal data. Cascading the feed also retires those exact bytes. */
export function nightlyErasure(accountId:string) {
 return [
  {sql:'INSERT INTO bw_guard(value) SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM bw_nightly_feeds WHERE account_id=? AND lease_until>?) THEN 1 ELSE 0 END',params:[accountId,Date.now()]},
  {sql:'DELETE FROM bw_nightly_feeds WHERE account_id=?',params:[accountId]},
 ]
}

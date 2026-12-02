export const portabilityPolicy = {
 product: 'wholesale/barrow',
 // Restored history must never initiate outreach. Native notice creation opts in explicitly.
 exportRow(table,row) {
  if(table==='bw_qbo_runs'||table==='bw_xero_runs')return {...row,state:'restored',error:'Restored history is inactive; reconnect and start a fresh owner-reviewed read.'};
  if(table==='bw_order_notice_accounts')return {...row,active:0};
  if(table==='bw_order_notices')return {...row,restored:1};
  if(table==='bw_prebook_seasons')return {...row,value_json:JSON.stringify({...JSON.parse(row.value_json),restored:true})};
  if(table==='bw_settings'&&row.key.startsWith('credit-policy:')){
   const policy=JSON.parse(row.value_json);
   return {...row,value_json:JSON.stringify({...policy,...(policy.selfService===true?{selfServiceRestored:true}:{}),releases:[],accountRelease:undefined})};
  }
  if(table==='bw_orders'){const value=JSON.parse(row.value_json);if(value.prebookRelease)return {...row,value_json:JSON.stringify({...value,prebookRelease:{...value.prebookRelease,restored:true}})};if(value.prebook)return {...row,value_json:JSON.stringify({...value,prebook:{...value.prebook,restored:true}})};if(value.checkout&&value.status==='reserving')return {...row,value_json:JSON.stringify({...value,checkout:{...value.checkout,restored:true}})}}
  if(table==='bw_settings'&&row.key==='prebook-seasons')return {...row,value_json:JSON.stringify(JSON.parse(row.value_json).map(value=>({...value,state:'closed'})))}
  if(table==='bw_faire_sync')return {...row,enabled:0,cursor:null,complete:0};
  if(table==='bw_stock_sync')return {...row,restored:1,enabled:0,checkpoint:null,pending:null,completed_at:null,lease_until:0,next_at:0,rate_until:0,has_more:1};
  if(table==='bw_stock_watches')return {...row,active:0};
  if(table==='bw_payment_promises')return {...row,value_json:JSON.stringify({...JSON.parse(row.value_json),restored:true})};
  if(table==='bw_invoice_reminders')return {...row,contact_id:null,...(['scheduled','uncertain'].includes(row.status)?{status:'restored',reason:'Restored history is inactive.'}:{})};
  if(table==='bw_return_claims')return {...row,value_json:JSON.stringify({...JSON.parse(row.value_json),restored:true})};
  if(table==='bw_credit_refunds')return {...row,value_json:JSON.stringify({...JSON.parse(row.value_json),restored:true})};
  if(table==='bw_tracking_packages')return {...row,value_json:JSON.stringify({...JSON.parse(row.value_json),restored:true})};
  if(table==='bw_card_payments')return {...row,value_json:JSON.stringify({...JSON.parse(row.value_json),restored:true,paymentMethodId:undefined,providerCustomerId:undefined,setupSessionId:undefined,checkoutUrl:undefined,actionUrl:undefined})};
  if(table==='bw_delta_cutovers')return {...row,...(['rehearsal','signedoff'].includes(row.state)?{state:'inactive'}:{}),io_token:null,io_until:0};
  if(table==='bw_cutover_imports'&&row.state==='active')return {...row,state:'undone'}; // Restored cutover evidence is retained history, never an activation.
  if(table==='bw_agent_proposals'){const value=JSON.parse(row.value_json);return {...row,state:'superseded',value_json:JSON.stringify({...value,state:'superseded'})}};
  if(table==='bw_webhook_deliveries')return {...row,lease_until:0,...(['queued','retrying','sending'].includes(row.state)?{state:'dead-letter',last_result:'Restored history is inactive; external acceptance not acknowledged'}:{})};
  if(table==='bw_campaigns')return {...row,restored:1,state:'inactive',due_at:null};
  if(table==='bw_campaign_deliveries'&&['queued','not configured','uncertain'].includes(row.status))return {...row,status:'withdrawn',reason:'Restored campaigns cannot initiate outreach'};
  if(table==='bw_line_sheets')return {...row,value_json:JSON.stringify({...JSON.parse(row.value_json),state:'revoked'})};
  if(table==='bw_staff_members')return {...row,state:'revoked'};
  if(table==='bw_rep_assignments'||table==='bw_company_delegations')return {...row,state:'ended'};
  if(table==='bw_profile_approvals')return {...row,restored:1};
  if(table==='bw_company_members')return {...row,state:'removed'};
  if(table==='bw_followups') {const value=JSON.parse(row.value_json);if(value.plan)return {...row,value_json:JSON.stringify({...value,plan:{...value.plan,restored:true}})}}
  if(table==='bw_report_schedules')return {...row,restored:1};
  if(table==='bw_report_deliveries' && ['queued','not configured','uncertain'].includes(row.status))return {...row,status:'cancelled',reason:'Restored history cannot initiate outreach'};
  if(table==='bw_quote_notices')return {...row,mail_eligible:0};
  if(table==='bw_quote_mail')return {...row,status:['queued','sending','rate_limited','uncertain'].includes(row.status)?'uncertain':row.status,restored:1,lease_until:0};
  return row;
 },
 // Catalog search rows are rebuildable observations, never the catalog or stock authority.
 // Policy, bindings and executable approvals are installation authority, never restored.
 // Retained audit/events and the native custody fence remain portable history.
 // The first-run receipt tracks this database's worker initialization.
 excludeTables: ['rer_first_run','bw_invoice_reminder_consent','bw_xero_connection','bw_xero_oauth','bw_xero_maps','bw_xero_refs','bw_qbo_connection','bw_qbo_oauth','bw_qbo_maps','bw_qbo_refs','bw_prebook_frontier','bw_return_claim_epoch','bs_%','agent_door_replay_aliases','agent_door_state','agent_door_agents','agent_door_calls','agent_door_approvals','agent_door_reviews','bw_tracking_epoch','bw_integration_grants','bw_card_customers','bw_saved_cards','bw_card_connection','bw_import_invitations','bw_catalog_search','bw_catalog_indexes','bw_agent_proposal_grants','bw_webhook_subscriptions','bw_connector_config','bw_request_rates','bw_rep_epoch','bw_agent_tokens','bw_guard','bw_quote_mail_config','bw_company_invites','bw_application_intake','bw_application_codes','bw_application_sessions','bw_application_rates'],
 requiredConfiguration: ['OWNER_EMAIL','SESSION_SECRET','SETUP_TOKEN','AUTH_ORIGIN','MAIL_PROVIDER','MAIL_FROM'],
};

export default portabilityPolicy;

// A reviewed company file binds the source customer to one native account in both import doors.
type CompanyIdentity = {code:string; accountId:string; archived?:boolean; tenant:string}

export function nuorderIdentities(imports: Array<{system:string;tenant:string;source_json:string}>) {
 const byAccount = new Map<string,CompanyIdentity>()
 const byCustomer = new Map<string,CompanyIdentity>()
 for (const row of imports) {
  if (row.system !== 'nuorder-companies') continue
  for (const company of JSON.parse(row.source_json).companies ?? []) {
   const identity = {...company,tenant:row.tenant}
   byAccount.set(company.accountId,identity)
   byCustomer.set(JSON.stringify([row.tenant,company.code]),identity)
  }
 }
 return {
  byAccount,
  conflicts(tenant:string, code:string, accountId:string) {
   const account = byAccount.get(accountId), customer = byCustomer.get(JSON.stringify([tenant,code]))
   return Boolean(account && (account.tenant !== tenant || account.code !== code) || customer && customer.accountId !== accountId)
  },
 }
}

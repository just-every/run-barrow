// DATA-001: the commercial records this person may see, as open JSON or one CSV per kind.
export function ExportLinks({ supplier, resaleCertificates = supplier }: { supplier: boolean; resaleCertificates?: boolean }) {
  const kinds = ['applications','applicationdocuments','accounts', 'prices', 'orders', 'orderreleases', 'lines', 'invoices', 'documents', 'quotes', 'quotelines', 'quotemessages', 'locations', ...(supplier ? ['audit','reptargets'] : [])]
  return <div className="br-card br-stack"><h2>Download your commercial records</h2>
    <p>{supplier ? 'Every trade account, price, order, line, invoice and PO document reference, with audit references.' : 'Your trade account, prices, orders, lines, invoices and PO document references.'} IDs, currency and revisions are kept so the records can be reconciled anywhere.</p>
    <div className="br-actions"><a className="br-secondary" href="/api/barrow/export.json" download>All records (JSON)</a>{kinds.map(kind => <a key={kind} className="br-secondary" href={`/api/barrow/export/${kind}.csv`} download>{kind === 'orderreleases' ? 'Order releases' : kind[0].toUpperCase() + kind.slice(1)} (CSV)</a>)}{resaleCertificates && <a className="br-secondary" href="/api/barrow/export/resalecertificates.csv" download>Resale certificates (CSV)</a>}</div>
  </div>
}

import { useState } from 'react'
import type { styleImpact } from '../style-impact'
import { errorMessage, request } from './api'
import { day, money } from './types'

type Preview = Awaited<ReturnType<typeof styleImpact>>
const quantities = (rows: Preview['accounts'][number]['quantities']) => rows.map(row => `${row.quantity} ${row.unit}`).join(', ')
const labels = { order: 'Order', prebook: 'Prebook', 'prebook-release': 'Prebook release' }

export function StyleImpact() {
 const [result, setResult] = useState<Preview | null>(null)
 const [loading, setLoading] = useState(false)
 const [error, setError] = useState('')
 async function preview(form: HTMLFormElement) {
  const params = new URLSearchParams()
  new FormData(form).forEach((value, name) => params.set(name, String(value)))
  setLoading(true)
  setResult(null)
  setError('')
  try { setResult(await request<Preview>(`/api/barrow/orders/style-impact?${params}`)) }
  catch (cause) { setError(errorMessage(cause)) }
  finally { setLoading(false) }
 }
 return <section className="br-card br-stack" aria-label="Canceled style impact">
  <details className="br-details">
   <summary>Preview canceled style impact</summary>
   <form className="br-stack" onChange={() => { setResult(null); setError('') }} onSubmit={event => {
    event.preventDefault()
    if (!loading) void preview(event.currentTarget)
   }}>
    <p className="br-quiet-text">Enter an exact style or SKU. The preview uses recorded ship dates and the latest seasonal estimates. Both dates are inclusive. Leave color and size blank to include all variants.</p>
    <fieldset className="br-form-grid" disabled={loading} aria-label="Style and ship dates">
     <label>Match by<select name="match"><option value="style">Style</option><option value="sku">SKU</option></select></label>
     <label>Style or SKU<input name="product" maxLength={100} required /></label>
     <label>Color<input name="color" maxLength={60} /></label>
     <label>Size<input name="size" maxLength={30} /></label>
     <label>First ship date<input type="date" name="from" required /></label>
     <label>Last ship date<input type="date" name="to" required /></label>
    </fieldset>
    <div className="br-actions"><button type="submit" disabled={loading}>Preview impact</button></div>
   </form>
   {loading && <p role="status">Checking open orders and prebooks…</p>}
   {error && <p role="alert">{error}</p>}
   {result && <div className="br-stack">
    <p role="status">{result.orders.length ? `${result.orders.length} affected orders and prebooks with confirmed quantities.` : 'No affected quantities confirmed for these filters.'}</p>
    {result.issues.length > 0 && <div className="br-stack" role="status">
    <h4>Matches to review</h4>
    <p>Totals cover confirmed quantities within the selected dates.</p>
    <ul>{result.issues.map(issue => <li key={JSON.stringify([issue.id, issue.sku, issue.reason])}>{issue.account} · {issue.id} · {issue.sku}. {issue.reason}</li>)}</ul>
    </div>}
    {result.orders.length > 0 && <>
     <h4>Total impact by currency</h4>
     <ul>{result.currencies.map(row => <li key={row.currency}>{row.currency} · {quantities(row.quantities)} · {money(row.wholesaleCents, row.currency)}</li>)}</ul>
     <h4>Impact by account</h4>
     <ul>{result.accounts.map(row => <li key={JSON.stringify([row.accountId, row.currency])}>{row.account} · {row.currency} · {quantities(row.quantities)} · {money(row.wholesaleCents, row.currency)}</li>)}</ul>
     <h4>Affected orders and prebooks</h4>
     {result.orders.map(order => <article className="br-card br-stack" key={order.id}>
      <h5>{labels[order.kind]} {order.id}{order.reference && ` · ${order.reference}`}</h5>
      <p>{order.account} · {order.currency} · {quantities(order.quantities)} · {money(order.wholesaleCents, order.currency)}{order.prebookId && ` · From prebook ${order.prebookId}`}</p>
      <ul>{order.lines.map((line, index) => <li key={index}>{line.sku} · {day(line.shipDate)} · {line.quantity} {line.unit} · {money(line.wholesaleCents, order.currency)}</li>)}</ul>
     </article>)}
    </>}
   </div>}
  </details>
 </section>
}

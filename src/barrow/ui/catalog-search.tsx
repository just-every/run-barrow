import { useEffect, useState } from 'react'
import type { CatalogSearchPage } from '../catalog-search'
import type { PriceDisplay } from '../price-display'
import { request, errorMessage } from './api'
import { Notice } from './primitives'
import { StorefrontPrice } from './storefront-price'
import { when } from './types'

const emptyFilters = { q: '', size: '', color: '', availability: 'all' }
type SearchRequest = { filters: typeof emptyFilters; page: number }
type SearchOutcome = { request: SearchRequest; result?: CatalogSearchPage; error?: string }

export function CatalogSearch({ accountId, profileId, priceDisplay, busy, onChoose }: {
  accountId: string; profileId?: string; priceDisplay: PriceDisplay; busy: boolean
  onChoose: (sku: string, result: CatalogSearchPage) => void
}) {
  const [filters, setFilters] = useState(emptyFilters)
  const [submitted, setSubmitted] = useState<SearchRequest>()
  const [outcome, setOutcome] = useState<SearchOutcome>()
  useEffect(() => {
    if (!submitted) return
    let current = true
    const query = new URLSearchParams({
      accountId, ...(profileId ? { profileId } : {}), fallback: 'live',
      ...submitted.filters, page: String(submitted.page),
    })
    void request<CatalogSearchPage>(`/api/barrow/catalogue/search?${query}`)
      .then(result => { if (current) setOutcome({ request: submitted, result }) })
      .catch(cause => { if (current) setOutcome({ request: submitted, error: errorMessage(cause) }) })
    return () => { current = false }
  }, [accountId, profileId, submitted])

  const current = outcome?.request === submitted ? outcome : undefined
  const result = current?.result, error = current?.error
  function search() { setSubmitted({ filters, page: 1 }) }

  return <section className="br-catalog-search br-card br-stack" role="search" aria-label="Search private catalog">
    <div className="br-form-grid" onKeyDown={event => {
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
        event.preventDefault()
        search()
      }
    }}>
      <label>Product name or SKU<input type="search" value={filters.q} maxLength={160} onChange={event => setFilters({ ...filters, q: event.target.value })} /></label>
      <label>Size<input value={filters.size} maxLength={30} onChange={event => setFilters({ ...filters, size: event.target.value })} /></label>
      <label>Color<input value={filters.color} maxLength={60} onChange={event => setFilters({ ...filters, color: event.target.value })} /></label>
      <label>Availability<select value={filters.availability} onChange={event => setFilters({ ...filters, availability: event.target.value })}>
        <option value="all">Any availability</option><option value="in-stock">In stock</option><option value="out-of-stock">Out of stock</option>
      </select></label>
    </div>
    <div className="br-actions">
      <button type="button" onClick={search}>Search catalog</button>
      {submitted && <button type="button" className="br-secondary" onClick={() => {
        setFilters(emptyFilters); setSubmitted(undefined); setOutcome(undefined)
      }}>Clear search</button>}
    </div>
    <div role="status">
      {submitted && !result && !error && <p>Searching catalog…</p>}
      {result && <p>{result.items.length ? `Page ${result.page} · ${result.items.length} matching ${result.items.length === 1 ? 'variant' : 'variants'}.` : `No matching variants on page ${result.page}.`} Stock observed {when(result.observedAt)}.</p>}
    </div>
    {error && <Notice error>{error}</Notice>}
    {result && result.items.length > 0 && <ul className="br-catalog-matches" aria-label="Matching variants">
      {result.items.map(variant => <li key={variant.sku}>
        <div><strong>{variant.name}</strong><p>{[variant.sku, variant.color, variant.size].filter(Boolean).join(' · ')}</p></div>
        <span>{Number(variant.available) > 0 ? 'In stock' : 'Out of stock'}</span>
        <StorefrontPrice item={variant} currency={result.currency} display={priceDisplay} />
        <button type="button" className="br-secondary" disabled={busy} onClick={() => onChoose(variant.sku, result)}>
          {variant.size ? `Choose size ${variant.size}` : 'Choose variant'}
        </button>
      </li>)}
    </ul>}
    {submitted && (submitted.page > 1 || outcome?.result?.hasNext) && <nav className="br-actions" aria-label="Search result pages">
      <button type="button" className="br-secondary" aria-disabled={submitted.page === 1} onClick={() => {
        if (submitted.page > 1) setSubmitted({ ...submitted, page: submitted.page - 1 })
      }}>Previous results</button>
      <button type="button" className="br-secondary" aria-disabled={!result?.hasNext} onClick={() => {
        if (result?.hasNext) setSubmitted({ ...submitted, page: submitted.page + 1 })
      }}>Next results</button>
    </nav>}
  </section>
}

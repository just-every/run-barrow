import { createClientOnlyFn } from '@tanstack/react-start'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { formatMicro, quantityMicro, sellingUnits } from '../units'
import { errorMessage } from './api'
import type { PhotoReading, SourceLine } from './po-ocr'
import { Notice } from './primitives'
import type { Catalogue, CatalogueItem, RunCommand } from './types'

type Photo = Omit<PhotoReading, 'image' | 'lines'> & { url: string }
type Row = { source?: SourceLine; sku: string; quantity: string; unit: string; excluded: boolean }
const blankRow: Row = { sku: '', quantity: '', unit: '', excluded: false }
const referencePattern = /^(?:PO|purchase order)(?=\s|[:#])(?:\s+(?:number|no\.?)(?=\s|[:#]))?\s*[:#]?\s*([\w./-]+)$/i
const headings = /^(?:purchase order|(?:item|product)\s+(?:code|sku)\s+(?:qty|quantity)|sku\s+(?:qty|quantity)(?:\s+unit)?)$/i
const confident = 85
const maxRows = 100
const loadPhotoReader = createClientOnlyFn(() => import('./po-ocr'))

function reviewRow(source: SourceLine, items: CatalogueItem[]): Row {
  const [code, count, unitWord] = source.words
  const itemCode = code?.text.toUpperCase()
  const matches = items.filter(item => item.sku.toUpperCase() === itemCode || item.barcode === code?.text && Boolean(item.barcode))
  const item = source.words.length <= 3 && code?.confidence >= confident && matches.length === 1 ? matches[0] : undefined
  const quantity = source.words.length <= 3 && count?.confidence >= confident && /^\d+(?:\.\d{1,6})?$/.test(count.text) ? count.text : ''
  const unit = item && (unitWord
    ? sellingUnits(item).find(value => unitWord.confidence >= confident && value.code.toLowerCase() === unitWord.text.toLowerCase())?.code
    : item.unit)
  return { source, sku: item?.sku ?? '', quantity, unit: unit || '', excluded: headings.test(source.text) || referencePattern.test(source.text) }
}

function checkedLine(row: Row, items: CatalogueItem[]) {
  const item = items.find(item => item.sku === row.sku)
  const unit = item && sellingUnits(item).find(unit => unit.code === row.unit)
  if (!item || !unit) return
  try {
    const quantity = quantityMicro(row.quantity.trim())
    if ((unit.quantityKind !== 'measured' || /^(case|pallet)$/i.test(unit.code)) && quantity % 1_000_000n) return
    return { sku: item.sku, unit: unit.code, quantity }
  } catch {
    // The field stays open for correction.
  }
}

function SourceRegion({ photo, source }: { photo: Photo; source: SourceLine }) {
  const { box } = source
  const left = Math.max(0, box.x0 - 8), top = Math.max(0, box.y0 - 8)
  const width = Math.min(photo.width, box.x1 + 8) - left
  const height = Math.min(photo.height, box.y1 + 8) - top
  return <div className="br-po-crop" style={{ aspectRatio: width / height }}>
    <img src={photo.url} alt="" style={{ width: `${photo.width / width * 100}%`, left: `${-left / width * 100}%`, top: `${-top / height * 100}%` }} />
  </div>
}

export function PhotoPo({ catalogue, busy, run, onPrepared }: {
  catalogue: Catalogue; busy: boolean; run: RunCommand; onPrepared: () => void
}) {
  const { account, items } = catalogue
  const id = useId()
  const pending = useRef<AbortController | null>(null)
  const photoUrl = useRef('')
  const [photo, setPhoto] = useState<Photo | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [reference, setReference] = useState('')
  const [verified, setVerified] = useState(false)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => {
    pending.current?.abort()
    URL.revokeObjectURL(photoUrl.current)
  }, [])

  async function read(file: File) {
    pending.current?.abort()
    const attempt = new AbortController()
    pending.current = attempt
    URL.revokeObjectURL(photoUrl.current)
    photoUrl.current = ''
    setPhoto(null); setRows([]); setReference(''); setVerified(false); setError(''); setReading(true)
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(60_000)])
    try {
      const { readPoPhoto } = await loadPhotoReader()
      const result = await readPoPhoto(file, signal)
      signal.throwIfAborted()
      if (result.lines.length > maxRows) throw new Error('This photo has over 100 text rows. Crop it to the order lines and try again.')
      const url = URL.createObjectURL(result.image)
      photoUrl.current = url
      setPhoto({ url, width: result.width, height: result.height })
      setReference(result.lines.flatMap(line => {
        const match = line.text.match(referencePattern)
        return match?.[1] && match[1].length <= 100 ? [match[1]] : []
      })[0] ?? '')
      setRows(result.lines.length ? result.lines.map(line => reviewRow(line, items)) : [blankRow])
    } catch (cause) {
      if (!attempt.signal.aborted) setError(signal.aborted ? 'Reading this photo took too long. Try a smaller or clearer photo.' : errorMessage(cause))
    } finally {
      if (!attempt.signal.aborted) setReading(false)
    }
  }

  function edit(index: number, change: Partial<Row>) {
    setRows(current => current.map((row, position) => position === index ? { ...row, ...change } : row))
    setVerified(false)
  }

  const included = rows.filter(row => !row.excluded)
  const checked = included.map(row => checkedLine(row, items)).filter(line => line !== undefined)
  const ready = included.length > 0 && checked.length === included.length

  async function prepare(event: FormEvent) {
    event.preventDefault()
    if (!ready || !verified || busy) return
    const totals = new Map<string, (typeof checked)[number]>()
    for (const line of checked) {
      const key = JSON.stringify([line.sku, line.unit])
      totals.set(key, { ...line, quantity: (totals.get(key)?.quantity ?? 0n) + line.quantity })
    }
    const lines = Array.from(totals.values(), line => ({ ...line, quantity: Number(formatMicro(line.quantity)) }))
    if (await run('order.prepare', { accountId: account.id, profileId: account.buyingProfile?.id, reference: reference.trim(), lines })) onPrepared()
  }

  return <details className="br-card br-details br-photo-po">
    <summary>Photographed purchase order</summary>
    <form className="br-stack" aria-labelledby={id} aria-busy={reading} onSubmit={event => void prepare(event)}>
      <h2 id={id}>Review a PO photo for {account.value.name}</h2>
      <p>Choose a clear JPEG or PNG up to 10 MB. The photo is read on this device.</p>
      <label>PO photo<input type="file" accept="image/jpeg,image/png" disabled={busy}
        onClick={event => { if (error) event.currentTarget.value = '' }}
        onChange={event => { const file = event.target.files?.[0]; if (file) void read(file) }} /></label>
      {reading && <p role="status">Reading the photo…</p>}
      {error && <Notice error>{error}</Notice>}
      {photo && <>
        <details className="br-details">
          <summary>View full PO photo</summary>
          <img className="br-po-full" src={photo.url} alt="Full purchase order source photo" />
        </details>
        <label>PO reference<input maxLength={100} value={reference} disabled={busy} onChange={event => { setReference(event.target.value); setVerified(false) }} /></label>
        <p>Check each line against its highlighted source. Fill in missing matches and mark any other text to leave it out.</p>
        <datalist id={`${id}-skus`}>{items.map(item => <option value={item.sku} key={item.sku} label={item.name} />)}</datalist>
        {rows.map((row, index) => {
          const item = items.find(item => item.sku === row.sku)
          const units = item ? sellingUnits(item) : []
          const lineNumber = index + 1
          const sourceId = `${id}-source-${lineNumber}`
          return <fieldset className="br-po-line" key={index} disabled={busy} aria-describedby={row.source ? sourceId : undefined}>
            <legend>Line {lineNumber}</legend>
            <div className="br-po-line-layout">
              {row.source && <div className="br-po-source">
                <SourceRegion photo={photo} source={row.source} />
                <p className="br-quiet-text" id={sourceId}>Read as “{row.source.text}” · {Math.round(row.source.confidence)}% OCR confidence</p>
              </div>}
              <div className="br-po-fields">
                {!row.excluded && <div className="br-po-fields-grid">
                  <label>SKU for line {lineNumber}<input list={`${id}-skus`} value={row.sku} maxLength={100}
                    placeholder="Choose an account SKU" aria-invalid={!item} onChange={event => {
                    const sku = event.target.value
                    const next = items.find(item => item.sku === sku)
                    // Recheck the unit when the SKU changes. An explicit unrecognized unit stays open.
                    const sourceUnit = row.source?.words.length === 3 ? row.source.words[2].text : undefined
                    const unit = next && (sourceUnit ? sellingUnits(next).find(value => value.code.toLowerCase() === sourceUnit.toLowerCase())?.code : next.unit)
                    edit(index, { sku, unit: unit ?? '' })
                  }} /></label>
                  <label>Quantity for line {lineNumber}<input inputMode="decimal" maxLength={20} value={row.quantity}
                    onChange={event => edit(index, { quantity: event.target.value })} /></label>
                  <label>Unit for line {lineNumber}<select value={row.unit} disabled={!item}
                    onChange={event => edit(index, { unit: event.target.value })}>
                    <option value="">Choose a unit</option>
                    {units.map(unit => <option key={unit.code} value={unit.code}>{unit.code}</option>)}
                  </select></label>
                </div>}
                <label className="br-po-check"><input type="checkbox" checked={row.excluded}
                  onChange={event => edit(index, { excluded: event.target.checked })} /> Leave line {lineNumber} out of the order</label>
              </div>
            </div>
          </fieldset>
        })}
        <div className="br-actions"><button type="button" className="br-secondary" disabled={busy || rows.length >= maxRows}
          onClick={() => { setRows(current => [...current, blankRow]); setVerified(false) }}>Add missed line</button></div>
        <label className="br-po-check"><input type="checkbox" checked={verified} disabled={!ready || busy}
          onChange={event => setVerified(event.target.checked)} /> I checked the order lines and PO reference against the photo</label>
        {!ready && <p className="br-quiet-text" role="status">Keep at least one line. Each kept line needs a SKU, a selling unit and a valid positive quantity.</p>}
        <div className="br-actions"><button disabled={!ready || !verified || busy}>Prepare photo draft</button></div>
      </>}
    </form>
  </details>
}

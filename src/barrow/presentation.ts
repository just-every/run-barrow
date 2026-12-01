import { fail, text } from './model'
import { decodedImage } from './product-images'

type Hotspot = { sku: string; x: number; y: number }
type Collection = { title: string; text: string; skus: string[]; hotspots?: Hotspot[] }
export type Presentation = { title: string; introduction: string; sections: Collection[]; lookbook?: true }
export type EditorialMedia = { image?: { alt: string; contentBase64: string }; video?: { label: string; contentBase64: string } }
export const lookbookMediaLimit = 768 * 1024

/** Rebuilt collections and native lookbooks both reference the recipient's own variants. */
export async function presentation(value: unknown, eligible: string[]) {
 if (value === undefined) return undefined
 if (!value || typeof value !== 'object') fail('PRESENTATION', 'Supply presentation text and named product collections.', 400)
 const input = value as Presentation & { sections: (Collection & EditorialMedia)[] }
 if (!Array.isArray(input.sections) || !input.sections.length || input.sections.length > 20) fail('PRESENTATION', 'A presentation needs between one and twenty collections.', 400)
 const lookbook = input.lookbook === true
 const sections: Collection[] = [], editorialMedia: EditorialMedia[] = []
 let encodedLength = 0
 for (const section of input.sections) {
  const hotspots = lookbook ? section?.hotspots : undefined
  if (lookbook && (!Array.isArray(hotspots) || hotspots.length > 20 || hotspots.some(spot => !spot || ![spot.x, spot.y].every(n => Number.isFinite(n) && n >= 0 && n <= 100)))) {
   fail('PRESENTATION', 'Use up to twenty hotspots per collection, with positions from 0 to 100 percent.', 400)
  }
  const skus = hotspots?.map(spot => spot.sku) ?? section?.skus
  if (!Array.isArray(skus) || !skus.length || skus.length > 100 || new Set(skus).size !== skus.length || skus.some(sku => !eligible.includes(sku))) fail('PRESENTATION', 'Each collection must name distinct variants on this recipient sheet.', 400)
  sections.push({ title: text(section.title, 'Collection title', 100), text: text(section.text, 'Collection text', 3000), skus, ...(hotspots ? { hotspots: hotspots.map(({ sku, x, y }) => ({ sku, x, y })) } : {}) })
  if (!lookbook) continue
  const { image, video } = section
  for (const file of [image, video]) {
   if (file === undefined) continue
   if (typeof file?.contentBase64 !== 'string') fail('PRESENTATION', 'Upload a JPEG image or an MP4 video.', 400)
   encodedLength += file.contentBase64.length
   if (encodedLength > Math.ceil(lookbookMediaLimit / 3) * 4) fail('PRESENTATION', 'Lookbook uploads are limited to 768 KiB combined.', 400)
  }
  editorialMedia.push({
   ...(image ? { image: { alt: text(image.alt, 'Image description', 200), contentBase64: await lookbookImage(image.contentBase64) } } : {}),
   ...(video ? { video: { label: text(video.label, 'Video description', 200), contentBase64: lookbookVideo(video.contentBase64) } } : {}),
  })
 }
 const content: Presentation = { title: text(input.title, 'Presentation title', 100), introduction: text(input.introduction, 'Presentation introduction', 3000), sections, ...(lookbook ? { lookbook: true } : {}) }
 return { presentation: content, ...(lookbook ? { editorialMedia } : {}) }
}

async function lookbookImage(contentBase64: string) {
 const image = await decodedImage(contentBase64)
 let binary = ''
 for (let index = 0; index < image.bytes.length; index += 0x8000) binary += String.fromCharCode(...image.bytes.subarray(index, index + 0x8000))
 return btoa(binary)
}

function lookbookVideo(contentBase64: string) {
 let binary: string
 try { binary = atob(contentBase64) } catch { return fail('PRESENTATION', 'Upload a valid MP4 video.', 400) }
 if (binary.length < 16 || binary.slice(4, 8) !== 'ftyp') fail('PRESENTATION', 'Upload an MP4 video.', 400)
 const bytes = new DataView(Uint8Array.from(binary, char => char.charCodeAt(0)).buffer)
 const boxes = new Set<string>()
 for (let offset = 0; offset < binary.length;) {
  if (offset + 8 > binary.length) fail('PRESENTATION', 'The MP4 container is truncated.', 400)
  const kind = binary.slice(offset + 4, offset + 8), declaredSize = bytes.getUint32(offset)
  const headerSize = declaredSize === 1 ? 16 : 8
  if (offset + headerSize > binary.length) fail('PRESENTATION', 'The MP4 container is truncated.', 400)
  const size = declaredSize === 1 ? Number(bytes.getBigUint64(offset + 8)) : declaredSize || binary.length - offset
  if (size < headerSize || size > binary.length - offset) fail('PRESENTATION', 'The MP4 container is damaged.', 400)
  if (size > headerSize) boxes.add(kind)
  offset += size
 }
 if (!['ftyp', 'moov', 'mdat'].every(kind => boxes.has(kind))) fail('PRESENTATION', 'The MP4 needs movie metadata and media data.', 400)
 return btoa(binary)
}

export function editorialMediaResponse(request: Request, type: 'image' | 'video', contentBase64: string) {
 const binary = atob(contentBase64)
 const headers = new Headers({
  'content-type': type === 'image' ? 'image/jpeg' : 'video/mp4',
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'accept-ranges': 'bytes',
 })
 const range = request.headers.get('range')
 let start = 0, end = binary.length - 1
 if (range) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (match?.[1]) {
   start = Number(match[1])
   if (match[2]) end = Math.min(end, Number(match[2]))
  } else if (match?.[2]) start = Math.max(0, binary.length - Number(match[2]))
  else start = binary.length
  if (start > end) {
   headers.set('content-range', `bytes */${binary.length}`)
   return new Response(null, { status: 416, headers })
  }
  headers.set('content-range', `bytes ${start}-${end}/${binary.length}`)
 }
 headers.set('content-length', String(end - start + 1))
 const body = request.method === 'HEAD' ? null : Uint8Array.from(binary.slice(start, end + 1), char => char.charCodeAt(0))
 return new Response(body, { status: range ? 206 : 200, headers })
}

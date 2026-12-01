// Browser-only OCR. All three assets come from the installed Barrow app.
import { createWorker, OEM, PSM, type Bbox, type Worker } from 'tesseract.js'
import workerPath from 'tesseract.js/dist/worker.min.js?url'
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url'
import englishPath from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url'

export type SourceLine = { text: string; confidence: number; box: Bbox; words: { text: string; confidence: number }[] }
export type PhotoReading = { image: Blob; width: number; height: number; lines: SourceLine[] }

export async function readPoPhoto(file: File, signal: AbortSignal): Promise<PhotoReading> {
  if (file.size > 10 * 1024 * 1024) throw new Error('Choose a JPEG or PNG photo up to 10 MB.')
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)
  if (!jpeg && !png) throw new Error('Choose a JPEG or PNG photo.')
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('This photo could not be opened. Choose a different JPEG or PNG.') })
  const canvas = document.createElement('canvas')
  try {
    signal.throwIfAborted()
    if (bitmap.width * bitmap.height > 40_000_000) throw new Error('Choose a photo up to 40 megapixels.')
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Photo reading is unavailable in this browser.')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close()
  }
  const image = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('This photo could not be resized.')), 'image/png')
  })
  signal.throwIfAborted()

  let worker: Worker | undefined
  let stop = () => {}
  const interrupted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  const reading = new Promise<PhotoReading>((resolve, reject) => {
    void createWorker('eng', OEM.LSTM_ONLY, {
      workerPath, corePath, langPath: englishPath.slice(0, englishPath.lastIndexOf('/')),
      workerBlobURL: false, cacheMethod: 'none',
      errorHandler: () => reject(new Error('The photo reader stopped. Try reading the photo again.')),
    }, { load_system_dawg: '0', load_freq_dawg: '0' }).then(async ready => {
      if (signal.aborted) { await ready.terminate(); return }
      worker = ready
      await ready.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK })
      const { data } = await ready.recognize(image, {}, { blocks: true, text: false })
      const lines = (data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines))
        .filter(line => line.text.trim() && line.bbox.x1 > line.bbox.x0 && line.bbox.y1 > line.bbox.y0)
        .map(line => ({ text: line.text.trim(), confidence: line.confidence, box: line.bbox, words: line.words.map(({ text, confidence }) => ({ text, confidence })) }))
      resolve({ image, width: canvas.width, height: canvas.height, lines })
    }).catch(reject)
  })
  try {
    return await Promise.race([reading, interrupted])
  } finally {
    signal.removeEventListener('abort', stop)
    await worker?.terminate()
  }
}

import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { IScannerControls } from '@zxing/browser'

const ready = 'Hold a barcode in view.'

export function BarcodeCamera({ onScan, onClose }: { onScan: (code: string) => void; onClose: () => void }) {
  const [open, setOpen] = useState(false)
  return open ? <CameraPreview onScan={onScan} onClose={() => { setOpen(false); onClose() }} />
    : <button type="button" className="br-secondary" onClick={() => setOpen(true)}>Scan with camera</button>
}

function CameraPreview({ onScan, onClose }: { onScan: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const reportScan = useEffectEvent(onScan)
  const [status, setStatus] = useState('Starting camera…')

  useEffect(() => {
    const preview = video.current!
    let closed = false
    let stream: MediaStream | undefined
    let controls: IScannerControls | undefined

    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera unavailable')
        const { BrowserMultiFormatReader } = await import('@zxing/browser')
        if (closed) return
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
        if (closed) { stream.getTracks().forEach(track => track.stop()); return }

        let lastCode = ''
        let missedFrames = 0
        const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 180, delayBetweenScanSuccess: 180 })
        setStatus(ready)
        controls = await reader.decodeFromStream(stream, preview, result => {
          if (closed) return
          const code = result?.getText().trim()
          if (!code) {
            // A brief failed decode can happen while the same tag is still in view.
            if (lastCode && ++missedFrames === 3) {
              lastCode = ''
              setStatus(ready)
            }
            return
          }
          missedFrames = 0
          if (code === lastCode) return
          lastCode = code
          setStatus('Move the tag out of view to scan it again.')
          reportScan(code)
        })
        if (closed) controls.stop()
      } catch {
        stream?.getTracks().forEach(track => track.stop())
        if (!closed) setStatus('Camera unavailable. Allow camera access, or use the scan or type field.')
      }
    }

    void start()
    return () => {
      closed = true
      controls?.stop()
      stream?.getTracks().forEach(track => track.stop())
    }
  }, [])

  return <div className="br-pad-camera">
    <button type="button" className="br-secondary" onClick={onClose}>Close camera</button>
    <video ref={video} autoPlay playsInline muted aria-hidden="true" />
    <p role="status">{status}</p>
  </div>
}

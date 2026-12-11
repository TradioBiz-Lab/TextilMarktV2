import { useState, useRef, useEffect, useCallback, createContext, useContext, isValidElement, cloneElement, useId } from 'react'
import { Folder, Link2, Package, Factory, Eye, Download, FileText, StickyNote, AlertTriangle, CheckCircle2, Info, X, Image as ImageIcon, Paperclip, Upload, ChevronLeft, ChevronRight, Crown, Check, Pencil, Trash2, Lock, ZoomIn, ZoomOut } from '../icons.jsx'
import { T, ST, DOC_TYPES, STAGE_DOC_TYPES, DOC_ICONS, STATUS_FLOW, DEFAULT_STAGE_NAMES, isExpiringSoon, isExpired, stageNameForDoc, fmtDate, fileUploadPropsFor, PO_INVOICE_DOC_TYPES, MEASUREMENT_LABELS, MEASUREMENT_LABEL_NAME } from '../constants.js'
import { useApp } from '../context.jsx'
import * as pdfjsLib from 'pdfjs-dist'
import { CsvTable, XlsxTable, DxfPreview, AudioPlayer, Msg } from './fileViewers.jsx'
// Imported as a Vite worker (not `?url`) so the build emits a plain .js chunk —
// Zoho Catalyst Slate serves .mjs assets as application/octet-stream with
// nosniff, which makes Chrome refuse to execute it as a module worker.
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker'

pdfjsLib.GlobalWorkerOptions.workerPort = new PdfWorker()

// A plain <div onClick> is invisible to keyboard navigation — Tab never lands
// on it, Enter/Space do nothing. This makes such a div behave like a real
// button for keyboard users: pair with role="button" tabIndex={0} on the
// element itself. Space is prevented from also scrolling the page, matching
// native <button> behavior.
export function activateOnKey(onClick) {
  return e => {
    if (!onClick) return
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(e) }
  }
}

// ── Convert a base64 data URL to an object URL ──
// Desktop Chrome blocks navigation to top-level data: URLs (phishing mitigation)
// and silently refuses to render large base64 data URLs in iframes. Blob URLs work.
// Returns { url, mimeType, revoke } — caller is responsible for revoke() when done.
// Allowlist of mime types dataUrlToBlobUrl is permitted to decode.
// Anything outside this set is refused, even if the server stored/returned
// it. audio/wav is here for Kriyaa voice playback (voiceApi.speak's
// response) — inert binary audio, same non-executable reasoning as the
// document types below.
const VIEWER_ALLOWED_MIME = new Set([
  'application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'audio/wav',
  // Inline-previewed document types: text/CSV is rendered as a table and DXF
  // as an SVG (both through React elements, never innerHTML), voice notes as
  // audio. octet-stream is the generic type browsers give .dxf files; the
  // viewer only draws it when the file extension is .dxf. None of these is
  // ever interpreted as markup or script.
  'text/csv', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream', 'image/vnd.dxf',
  'audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp4',
])

// Shared parsing: data URL -> raw bytes + mimeType. Used both for the Blob/object-URL
// path (images, downloads) and for feeding raw bytes directly to pdf.js.
function dataUrlToBytes(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl)
  if (!match) return null
  const mimeType = (match[1] || '').toLowerCase()
  // Reject anything that isn't an allowed mime — defense in depth against
  // a malicious data:text/html or data:image/svg+xml payload that would
  // otherwise execute JS inside the viewer.
  if (!VIEWER_ALLOWED_MIME.has(mimeType)) return null
  const isBase64 = !!match[2]
  const payload = match[3]
  try {
    let bytes
    if (isBase64) {
      const bin = atob(payload)
      bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(payload))
    }
    return { bytes, mimeType }
  } catch {
    return null
  }
}

export function dataUrlToBlobUrl(dataUrl) {
  const parsed = dataUrlToBytes(dataUrl)
  if (!parsed) return null
  const blob = new Blob([parsed.bytes], { type: parsed.mimeType })
  const url = URL.createObjectURL(blob)
  return { url, mimeType: parsed.mimeType, bytes: parsed.bytes, revoke: () => URL.revokeObjectURL(url) }
}

// The counterpart to dataUrlToBlobUrl — used by Kriyaa voice input to turn
// a recorded audio Blob into the base64 data URL voiceApi.transcribe sends
// to the server. Same FileReader.readAsDataURL() approach FileUpload
// already uses for document uploads, above.
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

// Renders PDF bytes onto a <canvas> client-side via pdf.js — no iframe/sandbox
// involved, so it sidesteps Chrome's native PDF viewer refusing to load inside a
// sandboxed iframe (and the resulting blocked fallback-download behavior).
// Chooses the inline preview for a document's decoded file. `doc.fileName`
// disambiguates generic mime types (.csv/.dxf). Anything we cannot preview
// gets a clear message and the Download button stays available in the toolbar.
function DocBody({ blob, doc, onReady }) {
  const ext = (doc.fileName || '').toLowerCase().split('.').pop()
  const mime = blob.mimeType
  const ready = useCallback(() => onReady(), [onReady])
  const isDxf = ext === 'dxf' || mime === 'image/vnd.dxf'
  if (mime.startsWith('image/') && !isDxf) {
    return (
      <div style={{ flex: 1, overflow: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
        <img src={blob.url} alt={doc.name} onLoad={ready} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 4 }} />
      </div>
    )
  }
  if (mime.startsWith('audio/')) return <AudioPlayer url={blob.url} onReady={ready} />
  if (mime === 'application/pdf') return <div style={{ flex: 1, overflow: 'hidden', display: 'flex', minHeight: 0 }}><PdfPageViewer bytes={blob.bytes} onReady={ready} allPages={!!doc.scroll} /></div>
  if (mime === 'text/csv' || ext === 'csv') return <CsvTable bytes={blob.bytes} onReady={ready} />
  if (ext === 'xlsx') return <XlsxTable bytes={blob.bytes} onReady={ready} />
  if (isDxf) return <DxfPreview bytes={blob.bytes} onReady={ready} />
  return <ReadyMsg onReady={ready}>No inline preview for .{ext || 'this'} files yet. Use Download to open it.</ReadyMsg>
}

function ReadyMsg({ onReady, children }) {
  useEffect(() => { onReady() }, [onReady])
  return <Msg>{children}</Msg>
}

// Resolves when the most recently closed PDF has finished tearing down (see PdfPageViewer).
let pdfTeardown = Promise.resolve()

// `allPages`: every page drawn one under the other, to be read by scrolling (a long document such as an SOP). Otherwise
// one page at a time with Prev and Next.
function PdfPageViewer({ bytes, onReady, allPages = false }) {
  const canvasRef = useRef(null)
  const pagesRef = useRef([])
  const [pdf, setPdf] = useState(null)
  const [pageNum, setPageNum] = useState(1)
  const [numPages, setNumPages] = useState(0)
  const [error, setError] = useState(null)
  // Zoom for a phone, where a fitted page is too small to read (the buttons show only there, see .pdf-zoom in index.css).
  const [zoom, setZoom] = useState(1)

  useEffect(() => {
    let cancelled = false
    let task = null
    // A new document must not be requested while the previous one is still being torn down: pdf.js
    // refuses with "the worker is being destroyed" (and React's dev double-mount, or closing one PDF
    // and opening another straight away, hits exactly that). So each load waits for the last teardown.
    pdfTeardown.then(() => {
      if (cancelled) return
      try {
        // pdf.js's worker transfers (zero-copies) this buffer, detaching it — pass a
        // fresh copy so a React StrictMode dev-mode remount doesn't reuse a detached one.
        task = pdfjsLib.getDocument({ data: bytes.slice() })
      } catch (err) { setError(err?.message || 'Failed to load PDF'); onReady?.(); return }
      task.promise
        .then(doc => { if (!cancelled) { setPdf(doc); setNumPages(doc.numPages) } })
        .catch(err => { if (!cancelled) { setError(err?.message || 'Failed to load PDF'); onReady?.() } })
    })
    // destroy() releases the loaded document and its worker; without it every PDF opened stayed in
    // memory until the tab closed. The next load queues behind it via pdfTeardown.
    return () => { cancelled = true; if (task) pdfTeardown = task.destroy().catch(() => {}) }
  }, [bytes])

  // pdf.js allows one render per canvas at a time. Flipping pages quickly used to start a second
  // render while the first was still running and throw "Cannot use the same canvas during multiple
  // render() operations", leaving a blank page. Each render now cancels the previous one and waits
  // for it to finish before starting.
  const renderRef = useRef(null)
  useEffect(() => {
    if (!pdf || allPages) return
    let cancelled = false
    const run = async () => {
      const prev = renderRef.current
      if (prev) { prev.cancel(); try { await prev.promise } catch { /* a cancelled render rejects */ } }
      if (cancelled) return
      const page = await pdf.getPage(pageNum)
      const canvas = canvasRef.current
      if (cancelled || !canvas) return
      const viewport = page.getViewport({ scale: 1.4 })
      canvas.width = viewport.width
      canvas.height = viewport.height
      const task = page.render({ canvasContext: canvas.getContext('2d'), viewport })
      renderRef.current = task
      await task.promise
      if (!cancelled) onReady?.()
    }
    run().catch(err => {
      if (cancelled || err?.name === 'RenderingCancelledException') return
      setError(err?.message || 'Failed to render the page')
      onReady?.()
    })
    return () => { cancelled = true; renderRef.current?.cancel() }
  }, [pdf, pageNum, allPages])

  // Scrolling mode: the pages are drawn in order, each on its own canvas, the first one first so reading can start
  // while the rest arrive. One render runs at a time, as pdf.js needs.
  useEffect(() => {
    if (!pdf || !allPages) return
    let cancelled = false
    let current = null
    const run = async () => {
      for (let n = 1; n <= pdf.numPages; n++) {
        if (cancelled) return
        const page = await pdf.getPage(n)
        const canvas = pagesRef.current[n - 1]
        if (cancelled || !canvas) return
        const viewport = page.getViewport({ scale: 1.4 })
        canvas.width = viewport.width
        canvas.height = viewport.height
        current = page.render({ canvasContext: canvas.getContext('2d'), viewport })
        await current.promise
        if (n === 1 && !cancelled) onReady?.()
      }
    }
    run().catch(err => {
      if (cancelled || err?.name === 'RenderingCancelledException') return
      setError(err?.message || 'Failed to render the page')
      onReady?.()
    })
    return () => { cancelled = true; current?.cancel() }
  }, [pdf, allPages])

  if (error) return <div style={{ color: '#fca5a5', padding: 24, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}><AlertTriangle size={14} /> {error}</div>

  if (allPages) return (
    <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: 16, gap: 14 }}>
      {Array.from({ length: numPages }, (_, i) => (
        <canvas key={i} ref={el => { pagesRef.current[i] = el }} aria-label={`Page ${i + 1} of ${numPages}`} style={{ boxShadow: '0 4px 24px rgba(0,0,0,0.4)', maxWidth: '100%', background: '#fff', flexShrink: 0 }} />
      ))}
    </div>
  )

  return (
    <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', alignItems: zoom > 1 ? 'flex-start' : 'center', padding: 16, gap: 12 }}>
      <canvas ref={canvasRef} style={{ boxShadow: '0 4px 24px rgba(0,0,0,0.4)', ...(zoom > 1 ? { width: `${zoom * 100}%`, maxWidth: 'none', flexShrink: 0 } : { maxWidth: '100%' }) }} />
      <div className="pdf-zoom" style={{ display: 'none', alignItems: 'center', gap: 6, background: '#1e293b', padding: '4px 8px', borderRadius: 8, flexShrink: 0, position: 'sticky', left: 0 }}>
        {[[ZoomOut, 'Zoom out', () => setZoom(z => Math.max(1, z - 0.5)), zoom <= 1], [ZoomIn, 'Zoom in', () => setZoom(z => Math.min(3, z + 0.5)), zoom >= 3]].map(([Icon, label, onClick, off]) => (
          <button key={label} onClick={onClick} disabled={off} aria-label={label}
            style={{ background: 'none', border: 'none', color: '#e2e8f0', cursor: off ? 'not-allowed' : 'pointer', opacity: off ? 0.4 : 1, width: 36, height: 36, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Icon size={18} /></button>
        ))}
        <span style={{ color: '#94a3b8', fontSize: 12, minWidth: 36, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
      </div>
      {numPages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: '#1e293b', padding: '6px 14px', borderRadius: 8, flexShrink: 0, position: 'sticky', left: 0 }}>
          <button onClick={() => setPageNum(p => Math.max(1, p - 1))} disabled={pageNum <= 1}
            style={{ background: 'none', border: 'none', color: '#e2e8f0', cursor: pageNum <= 1 ? 'not-allowed' : 'pointer', opacity: pageNum <= 1 ? 0.4 : 1, fontSize: 13, fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 4 }}><ChevronLeft size={14} /> Prev</button>
          <span style={{ color: '#94a3b8', fontSize: 12 }}>Page {pageNum} of {numPages}</span>
          <button onClick={() => setPageNum(p => Math.min(numPages, p + 1))} disabled={pageNum >= numPages}
            style={{ background: 'none', border: 'none', color: '#e2e8f0', cursor: pageNum >= numPages ? 'not-allowed' : 'pointer', opacity: pageNum >= numPages ? 0.4 : 1, fontSize: 13, fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 4 }}>Next <ChevronRight size={14} /></button>
        </div>
      )}
    </div>
  )
}

// ── Toast system ─────────────────────────────────────────────────────────────
const ToastCtx = createContext(null)

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const toast = useCallback((msg, type = 'success', duration = 3500) => {
    const id = Date.now() + Math.random()
    setToasts(p => [...p, { id, msg, type }])
    setTimeout(() => setToasts(p => p.filter(t => t.id !== id)), duration)
  }, [])
  return (
    <ToastCtx.Provider value={toast}>
      {children}
      <ToastStack toasts={toasts} onDismiss={id => setToasts(p => p.filter(t => t.id !== id))} />
    </ToastCtx.Provider>
  )
}

export function useToast() {
  return useContext(ToastCtx) || (() => {})
}

function ToastStack({ toasts, onDismiss }) {
  if (!toasts.length) return null
  const styles = {
    success: { bg: '#f0fdf4', border: '#86efac', text: '#15803d', Icon: CheckCircle2 },
    error:   { bg: '#fef2f2', border: '#fca5a5', text: '#b91c1c', Icon: X },
    info:    { bg: '#eff6ff', border: '#93c5fd', text: '#1d4ed8', Icon: Info },
    warning: { bg: '#fffbeb', border: '#fde68a', text: '#92400e', Icon: AlertTriangle },
  }
  return (
    <div className="toast-stack">
      {toasts.map(t => {
        const s = styles[t.type] || styles.info
        return (
          <div key={t.id}
            style={{ background: s.bg, border: `1px solid ${s.border}`, borderRadius: 10, padding: '10px 14px', display: 'flex', alignItems: 'flex-start', gap: 9, boxShadow: '0 4px 16px rgba(0,0,0,0.10)', pointerEvents: 'all', animation: 'toast-in 0.18s ease' }}>
            <s.Icon size={16} color={s.text} style={{ flexShrink: 0, marginTop: 1 }} />
            <span style={{ fontSize: 13, fontWeight: 500, color: s.text, flex: 1, lineHeight: 1.45 }}>{t.msg}</span>
            <button onClick={() => onDismiss(t.id)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: s.text, opacity: 0.5, padding: 0, lineHeight: 1, fontFamily: 'inherit', flexShrink: 0, display: 'flex' }}><X size={14} /></button>
          </div>
        )
      })}
    </div>
  )
}

export function Badge({ status }) {
  const s = ST[status] || { bg: '#f1f5f9', c: '#475569' }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', padding: '2px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700, background: s.bg, color: s.c, whiteSpace: 'nowrap', letterSpacing: '0.02em' }}>
      {status}
    </span>
  )
}

export function RoleBadge({ role, adminType }) {
  const map = {
    buyer: { label: 'Buyer', bg: '#dbeafe', c: '#1d4ed8' },
    manufacturer: { label: 'Manufacturer', bg: '#fef9c3', c: '#92400e' },
    coordinator: { label: 'Ops & QC Coordinator', bg: '#dcfce7', c: '#166534' },
    admin: { label: adminType === 'master' ? 'Master Admin' : 'Admin User', bg: adminType === 'master' ? '#ede9fe' : '#f1f5f9', c: adminType === 'master' ? '#7c3aed' : '#475569' },
  }
  const s = map[role] || { label: role, bg: '#f1f5f9', c: '#475569' }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700, background: s.bg, color: s.c, whiteSpace: 'nowrap' }}>
      {role === 'admin' && adminType === 'master' && <Crown size={11} />}{s.label}
    </span>
  )
}

export function Btn({ children, onClick, variant = 'primary', size = 'md', disabled, type = 'button', block, icon }) {
  // primary/danger/success/ghost/outline all measured below the 4.5:1 AA floor
  // using T.primary/T.danger/T.success directly (2.4-3.4:1) — those tokens stay
  // correct for large fills, dots and icons (>=3:1, the non-text UI floor) but
  // are wrong wherever they ARE the text/foreground, which is every case here.
  // The *Deep tokens fix exactly that without touching the tokens themselves.
  const v = {
    primary: { bg: T.primaryDeep, hover: T.primaryDeeper, color: '#fff', border: 'none' },
    secondary: { bg: '#f8fafc', hover: '#f1f5f9', color: T.text, border: `1px solid ${T.border}` },
    danger: { bg: T.dangerBg, hover: '#fecaca', color: T.dangerDeep, border: `1px solid ${T.dangerBorder}` },
    success: { bg: T.successBg, hover: '#bbf7d0', color: T.successDeep, border: `1px solid ${T.successBorder}` },
    warning: { bg: T.warningBg, hover: '#fde68a', color: T.warning, border: `1px solid ${T.warningBorder}` },
    ghost: { bg: 'transparent', hover: T.primaryLight, color: T.primaryDeep, border: 'none' },
    outline: { bg: 'transparent', hover: T.primaryLight, color: T.primaryDeep, border: `1px solid ${T.primaryDeep}` },
    master: { bg: T.masterBg, hover: '#ddd6fe', color: T.master, border: '1px solid #c4b5fd' },
  }[variant] || {}
  const sz = { sm: { p: '4px 10px', fs: 11 }, md: { p: '7px 14px', fs: 13 }, lg: { p: '10px 20px', fs: 14 } }[size] || {}
  const [hov, setHov] = useState(false)
  return (
    <button type={type} disabled={disabled} onClick={onClick} className="tm-btn"
      onMouseEnter={() => setHov(true)} onMouseLeave={() => setHov(false)}
      style={{ background: hov && !disabled ? v.hover : v.bg, color: v.color, border: v.border, padding: sz.p, borderRadius: 8, fontSize: sz.fs, fontWeight: 600, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, whiteSpace: 'nowrap', width: block ? '100%' : undefined, transition: 'background 0.12s', fontFamily: 'inherit' }}>
      {icon && <span style={{ fontSize: (sz.fs || 13) + 1, display: 'inline-flex', alignItems: 'center', lineHeight: 0, flexShrink: 0 }}>{icon}</span>}{children}
    </button>
  )
}

export function Input({ label, error, hint, style: s, inputStyle, ...p }) {
  // The label names the field (for screen readers, and a click on it focuses the box).
  const auto = useId(), id = p.id || auto
  return (
    <div style={s}>
      {label && <label htmlFor={id} style={{ display: 'block', fontSize: 11, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 5 }}>{label}</label>}
      <input {...p} id={id} aria-invalid={error ? true : undefined} style={{ width: '100%', border: `1px solid ${error ? T.danger : T.border}`, borderRadius: 8, padding: '8px 12px', fontSize: 13, color: T.text, background: T.surface, fontFamily: 'inherit', ...inputStyle }} />
      {error && <div style={{ fontSize: 11, color: T.danger, marginTop: 3 }}><AlertTriangle size={12} style={{ verticalAlign: -2, marginRight: 4 }} /> {error}</div>}
      {hint && !error && <div style={{ fontSize: 11, color: T.textLight, marginTop: 3 }}>{hint}</div>}
    </div>
  )
}

export function Select({ label, children, style: s, ...p }) {
  const auto = useId(), id = p.id || auto
  return (
    <div style={s}>
      {label && <label htmlFor={id} style={{ display: 'block', fontSize: 11, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 5 }}>{label}</label>}
      <select {...p} id={id} style={{ width: '100%', border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px', fontSize: 13, color: T.text, background: T.surface, fontFamily: 'inherit', cursor: 'pointer' }}>{children}</select>
    </div>
  )
}

export function Textarea({ label, hint, ...p }) {
  const auto = useId(), id = p.id || auto
  return (
    <div>
      {label && <label htmlFor={id} style={{ display: 'block', fontSize: 11, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 5 }}>{label}</label>}
      <textarea {...p} id={id} style={{ width: '100%', border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px', fontSize: 13, color: T.text, background: T.surface, fontFamily: 'inherit', resize: 'vertical', minHeight: 72 }} />
      {hint && <div style={{ fontSize: 11, color: T.textLight, marginTop: 3 }}>{hint}</div>}
    </div>
  )
}

export function Card({ children, style: s, pad = true, onClick, id }) {
  const [hov, setHov] = useState(false)
  return (
    <div id={id} onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={activateOnKey(onClick)}
      onMouseEnter={() => onClick && setHov(true)} onMouseLeave={() => onClick && setHov(false)}
      style={{ background: T.surface, borderRadius: 12, border: `1px solid ${hov ? T.borderHover : T.border}`, overflow: 'hidden', boxShadow: hov ? '0 4px 16px rgba(0,0,0,0.08)' : 'none', transition: 'box-shadow 0.15s, border-color 0.15s', cursor: onClick ? 'pointer' : undefined, ...s, padding: pad ? (s?.padding || '20px') : 0 }}>
      {children}
    </div>
  )
}

// Open modals, oldest first. Escape closes only the newest: with a confirm dialog open on top of a
// form, one press used to close both and throw away what was typed in the form underneath.
const openModals = []

// `float` keeps the dialog centred like a card on a phone too, instead of sliding up from the bottom as a sheet.
export function Modal({ title, subtitle, onClose, children, size = 'md', float = false }) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  // Only a press that STARTED on the backdrop closes it: dragging out of a text field and releasing
  // over the backdrop used to dismiss the dialog and lose what was typed.
  const backdropDown = useRef(false)
  useEffect(() => {
    const id = Symbol('modal')
    openModals.push(id)
    const h = e => { if (e.key === 'Escape' && openModals[openModals.length - 1] === id) onCloseRef.current() }
    document.addEventListener('keydown', h)
    return () => {
      document.removeEventListener('keydown', h)
      const i = openModals.indexOf(id)
      if (i !== -1) openModals.splice(i, 1)
    }
  }, [])
  const w = { sm: 420, md: 500, lg: 680, xl: 820, xxl: 1040, wide: 1240 }[size] || 500
  return (
    <div className={float ? 'modal-backdrop modal-float' : 'modal-backdrop'} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, backdropFilter: 'blur(2px)' }} onMouseDown={e => { backdropDown.current = e.target === e.currentTarget }} onClick={e => { if (e.target === e.currentTarget && backdropDown.current) onClose() }}>
      <div className="modal-inner" role="dialog" aria-modal="true" style={{ background: T.surface, border: `1px solid ${T.border}`, width: '100%', maxWidth: w, maxHeight: '92vh', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 64px rgba(0,0,0,0.18)' }}>
        <div className="modal-head" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, padding: '20px 24px 16px', borderBottom: `1px solid ${T.border}`, flexShrink: 0 }}>
          <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: T.text }}>{title}</div>
            {subtitle && <div style={{ fontSize: 12, color: T.textMuted, marginTop: 3 }}>{subtitle}</div>}
          </div>
          <button onClick={onClose} style={{ background: '#f1f5f9', border: 'none', cursor: 'pointer', width: 28, height: 28, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, color: T.textMuted, flexShrink: 0, marginTop: 1 }} aria-label="Close"><X size={14} /></button>
        </div>
        <div className="modal-body" style={{ padding: '20px 24px', overflowY: 'auto', flex: 1 }}>{children}</div>
      </div>
    </div>
  )
}

// A date field that can also be "NA" (no date applies to this step). NA is a state you toggle, not
// text you type: a plain date input cannot hold "NA", and swapping it for a text box when the value
// is "NA" used to strand the field with no calendar and no way back. The toggle always works.
export function DateOrNA({ value, onChange, label, placeholder, style }) {
  const isNA = value === 'NA'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, ...style }}>
      <input
        type={isNA ? 'text' : 'date'}
        value={value || ''}
        readOnly={isNA}
        placeholder={placeholder}
        aria-label={label}
        onChange={e => onChange(e.target.value)}
        style={{ flex: 1, minWidth: 0, border: `1px solid ${T.border}`, borderRadius: 6, padding: '5px 8px', fontSize: 12, fontFamily: 'inherit', color: isNA ? T.textLight : T.text, background: isNA ? '#f8fafc' : '#fff', boxSizing: 'border-box' }}
      />
      <button
        type="button"
        onClick={() => onChange(isNA ? '' : 'NA')}
        title={isNA ? 'Pick a date' : 'No date applies'}
        aria-label={isNA ? `${label || 'Date'}: set a date` : `${label || 'Date'}: mark NA`}
        style={{ flexShrink: 0, background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 10, fontWeight: 700, color: T.primary, padding: '0 2px', whiteSpace: 'nowrap' }}
      >{isNA ? 'Set date' : 'NA'}</button>
    </div>
  )
}

export function Tabs({ tabs, active, onChange }) {
  return (
    <div className="tm-tabs" style={{ display: 'flex', borderBottom: `1px solid ${T.border}`, gap: 0, flexShrink: 0, overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
      {tabs.map(t => (
        <button key={t.id} onClick={() => onChange(t.id)} className="tm-tab"
          style={{ padding: '10px 18px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600, color: active === t.id ? T.primary : T.textMuted, borderBottom: `2px solid ${active === t.id ? T.primary : 'transparent'}`, transition: 'all 0.15s', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
          {t.label}
        </button>
      ))}
    </div>
  )
}

// Large decorative icons read better as duotone (a tinted body plus the outline) than as a
// hairline outline; this only applies to icons from our own set (they accept `weight`).
const duotone = (icon, size) => (isValidElement(icon) && typeof icon.type !== 'string' ? cloneElement(icon, { weight: 'duotone', ...(size ? { size } : {}) }) : icon)

// `note`: a small aside under the label, such as how many of the count are on hold.
export function StatCard({ label, value, icon, bg, trend, onClick, hint, note }) {
  const [hov, setHov] = useState(false)
  return (
    // height:100% so every card in a grid row matches the tallest, rather than
    // each shrink-wrapping its own label and leaving a ragged row edge.
    <div
      {...(onClick ? { role: 'button', tabIndex: 0, onClick, onKeyDown: activateOnKey(onClick), title: hint, onMouseEnter: () => setHov(true), onMouseLeave: () => setHov(false) } : {})}
      style={{ background: T.surface, borderRadius: 12, border: `1px solid ${onClick && hov ? T.primaryDeep : T.border}`, padding: '18px 20px', display: 'flex', alignItems: 'center', gap: 14, height: '100%', cursor: onClick ? 'pointer' : 'default', boxShadow: onClick && hov ? '0 2px 10px rgba(15,23,42,0.08)' : 'none', transition: 'border-color 0.12s, box-shadow 0.12s' }}>
      <div style={{ width: 46, height: 46, borderRadius: 12, background: bg || T.primaryLight, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, flexShrink: 0 }}>{duotone(icon, 24)}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 26, fontWeight: 800, color: T.text, lineHeight: 1.1, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
        {/* labels are short ("Active Buyers"); balance keeps a 2-word wrap from
            leaving one orphan word on line two */}
        <div style={{ fontSize: 12, color: T.textMuted, marginTop: 2, textWrap: 'balance' }}>{label}</div>
        {note && <div style={{ fontSize: 11, fontStyle: 'italic', color: T.textLight, marginTop: 1 }}>{note}</div>}
      </div>
      {trend != null && <div style={{ fontSize: 12, fontWeight: 700, color: trend >= 0 ? T.success : T.danger }}>{trend >= 0 ? '+' : ''}{trend}%</div>}
    </div>
  )
}

export function Alert({ type, children }) {
  const s = {
    info: { bg: T.infoBg, border: T.infoBorder, c: T.info, Icon: Info },
    success: { bg: T.successBg, border: T.successBorder, c: T.success, Icon: CheckCircle2 },
    warning: { bg: T.warningBg, border: T.warningBorder, c: T.warning, Icon: AlertTriangle },
    danger: { bg: T.dangerBg, border: T.dangerBorder, c: T.danger, Icon: AlertTriangle },
  }[type] || { bg: T.infoBg, border: T.infoBorder, c: T.info, Icon: Info }
  return (
    <div style={{ background: s.bg, border: `1px solid ${s.border}`, borderRadius: 10, padding: '10px 14px', fontSize: 13, color: s.c, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
      <s.Icon size={15} style={{ flexShrink: 0, marginTop: 1 }} /><div style={{ flex: 1, lineHeight: 1.5 }}>{children}</div>
    </div>
  )
}

// Build the file-related fields for an uploadDoc() payload from a FileUpload selection.
// Returns either { dataUrl, fileName, fileSize, mimeType } (inline file)
// or { externalUrl } (drive link). Callers spread this into their uploadDoc args.
export function fileUploadPayload(fileData) {
  if (!fileData) return {}
  if (fileData.externalUrl) return { externalUrl: fileData.externalUrl }
  return {
    dataUrl:  fileData.dataUrl,
    fileName: fileData.name,
    fileSize: fileData.size,
    mimeType: fileData.mimeType,
  }
}

// FileUpload supports two modes:
//   1. Inline file (≤10MB) — emits { name, size, mimeType, dataUrl }
//   2. External link (e.g. Zoho/GDrive share URL for files >10MB) — emits { externalUrl, name }
// The selected payload shape is passed back through onFile; callers forward it to uploadDoc().
//
// `mimeTypes`/`extensions`/`accept`/`label` let a caller widen what's
// accepted beyond the PDF/JPG/PNG default (e.g. Patterns wants .dxf, which
// has no registered MIME type at all — browsers report it as empty or
// application/octet-stream depending on OS, so it's matched by extension;
// Measurements wants Excel/CSV, which browsers DO type reliably). The
// backend's own allowlist (documents.js) is the real gate — this is just
// matching UI copy/validation to what it will actually accept.
export function FileUpload({ file, onFile, error, onError, mimeTypes, extensions, accept, label }) {
  const inputRef = useRef(null)
  const [drag, setDrag] = useState(false)
  const [mode, setMode] = useState('file') // 'file' | 'link'
  const [urlInput, setUrlInput] = useState('')
  const ALLOWED = mimeTypes || ['application/pdf', 'image/jpeg', 'image/png', 'image/jpg']
  const ALLOWED_EXT = extensions || ['.pdf', '.jpg', '.jpeg', '.png']
  const ACCEPT = accept || '.pdf,.jpg,.jpeg,.png'
  const LABEL = label || 'PDF, JPG, PNG'
  const MAX_MB = 10

  const process = f => {
    if (!f) return
    const nameLower = (f.name || '').toLowerCase()
    const extOk = ALLOWED_EXT.some(ext => nameLower.endsWith(ext))
    const mimeOk = !!f.type && ALLOWED.includes(f.type)
    if (!extOk && !mimeOk) { onError && onError(`Only ${LABEL} files are allowed.`); return }
    if (f.size > MAX_MB * 1024 * 1024) { onError && onError(`File exceeds ${MAX_MB}MB limit. Paste a drive link instead.`); return }
    onError && onError('')
    const reader = new FileReader()
    reader.onload = e => onFile({ name: f.name, size: f.size, mimeType: f.type, dataUrl: e.target.result })
    reader.readAsDataURL(f)
  }

  const submitLink = () => {
    const trimmed = urlInput.trim()
    if (!trimmed) { onError && onError('Please paste a drive link.'); return }
    if (trimmed.length > 2000) { onError && onError('Link is too long.'); return }
    let u
    try { u = new URL(trimmed) } catch { onError && onError('Invalid link - must be a valid URL.'); return }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      onError && onError('Link must start with http:// or https://')
      return
    }
    onError && onError('')
    // Derive a display name from the link's host (e.g. workdrive.zoho.com)
    onFile({ externalUrl: u.toString(), name: u.hostname })
    setUrlInput('')
  }

  const fmtSize = b => b > 1024 * 1024 ? (b / 1024 / 1024).toFixed(1) + 'MB' : (b / 1024).toFixed(0) + 'KB'
  const FileTypeIcon = t => t === 'application/pdf' ? FileText : (t && t.startsWith('image/')) ? ImageIcon : Paperclip

  // Selected state — either a file (file.dataUrl) or a link (file.externalUrl)
  if (file?.externalUrl) return (
    <div style={{ border: `2px solid ${T.successBorder}`, borderRadius: 10, padding: '14px 16px', background: T.successBg, display: 'flex', alignItems: 'center', gap: 12 }}>
      <div style={{ width: 40, height: 40, borderRadius: 10, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Link2 size={19} color={T.success} /></div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Drive link attached</div>
        <div style={{ fontSize: 11, color: T.textMuted, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.externalUrl}</div>
      </div>
      <button onClick={() => { onFile(null); onError && onError('') }} style={{ background: '#fff', border: `1px solid ${T.border}`, borderRadius: 8, cursor: 'pointer', padding: '4px 10px', fontSize: 12, color: T.danger, fontWeight: 600, fontFamily: 'inherit' }}>Remove</button>
    </div>
  )

  if (file?.dataUrl) {
    const Icon = FileTypeIcon(file.mimeType)
    return (
      <div style={{ border: `2px solid ${T.successBorder}`, borderRadius: 10, padding: '14px 16px', background: T.successBg, display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ width: 40, height: 40, borderRadius: 10, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Icon size={19} color={T.success} /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</div>
          {/* The file's own extension (XLSX), not its media type (VND.OPENXMLFORMATS-...), which ran off a phone screen. */}
          <div style={{ fontSize: 11, color: T.textMuted, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fmtSize(file.size)} · {(/\.([a-z0-9]{1,5})$/i.exec(file.name || '')?.[1] || file.mimeType?.split('/')[1] || 'file').toUpperCase()}</div>
        </div>
        <button onClick={() => { onFile(null); onError && onError('') }} style={{ background: '#fff', border: `1px solid ${T.border}`, borderRadius: 8, cursor: 'pointer', padding: '4px 10px', fontSize: 12, color: T.danger, fontWeight: 600, fontFamily: 'inherit' }}>Remove</button>
      </div>
    )
  }

  return (
    <div>
      {/* Mode toggle */}
      <div role="tablist" style={{ display: 'flex', gap: 2, background: '#f1f5f9', padding: 3, borderRadius: 9, marginBottom: 10, width: 'fit-content' }}>
        <button type="button" role="tab" aria-selected={mode === 'file'} onClick={() => { setMode('file'); onError && onError('') }}
          style={{ background: mode === 'file' ? '#fff' : 'transparent', border: 'none', cursor: 'pointer', padding: '5px 12px', borderRadius: 7, fontSize: 11, fontWeight: 700, color: mode === 'file' ? T.text : T.textMuted, fontFamily: 'inherit', boxShadow: mode === 'file' ? '0 1px 2px rgba(0,0,0,0.06)' : 'none', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Paperclip size={12} /> Upload file
        </button>
        <button type="button" role="tab" aria-selected={mode === 'link'} onClick={() => { setMode('link'); onError && onError('') }}
          style={{ background: mode === 'link' ? '#fff' : 'transparent', border: 'none', cursor: 'pointer', padding: '5px 12px', borderRadius: 7, fontSize: 11, fontWeight: 700, color: mode === 'link' ? T.text : T.textMuted, fontFamily: 'inherit', boxShadow: mode === 'link' ? '0 1px 2px rgba(0,0,0,0.06)' : 'none', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Link2 size={12} /> Paste link
        </button>
      </div>

      {mode === 'file' ? (
        <>
          <div onClick={() => inputRef.current?.click()} role="button" tabIndex={0} onKeyDown={activateOnKey(() => inputRef.current?.click())}
            onDragOver={e => { e.preventDefault(); setDrag(true) }}
            onDragLeave={() => setDrag(false)}
            onDrop={e => { e.preventDefault(); setDrag(false); process(e.dataTransfer.files[0]) }}
            style={{ border: `2px dashed ${drag ? T.primary : error ? T.danger : T.border}`, borderRadius: 10, padding: '28px', textAlign: 'center', cursor: 'pointer', background: drag ? T.primaryLight : '#fafbff', transition: 'all 0.15s' }}>
            <Upload size={26} color={drag ? T.primary : T.textLight} style={{ marginBottom: 8 }} />
            <div style={{ fontWeight: 600, color: drag ? T.primary : T.textMuted, marginBottom: 4 }}>Click to upload or drag & drop</div>
            <div style={{ fontSize: 12, color: T.textLight }}>{LABEL} · Max {MAX_MB}MB</div>
            <div style={{ fontSize: 11, color: T.textLight, marginTop: 6 }}>Larger file? Use <strong>Paste link</strong> above.</div>
          </div>
          <input ref={inputRef} type="file" accept={ACCEPT} style={{ display: 'none' }} onChange={e => process(e.target.files[0])} />
        </>
      ) : (
        <div style={{ border: `1px dashed ${error ? T.danger : T.border}`, borderRadius: 10, padding: '16px', background: '#fafbff' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>Drive Link</div>
          <input
            type="url"
            value={urlInput}
            onChange={e => { setUrlInput(e.target.value); onError && onError('') }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submitLink() } }}
            placeholder="https://workdrive.zoho.com/file/…"
            style={{ width: '100%', padding: '8px 10px', border: `1px solid ${T.border}`, borderRadius: 7, fontSize: 13, fontFamily: 'inherit', color: T.text, boxSizing: 'border-box' }}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10 }}>
            <div style={{ fontSize: 11, color: T.textLight }}>For files larger than 10MB, paste a share link (Zoho Drive, Google Drive, etc.)</div>
            <button type="button" onClick={submitLink} disabled={!urlInput.trim()}
              style={{ background: urlInput.trim() ? T.primary : '#cbd5e1', color: '#fff', border: 'none', borderRadius: 7, padding: '6px 14px', fontSize: 12, fontWeight: 700, cursor: urlInput.trim() ? 'pointer' : 'not-allowed', fontFamily: 'inherit', flexShrink: 0 }}>
              Attach link
            </button>
          </div>
        </div>
      )}
      {error && <div style={{ fontSize: 11, color: T.danger, marginTop: 6, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}><AlertTriangle size={11} /> {error}</div>}
    </div>
  )
}

// Small product-photo thumbnail with graceful fallback — used everywhere product
// info is displayed (buyer/admin/manufacturer). size="sm" = list-row (32px),
// size="lg" = detail-page header (96px). Missing url or broken image -> placeholder icon.
export function ProductThumb({ order, size = 'sm', onClick }) {
  const [broken, setBroken] = useState(false)
  const url = order?.imageDataUrl || order?.imageUrl
  // A replaced photo gets a fresh chance: `broken` used to stick after one bad image.
  useEffect(() => { setBroken(false) }, [url])
  const dim = size === 'lg' ? 112 : 48
  const showImg = url && !broken
  return (
    <div
      onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={activateOnKey(onClick)}
      title={onClick ? (showImg ? 'Change photo' : 'Add photo') : undefined}
      style={{ width: dim, height: dim, borderRadius: size === 'lg' ? 12 : 6, overflow: 'hidden', flexShrink: 0, background: '#f1f5f9', border: `1px solid ${T.border}`, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: onClick ? 'pointer' : undefined }}
    >
      {showImg ? (
        <img src={url} alt="" onError={() => setBroken(true)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      ) : (
        <ImageIcon size={size === 'lg' ? 32 : 20} color={T.textLight} />
      )}
    </div>
  )
}

const fmtShort = d => fmtDate(d)

// Inline edit form for a document — name, notes (stage-evidence text), and an
// optional file/link replacement. Shared by both DocCard layouts (stage evidence
// and regular doc) so editing behaves identically everywhere a document appears.
/** The label every measurement sheet carries: Customer Submission, Fit Approval or PP Approval. */
export function MeasurementLabelSelect({ value, onChange, label = 'What is this sheet? *', ...rest }) {
  return (
    <Select label={label} value={value || ''} onChange={e => onChange(e.target.value)} {...rest}>
      <option value="">Select a label</option>
      {MEASUREMENT_LABELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </Select>
  )
}

function DocEditModal({ doc, onClose, onSaved }) {
  const { updateDoc } = useApp()
  const toast = useToast()
  const isStageDoc = doc.stageIndex != null
  const [name, setName] = useState(doc.name || '')
  const [notes, setNotes] = useState(doc.notes || '')
  const [label, setLabel] = useState(doc.measurementLabel || '')
  const [replacing, setReplacing] = useState(false)
  const [newFile, setNewFile] = useState(null)
  const [fileErr, setFileErr] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')

  const currentFileLabel = doc.externalUrl ? `Link: ${doc.externalUrl}` : (doc.fileName || doc.name)

  const save = async () => {
    if (!name.trim()) { setErr('Document name is required.'); return }
    if (doc.type === 'measurements' && !label) { setErr('Choose what this measurement sheet is.'); return }
    setErr('')
    setSaving(true)
    try {
      const payload = { name: name.trim(), notes: isStageDoc ? (notes.trim() || null) : undefined }
      if (doc.type === 'measurements' && label !== (doc.measurementLabel || '')) payload.measurementLabel = label
      if (replacing && newFile) Object.assign(payload, fileUploadPayload(newFile))
      const updated = await updateDoc(doc.id, payload)
      toast('Document updated', 'success')
      onSaved?.(updated)
      onClose()
    } catch (e) {
      setErr(e?.message || 'Failed to update document')
    } finally { setSaving(false) }
  }

  return (
    <Modal title={isStageDoc ? 'Edit Evidence' : 'Edit Document'} subtitle={doc.name} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Input label="Document Name *" value={name} onChange={e => setName(e.target.value)} />
        {doc.type === 'measurements' && <MeasurementLabelSelect value={label} onChange={setLabel} />}
        {isStageDoc && (
          <Textarea label="Notes" value={notes} onChange={e => setNotes(e.target.value)} placeholder="SOP context, observations, or text-only stage evidence…" rows={3} />
        )}
        <div>
          <div style={{ fontSize: 11, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 5 }}>File</div>
          {!replacing ? (
            <FlexRow gap={8} style={{ alignItems: 'center' }}>
              <div style={{ flex: 1, fontSize: 12, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{currentFileLabel || '—'}</div>
              <Btn size="sm" variant="secondary" onClick={() => setReplacing(true)}>Replace</Btn>
            </FlexRow>
          ) : (
            <>
              <FileUpload {...fileUploadPropsFor(doc.type)} file={newFile} onFile={f => { setNewFile(f); setFileErr('') }} error={fileErr} onError={setFileErr} />
              <div style={{ fontSize: 11.5, color: T.textMuted, marginTop: 6 }}>The current file is kept, under Earlier versions on the document.</div>
              <div style={{ marginTop: 6 }}>
                <Btn size="sm" variant="ghost" onClick={() => { setReplacing(false); setNewFile(null); setFileErr('') }}>Cancel replace - keep current file</Btn>
              </div>
            </>
          )}
        </div>
        {err && <div style={{ fontSize: 12, color: T.danger, fontWeight: 500 }}><AlertTriangle size={12} style={{ verticalAlign: -2, marginRight: 4 }} /> {err}</div>}
        <FlexRow justify="flex-end" gap={8}>
          <Btn variant="secondary" onClick={onClose}>Cancel</Btn>
          <Btn disabled={saving || (replacing && !newFile)} onClick={save}>{saving ? 'Saving…' : 'Save Changes'}</Btn>
        </FlexRow>
      </div>
    </Modal>
  )
}

// Types the main lists have no label for, so a chip never shows a raw code like test_report.
const READABLE_DOC_TYPE = { test_report: 'Test report', lab_dip: 'Lab dip', measurements: 'Measurements', pattern: 'Pattern', floor_evidence: 'Evidence', dispatch_docs: 'Delivery document' }

// compact: for a list already grouped under its step heading, so the card drops the stage / order / manufacturer bar it would only repeat.
/**
 * A document opened on the screen by itself, without its card: the same viewer the cards use (PDF pages, pictures,
 * spreadsheets, sound), for places that open a known document with one tap. `download` false leaves the Download
 * button out, for a reader who only needs to look at it (the coordinator on the factory floor).
 */
// `extra`: controls shown in the header beside Download (the SOP's English / Hindi switch).
export function DocViewer({ doc, onGetData, onClose, download = true, extra = null }) {
  const [blob, setBlob] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // The file is fetched once per document. The caller's function is read through a ref: most callers pass a new one on
  // every render, and the page behind re-renders by itself (the ribbon poll, a notification), which used to reload the
  // file and throw the reader back to the first page.
  const getData = useRef(onGetData)
  getData.current = onGetData
  useEffect(() => {
    let dead = false; let made = null
    setBlob(null); setLoading(true); setError('')
    ;(async () => {
      try {
        const d = await getData.current(doc.id)
        const b = d?.dataUrl ? dataUrlToBlobUrl(d.dataUrl) : null
        if (dead) { b?.revoke(); return }
        if (!b) { setError('This file could not be opened.'); setLoading(false); return }
        made = b; setBlob(b)
      } catch (e) {
        if (!dead) { setError(e?.message || 'This file could not be opened.'); setLoading(false) }
      }
    })()
    return () => { dead = true; made?.revoke() }
  }, [doc.id])
  useEffect(() => {
    const h = e => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', h)
    return () => document.removeEventListener('keydown', h)
  }, [onClose])
  const save = () => {
    if (!blob) return
    const a = document.createElement('a')
    a.href = blob.url; a.download = doc.fileName || doc.name
    document.body.appendChild(a); a.click(); document.body.removeChild(a)
  }
  return (
    <div role="dialog" aria-modal="true" aria-label={doc.name} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.75)', zIndex: 2000, display: 'flex', flexDirection: 'column' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div style={{ minHeight: 52, background: '#0f172a', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 12px 0 16px', flexShrink: 0, gap: 12 }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{doc.name}</span>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0, alignItems: 'center' }}>
          {extra}
          {download && blob && (
            <button onClick={save} style={{ background: '#1e293b', border: '1px solid #334155', color: '#e2e8f0', borderRadius: 7, padding: '5px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Download size={14} /> Download
            </button>
          )}
          <button onClick={onClose} aria-label="Close" style={{ background: '#ef4444', border: 'none', color: '#fff', borderRadius: 9, width: 40, height: 40, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><X size={20} /></button>
        </div>
      </div>
      {loading && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, background: '#0f172a' }}>
          <div style={{ width: 40, height: 40, border: '3px solid #334155', borderTopColor: '#f97316', borderRadius: '50%', animation: 'tradio-spin 0.7s linear infinite' }} />
          <div style={{ fontSize: 13, fontWeight: 600, color: '#94a3b8' }}>Loading…</div>
        </div>
      )}
      {error && <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0f172a', color: '#fecaca', fontSize: 15, fontWeight: 600, padding: 24, textAlign: 'center' }}>{error}</div>}
      {blob && (
        <div style={{ flex: 1, minHeight: 0, display: loading ? 'none' : 'flex', flexDirection: 'column' }}>
          <DocBody blob={blob} doc={doc} onReady={() => setLoading(false)} />
        </div>
      )}
    </div>
  )
}

export function DocCard({ doc, users, onGetData, stageName: stageNameProp, compact = false }) {
  const { currentUser, deleteDoc, lockDoc, orders, getDocVersions } = useApp()
  const toast = useToast()
  const [showEdit, setShowEdit] = useState(false)
  // An earlier version is a record of what was there: it is viewed and downloaded, never edited or deleted on its own.
  const isEarlier = !!doc.versionOf
  const canManage = !isEarlier && !!currentUser && (currentUser.role === 'admin' || String(doc.uploadedBy) === String(currentUser.id))

  // Earlier versions: a document whose file was replaced keeps the old files. Any edit raises the version number (a rename
  // too), so the list is fetched on demand and may turn out empty.
  const [versions, setVersions] = useState(null)   // null while folded away
  const [loadingVersions, setLoadingVersions] = useState(false)
  const mayHaveVersions = !isEarlier && (doc.version || 1) > 1
  const toggleVersions = async e => {
    e?.stopPropagation?.()
    if (versions) { setVersions(null); return }
    setLoadingVersions(true)
    try { setVersions(await getDocVersions(doc.id)) }
    catch (err) { toast(err?.message || 'Could not load the earlier versions', 'error') }
    finally { setLoadingVersions(false) }
  }
  const versionsButton = mayHaveVersions && (
    <Btn size="sm" variant="ghost" disabled={loadingVersions} onClick={toggleVersions}>{versions ? 'Hide earlier versions' : loadingVersions ? 'Loading…' : 'Earlier versions'}</Btn>
  )
  const versionsList = versions && (
    <div style={{ margin: '-2px 0 10px 24px', paddingLeft: 12, borderLeft: `2px solid ${T.border}` }}>
      {versions.length === 0
        ? <div style={{ fontSize: 12, color: T.textMuted, padding: '4px 0 8px' }}>No earlier files. Only the document's details were edited.</div>
        : versions.map(v => <DocCard key={v.id} doc={v} users={users} onGetData={onGetData} compact />)}
    </div>
  )
  const earlierChip = isEarlier && (
    <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 10, background: '#f1f5f9', color: '#475569', border: `1px solid ${T.border}`, whiteSpace: 'nowrap' }}>
      Earlier version{doc.replacedAt ? `, replaced ${fmtDate(doc.replacedAt)}` : ''}
    </span>
  )

  // An in-page confirmation, not the browser's popup: embedded browsers and some settings swallow window.confirm,
  // which made the Delete button look dead.
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const handleDelete = e => { e.stopPropagation(); setConfirmDelete(true) }
  const doDelete = async () => {
    setDeleting(true)
    try {
      await deleteDoc(doc.id)
      toast('Document deleted', 'success')
    } catch (err) {
      toast(err?.message || 'Failed to delete document', 'error')
      setDeleting(false); setConfirmDelete(false)
    }
  }

  // A measurement sheet: its label, and whether it is the style's Locked Measurement. Only a master admin sets or clears the
  // lock; while it is set the sheet cannot be edited, replaced or deleted (the server refuses too).
  const isMeasurement = doc.type === 'measurements' && !isEarlier
  const isMaster = currentUser?.role === 'admin' && currentUser?.adminType === 'master'
  const [locking, setLocking] = useState(false)
  const toggleLock = async e => {
    e.stopPropagation()
    setLocking(true)
    try { await lockDoc(doc.id, !doc.locked); toast(doc.locked ? 'Measurement unlocked' : 'Locked Measurement set', 'success') }
    catch (err) { toast(err?.message || 'Could not change the lock', 'error') }
    finally { setLocking(false) }
  }
  const measurementChips = isMeasurement && (
    <>
      {doc.measurementLabel && <span style={{ fontSize: 10, fontWeight: 800, padding: '1px 8px', borderRadius: 10, background: '#e0f2fe', color: '#075985', border: '1px solid #7dd3fc', whiteSpace: 'nowrap' }}>{MEASUREMENT_LABEL_NAME[doc.measurementLabel] || doc.measurementLabel}</span>}
      {doc.locked && <span title="The style's Locked Measurement" style={{ fontSize: 10, fontWeight: 800, padding: '1px 8px', borderRadius: 10, background: '#dcfce7', color: '#166534', border: '1px solid #86efac', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Lock size={10} /> Locked Measurement</span>}
    </>
  )
  const lockButton = isMeasurement && isMaster && !!doc.orderId && (
    <Btn size="sm" variant="secondary" icon={<Lock size={12} />} disabled={locking || (!doc.locked && !doc.measurementLabel)} onClick={toggleLock}
      title={!doc.locked && !doc.measurementLabel ? 'Give the sheet a label first (Edit)' : undefined}>
      {locking ? '…' : doc.locked ? 'Unlock' : 'Lock measurement'}
    </Btn>
  )
  const manageButtons = (lockButton || canManage) && (
    <>
      {lockButton}
      {canManage && !doc.locked && (
        <>
          <Btn size="sm" variant="secondary" icon={<Pencil size={12} />} onClick={e => { e.stopPropagation(); setShowEdit(true) }}>Edit</Btn>
          <Btn size="sm" variant="danger" icon={<Trash2 size={12} />} onClick={handleDelete}>Delete</Btn>
        </>
      )}
      {canManage && doc.locked && <span title="A master admin has to unlock it before it can be edited, replaced or deleted" style={{ fontSize: 11, color: T.textMuted, fontWeight: 600 }}>Locked</span>}
    </>
  )
  const editModal = (
    <>
      {showEdit && <DocEditModal doc={doc} onClose={() => setShowEdit(false)} />}
      {confirmDelete && (
        <Modal title="Delete this document?" subtitle={doc.name} onClose={() => { if (!deleting) setConfirmDelete(false) }} size="sm">
          <div onClick={e => e.stopPropagation()}>
            <p style={{ fontSize: 13, color: T.textMuted, margin: '0 0 16px' }}>This removes the document from every list. It cannot be undone from here.</p>
            <FlexRow justify="flex-end" gap={8}>
              <Btn variant="secondary" disabled={deleting} onClick={() => setConfirmDelete(false)}>Cancel</Btn>
              <Btn variant="danger" disabled={deleting} icon={<Trash2 size={13} />} onClick={doDelete}>{deleting ? 'Deleting…' : 'Delete'}</Btn>
            </FlexRow>
          </div>
        </Modal>
      )}
    </>
  )

  // Prefer server-populated name; fall back to local user lookup for admin context
  const localUploader = users?.find(u => u.id === doc.uploadedBy)
  const uploaderName = doc.uploadedByName || localUploader?.name || null
  const uploaderRole = doc.uploadedByRole || localUploader?.role || null
  const uploaderCompany = doc.uploadedByCompany || localUploader?.company || null
  const uploaderTag = uploaderRole && uploaderCompany
    ? `${uploaderRole === 'manufacturer' ? 'Mfr' : uploaderRole === 'buyer' ? 'Buyer' : 'Admin'} · ${uploaderCompany}`
    : null
  const exp = isExpiringSoon(doc.expiryDate), expd = isExpired(doc.expiryDate)
  const DocIcon = DOC_ICONS[doc.type] || FileText
  const typLabel = DOC_TYPES.find(d => d.v === doc.type)?.l || STAGE_DOC_TYPES.find(d => d.v === doc.type)?.l || READABLE_DOC_TYPE[doc.type] || String(doc.type || '').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())
  const [fileData, setFileData] = useState(null)
  const [fetching, setFetching] = useState(false)
  const [viewerBlob, setViewerBlob] = useState(null) // { url, mimeType, revoke }
  const [viewerLoading, setViewerLoading] = useState(false)

  const closeViewer = () => {
    if (viewerBlob) { viewerBlob.revoke(); setViewerBlob(null) }
    setViewerLoading(false)
  }

  useEffect(() => {
    if (!viewerBlob) return
    const h = e => { if (e.key === 'Escape') closeViewer() }
    document.addEventListener('keydown', h)
    return () => document.removeEventListener('keydown', h)
  }, [viewerBlob])

  const fetchData = async () => {
    if (fileData) return fileData
    if (!onGetData) return null
    setFetching(true)
    try {
      const d = await onGetData(doc.id)
      setFileData(d)
      return d
    } finally {
      // Without this a failed fetch left the Download button disabled until the page reloaded.
      setFetching(false)
    }
  }

  // Release the open viewer's blob URL when the card goes away mid-view.
  const viewerBlobRef = useRef(null)
  viewerBlobRef.current = viewerBlob
  useEffect(() => () => { viewerBlobRef.current?.revoke() }, [])

  const openFile = async () => {
    // External link doc — open in new tab, no viewer modal
    if (doc.externalUrl) {
      window.open(doc.externalUrl, '_blank', 'noopener,noreferrer')
      return
    }
    try {
      setViewerLoading(true)
      const d = fileData || await fetchData()
      if (!d?.dataUrl) { setViewerLoading(false); alert('Document data not available'); return }
      const blob = dataUrlToBlobUrl(d.dataUrl)
      if (!blob) { setViewerLoading(false); alert('Invalid document data'); return }
      viewerBlob?.revoke() // a double click must not leak the first blob
      setViewerBlob(blob)
      // viewerLoading stays true until iframe onLoad fires
    } catch (err) {
      setViewerLoading(false)
      alert('Failed to load document: ' + (err?.message || 'Unknown error'))
    }
  }

  const download = async () => {
    let d
    try { d = fileData || await fetchData() }
    catch (err) { alert('Could not download the document: ' + (err?.message || 'Unknown error')); return }
    if (!d?.dataUrl) return
    // Use blob URL — base64 hrefs fail on large files in some browsers
    const blob = dataUrlToBlobUrl(d.dataUrl)
    if (!blob) return
    const a = document.createElement('a')
    a.href = blob.url
    a.download = doc.fileName || doc.name
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    // Revoke after a short delay so the download has time to start
    setTimeout(() => blob.revoke(), 1000)
  }

  const hasExternal = !!doc.externalUrl
  const hasFile = hasExternal || doc.fileName || fileData?.dataUrl
  const isStageDoc = doc.stageIndex != null
  // The step's real name from the order's own plan; the standard 13-step list is never a fallback (it mislabels other plans).
  const stageName = isStageDoc ? (stageNameProp || stageNameForDoc(orders, doc) || `Stage ${doc.stageIndex + 1}`) : null
  const mfr = doc.mfrId ? users?.find(u => String(u.id) === String(doc.mfrId)) : null
  // Inside a folder (compact) the card takes the folder's deeper colour, drops what the folder already says, and puts its
  // buttons on their own row so a narrow column never squeezes the name down to "Invoice NBCB-000…".
  const tone = !compact ? null
    : PO_INVOICE_DOC_TYPES.includes(doc.type) ? { accent: '#ea580c', title: '#7c2d12', bg: '#ffedd5', fg: '#9a3412', bd: '#fdba74', tile: '#fff1e0' }
    : doc.type === 'dispatch_docs' ? { accent: '#2563eb', title: '#1e3a8a', bg: '#dbeafe', fg: '#1e3a8a', bd: '#93c5fd', tile: '#e8f0ff' }
    : { accent: '#475569', title: '#0f172a', bg: '#e2e8f0', fg: '#1e293b', bd: '#cbd5e1', tile: '#f1f5f9' }
  const metaColor = compact ? '#334155' : T.textLight
  const actionRow = compact ? { flex: '1 1 100%', paddingLeft: 46, flexWrap: 'wrap' } : { flexShrink: 0 }

  // ── Inline document viewer modal ──
  const viewer = (viewerBlob || viewerLoading) && (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.75)', zIndex: 2000, display: 'flex', flexDirection: 'column' }}
      onClick={e => e.target === e.currentTarget && closeViewer()}>
      {/* Toolbar */}
      <div style={{ height: 48, background: '#0f172a', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 16px', flexShrink: 0, gap: 12 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{doc.name}</span>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          {viewerBlob && (
            <button onClick={download}
              style={{ background: '#1e293b', border: '1px solid #334155', color: '#e2e8f0', borderRadius: 7, padding: '5px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Download size={14} /> Download
            </button>
          )}
          <button onClick={closeViewer}
            style={{ background: '#ef4444', border: 'none', color: '#fff', borderRadius: 7, width: 32, height: 32, fontSize: 18, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'inherit' }} aria-label="Close"><X size={16} /></button>
        </div>
      </div>
      {/* Loading overlay */}
      {viewerLoading && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, background: '#0f172a' }}>
          <div style={{ width: 40, height: 40, border: '3px solid #334155', borderTopColor: '#f97316', borderRadius: '50%', animation: 'tradio-spin 0.7s linear infinite' }} />
          <div style={{ fontSize: 13, fontWeight: 600, color: '#94a3b8' }}>Loading document…</div>
        </div>
      )}
      {/* Content — rendered behind loading overlay, becomes visible on load */}
      {viewerBlob && (
        <div style={{ flex: 1, minHeight: 0, display: viewerLoading ? 'none' : 'flex', flexDirection: 'column' }}>
          <DocBody blob={viewerBlob} doc={doc} onReady={() => setViewerLoading(false)} />
        </div>
      )}
    </div>
  )

  // ── Stage evidence doc — distinct compartmentalised layout ──
  if (isStageDoc) {
    const hasNotes = !!doc.notes
    return (
      <>
        {viewer}
        {editModal}
        <div style={{ background: T.surface, borderRadius: 10, border: `1px solid ${T.border}`, ...(tone ? { borderLeft: `4px solid ${tone.accent}` } : {}), marginBottom: 8, overflow: 'hidden' }}>
          {!compact && (<>
          {/* Stage header bar */}
          <div style={{ background: '#f0f7ff', borderBottom: `1px solid #dbeafe`, padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 10, fontWeight: 800, background: '#1d4ed8', color: '#fff', padding: '2px 8px', borderRadius: 6, letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>
              Stage {doc.stageIndex + 1} - {stageName}
            </span>
            {doc.orderId && <span style={{ fontSize: 11, color: T.primary, fontWeight: 700, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Package size={11} /> {doc.orderId}</span>}
            {!doc.orderId && doc.masterOrderId && <span title="Attached to the whole master order" style={{ fontSize: 11, color: T.primary, fontWeight: 700, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Folder size={11} /> {doc.masterOrderId}</span>}
            {mfr && <span style={{ fontSize: 11, color: T.textMuted, fontWeight: 600, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Factory size={11} /> {mfr.company}</span>}
          </div>
          </>)}
          {/* Doc body */}
          <div className="doc-body" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: compact ? 'wrap' : 'nowrap' }}>
            <div style={{ width: 34, height: 34, borderRadius: T.radius.sm, background: tone ? tone.tile : '#eff6ff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              {hasNotes && !hasFile ? <StickyNote size={16} color={tone ? tone.fg : '#1d4ed8'} /> : <DocIcon size={16} color={tone ? tone.fg : '#1d4ed8'} />}
            </div>
            <div style={{ flex: compact ? '1 1 160px' : 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: tone ? tone.title : T.text, ...(compact ? { wordBreak: 'break-word' } : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }) }}>{doc.name}</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
                <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 10, background: tone ? tone.bg : '#eff6ff', color: tone ? tone.fg : '#1d4ed8', border: `1px solid ${tone ? tone.bd : '#bfdbfe'}`, whiteSpace: 'nowrap' }}>{typLabel}</span>
                {earlierChip}
                <span style={{ fontSize: 11, color: metaColor, fontWeight: compact ? 600 : 400, whiteSpace: 'nowrap' }}>{fmtShort(doc.issueDate || doc.uploadedAt)}</span>
                {uploaderName && (
                  <span style={{ fontSize: 11, color: metaColor, fontWeight: compact ? 600 : 400 }}>
                    · {uploaderName}
                    {uploaderTag && <span style={{ marginLeft: 5, fontSize: 10, fontWeight: 700, color: T.textMuted, background: '#f1f5f9', border: `1px solid ${T.border}`, padding: '1px 6px', borderRadius: 6 }}>{uploaderTag}</span>}
                  </span>
                )}
              </div>
            </div>
            <div className="doc-actions" style={{ display: 'flex', gap: 6, alignItems: 'center', ...actionRow }}>
              {hasFile ? (
                <>
                  <Btn size="sm" variant="secondary" onClick={openFile} disabled={fetching} icon={hasExternal ? <Link2 size={13} /> : <Eye size={13} />}>{hasExternal ? 'Open Link' : 'View'}</Btn>
                  {!hasExternal && <Btn size="sm" variant="secondary" onClick={download} disabled={fetching} icon={<Download size={13} />}>Download</Btn>}
                </>
              ) : hasNotes ? (
                <span style={{ fontSize: 10, fontWeight: 800, color: '#1d4ed8', background: '#dbeafe', padding: '3px 8px', borderRadius: 10, letterSpacing: '0.04em' }}>TEXT</span>
              ) : (
                <span style={{ fontSize: 11, color: T.textLight, fontStyle: 'italic' }}>Seed data</span>
              )}
              {versionsButton}
              {manageButtons}
            </div>
          </div>
          {/* Notes block — visible inline for SOP-managed text evidence */}
          {hasNotes && (
            <div style={{ padding: '8px 14px 12px', borderTop: `1px dashed ${T.border}`, background: '#fafbfc' }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>Notes</div>
              <div style={{ fontSize: 12, color: T.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{doc.notes}</div>
            </div>
          )}
        </div>
        {versionsList}
      </>
    )
  }

  // ── Regular doc ──
  return (
    <>
      {viewer}
      {editModal}
      <div style={{ background: T.surface, borderRadius: 10, border: `1px solid ${exp || expd ? T.warningBorder : T.border}`, ...(tone ? { borderLeft: `4px solid ${tone.accent}` } : {}), padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
        <div style={{ width: 38, height: 38, borderRadius: T.radius.sm, background: tone ? tone.tile : T.primaryLight, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><DocIcon size={17} color={tone ? tone.fg : T.primaryDark} /></div>
        <div style={{ flex: compact ? '1 1 160px' : 1, minWidth: 0 }}>
          <div onClick={hasFile ? openFile : undefined} role={hasFile ? 'button' : undefined} tabIndex={hasFile ? 0 : undefined} onKeyDown={hasFile ? activateOnKey(openFile) : undefined} style={{ fontSize: 13, fontWeight: 700, color: tone ? tone.title : (hasFile ? T.primary : T.text), ...(compact ? { wordBreak: 'break-word' } : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }), cursor: hasFile ? 'pointer' : 'default', display: 'flex', alignItems: 'center', gap: 5 }} title={hasFile ? (hasExternal ? 'Click to open link' : 'Click to view') : undefined}>{doc.name}{hasExternal && <Link2 size={11} style={{ opacity: 0.7, flexShrink: 0 }} />}</div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center', marginTop: 5 }}>
            <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 10, background: tone ? tone.bg : '#f1f5f9', color: tone ? tone.fg : T.textMuted, border: `1px solid ${tone ? tone.bd : T.border}`, whiteSpace: 'nowrap' }}>{typLabel}</span>
            {earlierChip}
            {measurementChips}
            {!compact && doc.orderId && <span style={{ fontSize: 11, color: T.primary, fontWeight: 600, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Package size={11} /> {doc.orderId}</span>}
            {!compact && !doc.orderId && doc.masterOrderId && <span title="Attached to the whole master order" style={{ fontSize: 11, color: T.primary, fontWeight: 600, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Folder size={11} /> {doc.masterOrderId}</span>}
            {!compact && mfr && <span style={{ fontSize: 11, color: T.textMuted, fontWeight: 600, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Factory size={11} /> {mfr.company}</span>}
            <span style={{ fontSize: 11, color: metaColor, fontWeight: compact ? 600 : 400, whiteSpace: 'nowrap' }}>{fmtShort(doc.issueDate || doc.uploadedAt)}</span>
            {uploaderName && (
              <span style={{ fontSize: 11, color: metaColor, fontWeight: compact ? 600 : 400 }}>
                · {uploaderName}
                {uploaderTag && <span style={{ marginLeft: 5, fontSize: 10, fontWeight: 700, color: T.textMuted, background: '#f1f5f9', border: `1px solid ${T.border}`, padding: '1px 6px', borderRadius: 6 }}>{uploaderTag}</span>}
              </span>
            )}
          </div>
        </div>
        {doc.expiryDate && (
          <div style={{ textAlign: 'right', flexShrink: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: expd ? T.danger : exp ? T.warning : T.success, display: 'flex', alignItems: 'center', gap: 3, justifyContent: 'flex-end' }}>
              {expd || exp ? <AlertTriangle size={11} /> : <CheckCircle2 size={11} />}
              {expd ? 'Expired' : exp ? 'Expiring' : 'Valid'}
            </div>
            <div style={{ fontSize: 10, color: T.textLight }}>Exp: {fmtShort(doc.expiryDate)}</div>
          </div>
        )}
        <div className="doc-actions" style={{ display: 'flex', gap: 6, alignItems: 'center', ...actionRow }}>
          {hasFile ? (
            <>
              <Btn size="sm" variant="secondary" onClick={openFile} disabled={fetching} icon={hasExternal ? <Link2 size={13} /> : <Eye size={13} />}>{hasExternal ? 'Open Link' : 'View'}</Btn>
              {!hasExternal && <Btn size="sm" variant="secondary" onClick={download} disabled={fetching} icon={<Download size={13} />}>Download</Btn>}
            </>
          ) : (
            <span style={{ fontSize: 11, color: T.textLight, fontStyle: 'italic' }}>Seed data</span>
          )}
          {versionsButton}
          {manageButtons}
        </div>
      </div>
      {versionsList}
    </>
  )
}

export function MfrProfileLink({ mfrId, mfrName, docs, onGetData }) {
  const profileDoc = docs?.find(d =>
    d.type === 'mfr_profile' &&
    String(d.mfrId) === String(mfrId) &&
    d.isActive !== false &&
    (d.fileName || d.externalUrl)
  )
  const [viewerBlob, setViewerBlob] = useState(null)
  const [viewerLoading, setViewerLoading] = useState(false)

  const closeViewer = () => { if (viewerBlob) { viewerBlob.revoke(); setViewerBlob(null) }; setViewerLoading(false) }

  useEffect(() => {
    if (!viewerBlob && !viewerLoading) return
    const h = e => { if (e.key === 'Escape') closeViewer() }
    document.addEventListener('keydown', h)
    return () => document.removeEventListener('keydown', h)
  }, [viewerBlob, viewerLoading])

  const openProfile = async () => {
    if (!profileDoc) return
    if (profileDoc.externalUrl) {
      window.open(profileDoc.externalUrl, '_blank', 'noopener,noreferrer')
      return
    }
    if (!onGetData) return
    try {
      setViewerLoading(true)
      setViewerBlob(null)
      const d = await onGetData(profileDoc.id)
      if (!d?.dataUrl) { setViewerLoading(false); return }
      const blob = dataUrlToBlobUrl(d.dataUrl)
      if (!blob) { setViewerLoading(false); return }
      setViewerBlob(blob)
    } catch { setViewerLoading(false) }
  }

  if (!profileDoc) return <span>{mfrName || '—'}</span>

  return (
    <>
      {(viewerBlob || viewerLoading) && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.75)', zIndex: 2000, display: 'flex', flexDirection: 'column' }}
          onClick={e => e.target === e.currentTarget && closeViewer()}>
          <div style={{ height: 48, background: '#0f172a', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 16px', flexShrink: 0, gap: 12 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0' }}>{mfrName} - Manufacturer Profile</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {viewerBlob && (
                <button onClick={() => { const a = document.createElement('a'); a.href = viewerBlob.url; a.download = `${mfrName}_profile`; a.click() }}
                  style={{ background: '#1e293b', border: '1px solid #334155', color: '#e2e8f0', borderRadius: 7, padding: '0 12px', height: 32, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>⬇ Download</button>
              )}
              <button onClick={closeViewer}
                style={{ background: '#ef4444', border: 'none', color: '#fff', borderRadius: 7, width: 32, height: 32, fontSize: 18, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'inherit' }} aria-label="Close"><X size={16} /></button>
            </div>
          </div>
          {viewerLoading && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, background: '#0f172a' }}>
              <div style={{ width: 40, height: 40, border: '3px solid #334155', borderTopColor: '#f97316', borderRadius: '50%', animation: 'tradio-spin 0.7s linear infinite' }} />
              <div style={{ fontSize: 13, fontWeight: 600, color: '#94a3b8' }}>Loading document…</div>
            </div>
          )}
          {viewerBlob && (
            viewerBlob.mimeType.startsWith('image/') ? (
              <div style={{ flex: 1, overflow: 'auto', display: viewerLoading ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
                <img src={viewerBlob.url} alt={`${mfrName} profile`}
                  onLoad={() => setViewerLoading(false)}
                  style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 4 }} />
              </div>
            ) : (
              <div style={{ flex: 1, overflow: 'hidden', display: viewerLoading ? 'none' : 'flex', minHeight: 0 }}>
                <PdfPageViewer bytes={viewerBlob.bytes} onReady={() => setViewerLoading(false)} />
              </div>
            )
          )}
        </div>
      )}
      <button onClick={openProfile} title="View manufacturer profile"
        style={{ background: 'none', border: 'none', padding: 0, margin: 0, color: T.primary, cursor: 'pointer', fontFamily: 'inherit', fontSize: 'inherit', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        {mfrName || '—'}
        <span style={{ fontSize: '0.8em', opacity: 0.7 }}>🏭</span>
      </button>
    </>
  )
}

export function StatusTimeline({ status }) {
  const idx = STATUS_FLOW.indexOf(status)
  return (
    <div style={{ overflowX: 'auto', paddingBottom: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', minWidth: 'max-content' }}>
        {STATUS_FLOW.map((s, i) => {
          const done = i < idx, cur = i === idx
          return (
            <span key={s} style={{ display: 'contents' }}>
              <div title={s} style={{ width: 26, height: 26, borderRadius: '50%', background: cur ? T.primary : done ? T.success : '#f1f5f9', border: cur ? `2px solid ${T.primaryDark}` : done ? `2px solid ${T.successBorder}` : 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 800, color: (done || cur) ? '#fff' : T.textLight, flexShrink: 0, transition: 'all 0.2s' }}>
                {done ? <Check size={13} strokeWidth={3} /> : i + 1}
              </div>
              {i < STATUS_FLOW.length - 1 && <div style={{ width: 30, height: 2, background: i < idx ? T.success : T.border, transition: 'background 0.2s' }} />}
            </span>
          )
        })}
      </div>
      <div style={{ display: 'flex', minWidth: 'max-content', marginTop: 4 }}>
        {STATUS_FLOW.map(s => (
          <div key={s} style={{ width: 56, fontSize: 8, color: T.textLight, textAlign: 'center', flexShrink: 0, lineHeight: 1.4, fontWeight: 500 }}>{s.split(' ').slice(0, 2).join(' ')}</div>
        ))}
      </div>
    </div>
  )
}

// 10-stage timeline driven by actual stage progress data
export function StageTimeline({ stages = [] }) {
  return (
    <div style={{ overflowX: 'auto', paddingBottom: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', minWidth: 'max-content' }}>
        {stages.map((s, i) => {
          const done   = s.totalUnits > 0 && s.unitsDone >= s.totalUnits
          const active = !done && s.unitsDone > 0
          const bg     = done ? T.success : active ? T.primary : '#f1f5f9'
          const border = done ? `2px solid ${T.successBorder}` : active ? `2px solid ${T.primaryDark}` : 'none'
          const color  = done || active ? '#fff' : T.textLight
          return (
            <span key={i} style={{ display: 'contents' }}>
              <div title={s.name} style={{ width: 26, height: 26, borderRadius: '50%', background: bg, border, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 800, color, flexShrink: 0, transition: 'all 0.2s' }}>
                {done ? <Check size={13} strokeWidth={3} /> : i + 1}
              </div>
              {i < stages.length - 1 && (
                <div style={{ width: 24, height: 2, background: done ? T.success : T.border, transition: 'background 0.2s' }} />
              )}
            </span>
          )
        })}
      </div>
      <div style={{ display: 'flex', minWidth: 'max-content', marginTop: 5 }}>
        {stages.map((s, i) => (
          <div key={i} style={{ width: 50, fontSize: 8, color: T.textLight, textAlign: 'center', flexShrink: 0, lineHeight: 1.4, fontWeight: 500 }}>
            {s.name.split(' ').slice(0, 2).join('\n')}
          </div>
        ))}
      </div>
    </div>
  )
}

export function PageHeader({ title, subtitle, action }) {
  return (
    <div className="page-header">
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 800, color: T.text, margin: 0, letterSpacing: '-0.02em' }}>{title}</h1>
        {subtitle && <p style={{ fontSize: 13, color: T.textMuted, marginTop: 5 }}>{subtitle}</p>}
      </div>
      {action}
    </div>
  )
}

// `compact` is for an empty state nested inside a section that is only one part
// of a larger page — a dashboard widget, a panel, a tab body. At full size the
// block reserves too much room to say nothing is wrong, which on a dashboard
// crowds out content that IS actionable. Full size stays the default for a
// whole-page empty state, where the extra room reads as intentional.
export function EmptyState({ icon, title, desc, compact }) {
  const dim = compact
    ? { pad: '22px 20px', iconFs: 26, titleFs: 13.5, bodyFs: 12.5 }
    : { pad: '48px 24px', iconFs: 36, titleFs: 15, bodyFs: 13 }
  return (
    <div style={{ textAlign: 'center', padding: dim.pad, color: T.textLight }}>
      <div style={{ fontSize: dim.iconFs, marginBottom: 12 }}>{duotone(icon, compact ? 28 : 38)}</div>
      <div style={{ fontSize: dim.titleFs, fontWeight: 700, color: T.textMuted, marginBottom: 6 }}>{title}</div>
      <div style={{ fontSize: dim.bodyFs }}>{desc}</div>
    </div>
  )
}

// ── Ribbon Banner ────────────────────────────────────────────────────────────
// Shown below the header when there are active alerts.
// type: 'urgent' | 'warning' | 'info'
export function RibbonBanner({ ribbons = [] }) {
  const [dismissed, setDismissed] = useState(new Set())
  const visible = ribbons.filter(r => !dismissed.has(r.id))
  if (!visible.length) return null

  const styles = {
    urgent:  { bg: '#fff1f2', border: '#fecdd3', text: '#9f1239', dot: '#f43f5e' },
    warning: { bg: '#fffbeb', border: '#fde68a', text: '#92400e', dot: '#f59e0b' },
    info:    { bg: '#eff6ff', border: '#bfdbfe', text: '#1e40af', dot: '#3b82f6' },
  }

  return (
    <div style={{ flexShrink: 0 }}>
      {visible.map(r => {
        const s = styles[r.type] || styles.info
        return (
          <div key={r.id} style={{ background: s.bg, borderBottom: `1px solid ${s.border}`, padding: '8px 24px', display: 'flex', alignItems: 'center', gap: 10, minHeight: 36 }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: s.dot, flexShrink: 0 }} />
            <span style={{ flex: 1, fontSize: 12, fontWeight: 600, color: s.text, lineHeight: 1.4 }}>{r.msg}</span>
            <button onClick={() => setDismissed(p => new Set([...p, r.id]))}
              style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, color: s.text, opacity: 0.45, padding: '0 2px', lineHeight: 1, fontFamily: 'inherit' }} aria-label="Close"><X size={14} /></button>
          </div>
        )
      })}
    </div>
  )
}

// Mono carries order ids, quantities and dates. Two defaults matter:
// nowrap, because an id like ZAR-TPR-XX-SS26-001 otherwise breaks at every
// hyphen and stacks four lines deep in a narrow column (the table already
// scrolls horizontally, so there is nothing to gain by wrapping); and
// tabular-nums so quantities stay column-aligned down a list.
export function Mono({ children, style: s }) {
  return <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, color: T.primaryDeep, fontWeight: 500, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', ...s }}>{children}</span>
}

// Column count lives in index.css's .grid-responsive-* rules, NOT inline —
// an inline grid-template-columns outranks every media query, which silently
// froze every Grid at its desktop column count at all widths. Only a cols
// value with no matching class falls back to an inline template.
export function Grid({ cols, gap = 14, children, style: s }) {
  const cls = cols >= 5 ? 'grid-responsive-5' : cols === 4 ? 'grid-responsive-4'
    : cols === 3 ? 'grid-responsive-3' : cols === 2 ? 'grid-responsive-2' : ''
  const fallback = cls ? null : `repeat(${cols},minmax(0,1fr))`
  return <div className={cls} style={{ display: 'grid', ...(fallback && { gridTemplateColumns: fallback }), gap, ...s }}>{children}</div>
}

export function FlexRow({ children, gap = 10, align = 'center', justify = 'flex-start', style: s, onClick, className }) {
  return (
    <div className={className} onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={activateOnKey(onClick)}
      style={{ display: 'flex', alignItems: align, justifyContent: justify, gap, cursor: onClick ? 'pointer' : undefined, ...s }}>
      {children}
    </div>
  )
}

export function Divider({ mt = 12, mb = 12 }) {
  return <div style={{ height: 1, background: T.border, margin: `${mt}px 0 ${mb}px` }} />
}

// Groups docs by stage — separates non-stage docs from stage evidence docs
// stageDocs: all docs for this order/mfr
// stages: optional array of stage objects (for progress context)
// mfrLabel: optional string to disambiguate multi-mfr orders
export function StageDocGroup({ docs = [], stages = [], users, onGetData, mfrLabel }) {
  const [collapsed, setCollapsed] = useState({})
  const toggle = i => setCollapsed(p => ({ ...p, [i]: !p[i] }))

  const nonStageDocs = docs.filter(d => d.stageIndex == null)
  const stageDocs    = docs.filter(d => d.stageIndex != null)

  // Group stage docs by stageIndex
  const byStage = stageDocs.reduce((acc, d) => {
    const idx = d.stageIndex
    if (!acc[idx]) acc[idx] = []
    acc[idx].push(d)
    return acc
  }, {})

  const stageIndices = Object.keys(byStage).map(Number).sort((a, b) => a - b)

  const stageStatus = (idx) => {
    const s = stages[idx]
    if (!s) return null
    const pct = s.totalUnits > 0 ? Math.round((s.unitsDone / s.totalUnits) * 100) : 0
    return { pct, done: pct >= 100, active: pct > 0 && pct < 100 }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>

      {/* Non-stage order documents */}
      {nonStageDocs.length > 0 && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
            <span style={{ fontSize: 10, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.09em' }}>Order Documents</span>
            <span style={{ fontSize: 10, fontWeight: 700, color: T.textMuted, background: '#f1f5f9', border: `1px solid ${T.border}`, borderRadius: 10, padding: '0 7px', lineHeight: '18px' }}>{nonStageDocs.length}</span>
            <div style={{ flex: 1, height: 1, background: T.border }} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
            {nonStageDocs.map(d => <DocCard key={d.id} doc={d} users={users} onGetData={onGetData} />)}
          </div>
        </div>
      )}

      {/* Stage evidence sections */}
      {stageIndices.length > 0 && (
        <div>
          {/* Section header */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <span style={{ fontSize: 10, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.09em' }}>Stage Evidence</span>
            <span style={{ fontSize: 10, fontWeight: 700, color: '#1d4ed8', background: '#dbeafe', border: '1px solid #bfdbfe', borderRadius: 10, padding: '0 7px', lineHeight: '18px' }}>{stageDocs.length} docs · {stageIndices.length} stages</span>
            <div style={{ flex: 1, height: 1, background: T.border }} />
            {mfrLabel && <span style={{ fontSize: 10, fontWeight: 700, color: T.textMuted, whiteSpace: 'nowrap' }}>🏭 {mfrLabel}</span>}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {stageIndices.map(idx => {
              const docsForStage = byStage[idx]
              const name = stages[idx]?.name || DEFAULT_STAGE_NAMES[idx] || `Stage ${idx + 1}`
              const st = stageStatus(idx)
              const isOpen = !collapsed[idx]

              return (
                <div key={idx} style={{ border: `1px solid ${T.border}`, borderRadius: 10, overflow: 'hidden' }}>
                  {/* Stage accordion header */}
                  <button
                    onClick={() => toggle(idx)}
                    style={{
                      width: '100%', border: 'none', cursor: 'pointer',
                      padding: '10px 14px', fontFamily: 'inherit',
                      display: 'flex', alignItems: 'center', gap: 10,
                      background: st?.done ? '#f0fdf4' : '#f0f7ff',
                    }}
                  >
                    {/* Stage number badge */}
                    <span style={{
                      width: 24, height: 24, borderRadius: '50%', flexShrink: 0,
                      background: st?.done ? T.success : st?.active ? T.primary : '#94a3b8',
                      color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 10, fontWeight: 800,
                    }}>
                      {st?.done ? <Check size={13} strokeWidth={3} /> : idx + 1}
                    </span>

                    <span style={{ fontSize: 13, fontWeight: 700, color: T.text, flex: 1, textAlign: 'left' }}>{name}</span>

                    {/* Progress pill */}
                    {st && (
                      <span style={{
                        fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 10,
                        background: st.done ? T.successBg : st.active ? T.primaryLight : '#f1f5f9',
                        color: st.done ? T.success : st.active ? T.primary : T.textMuted,
                        border: `1px solid ${st.done ? T.successBorder : st.active ? '#fed7aa' : T.border}`,
                        whiteSpace: 'nowrap',
                      }}>{st.pct}%</span>
                    )}

                    {/* Doc count */}
                    <span style={{ fontSize: 10, fontWeight: 700, color: '#1d4ed8', background: '#dbeafe', border: '1px solid #bfdbfe', borderRadius: 10, padding: '1px 7px', whiteSpace: 'nowrap' }}>
                      {docsForStage.length} doc{docsForStage.length !== 1 ? 's' : ''}
                    </span>

                    {/* Chevron */}
                    <span style={{ fontSize: 12, color: T.textMuted, transition: 'transform 0.2s', transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)', flexShrink: 0 }}>›</span>
                  </button>

                  {/* Docs list */}
                  {isOpen && (
                    <div style={{ padding: '10px 12px', borderTop: `1px solid ${T.border}`, background: T.surface, display: 'flex', flexDirection: 'column', gap: 0 }}>
                      {docsForStage.map(d => <DocCard key={d.id} doc={d} users={users} onGetData={onGetData} stageName={name} />)}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {nonStageDocs.length === 0 && stageDocs.length === 0 && null}
    </div>
  )
}

export function SectionLabel({ children }) {
  return <div style={{ fontSize: 10, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 10 }}>{children}</div>
}

export function LoadingScreen({ message = 'Loading data…' }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '80px 24px', minHeight: 300 }}>
      <div style={{ width: 40, height: 40, border: `3px solid ${T.border}`, borderTopColor: T.primary, borderRadius: '50%', animation: 'tradio-spin 0.7s linear infinite', marginBottom: 16 }} />
      <div style={{ fontSize: 14, fontWeight: 600, color: T.textMuted }}>{message}</div>
      <style>{`@keyframes tradio-spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  )
}

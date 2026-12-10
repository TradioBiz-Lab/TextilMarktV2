import { useEffect, useRef, useState } from 'react'
import { FileText, Upload } from '../icons.jsx'
import { T } from '../constants.js'
import { capsFor } from '../caps.js'
import { useApp } from '../context.jsx'
import { langOf } from '../coordinatorText.js'
import { sopsApi } from '../api.js'
import { Btn, DocViewer, useToast } from './ui.jsx'

const MAX_BYTES = 8 * 1024 * 1024
const asDataUrl = file => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error('Could not read the file')); r.readAsDataURL(file) })

// English / Hindi, in the viewer's dark header. Shown only when the SOP has a Hindi copy.
function LangSwitch({ lang, onChange }) {
  const pill = on => ({ border: 'none', borderRadius: 7, padding: '6px 12px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: on ? '#f97316' : 'transparent', color: on ? '#fff' : '#cbd5e1' })
  return (
    <div role="group" aria-label="Language" style={{ display: 'inline-flex', background: '#1e293b', border: '1px solid #334155', borderRadius: 9, padding: 2 }}>
      <button type="button" aria-pressed={lang === 'en'} onClick={() => onChange('en')} style={pill(lang === 'en')}>English</button>
      <button type="button" aria-pressed={lang === 'hi'} onClick={() => onChange('hi')} style={pill(lang === 'hi')}>हिंदी</button>
    </div>
  )
}

// The customer's SOP for the style on screen: a link that opens the PDF in a window, no download needed. Shown to
// Tradio, the factory making the style, its coordinator and the customer itself (the server decides). When there is a
// Hindi copy the window has an English / Hindi switch; a coordinator who reads Hindi starts on it. A Tradio admin also
// adds or replaces the file, and its Hindi copy, here. `big` is the coordinator's large button; `label` its wording.
export function SopLink({ order, big = false, label = '' }) {
  const { currentUser } = useApp()
  const caps = capsFor(currentUser)
  const toast = useToast()
  const [sop, setSop] = useState(null)   // null until known; { exists: false } when there is none or it is not his to see
  const [open, setOpen] = useState(false)
  const [lang, setLang] = useState('en')
  const [busy, setBusy] = useState('')
  const pick = useRef(null)
  const pickHindi = useRef(null)

  useEffect(() => {
    let live = true
    setSop(null)
    sopsApi.get(order.id).then(s => { if (live) setSop(s) }).catch(() => { if (live) setSop({ exists: false }) })
    return () => { live = false }
  }, [order.id])

  if (!sop) return null
  const mayEdit = caps.isAdmin
  if (!sop.exists && !mayEdit) return null

  const readPdf = e => {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return null
    if (file.type !== 'application/pdf') { toast('The SOP must be a PDF file', 'error'); return null }
    if (file.size > MAX_BYTES) { toast('That PDF is too large (8 MB at most)', 'error'); return null }
    return file
  }
  const upload = async e => {
    const file = readPdf(e)
    if (!file) return
    setBusy('en')
    try {
      const saved = await sopsApi.save(order.buyerId, { name: `${order.buyerCompany || 'Customer'} SOP`, fileName: file.name, dataUrl: await asDataUrl(file) })
      setSop(saved)
      const hindiNote = saved.hindiRemoved ? ' The old Hindi copy was removed: add the Hindi of this version.' : ''
      toast((saved.hasText ? 'SOP saved. Kriyaa can answer from it.' : 'SOP saved. Its words could not be read, so Kriyaa cannot answer from it yet.') + hindiNote, saved.hasText ? 'success' : 'error')
    } catch (err) { toast(typeof err === 'string' ? err : (err?.message || 'Could not save the SOP'), 'error') }
    finally { setBusy('') }
  }
  const uploadHindi = async e => {
    const file = readPdf(e)
    if (!file) return
    setBusy('hi')
    try {
      setSop(await sopsApi.save(order.buyerId, { lang: 'hi', fileName: file.name, dataUrl: await asDataUrl(file) }))
      toast('Hindi SOP saved. It opens with the switch in the SOP window.', 'success')
    } catch (err) { toast(typeof err === 'string' ? err : (err?.message || 'Could not save the Hindi SOP'), 'error') }
    finally { setBusy('') }
  }
  const openIt = () => { setLang(sop.hasHindi && caps.isCoord && langOf(currentUser) === 'hi' ? 'hi' : 'en'); setOpen(true) }
  const shown = sop.hasHindi ? lang : 'en'
  // `scroll`: a long document, read by scrolling down through every page rather than page by page. The id changes with
  // the language, so the viewer fetches the other file when the switch is flipped.
  const doc = { id: `sop-${order.buyerId}-${shown}`, name: sop.name || 'SOP', fileName: (shown === 'hi' ? 'Hindi-' : '') + (sop.fileName || 'sop.pdf'), scroll: true }

  return (
    <>
      {sop.exists && (big
        ? <button type="button" onClick={openIt}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 52, borderRadius: 14, border: `2px solid ${T.border}`, background: '#fff', color: T.text, fontSize: 16, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
            <FileText size={20} color={T.info} /> {label || 'SOP'}
          </button>
        : <Btn variant="secondary" size="sm" onClick={openIt} icon={<FileText size={13} />}>SOP</Btn>)}
      {mayEdit && !big && (
        <>
          <Btn variant={sop.exists ? 'ghost' : 'secondary'} size="sm" disabled={!!busy} onClick={() => pick.current?.click()} icon={<Upload size={13} />}>
            {busy === 'en' ? 'Saving...' : sop.exists ? 'Replace SOP' : `Add ${order.buyerCompany || 'customer'} SOP`}
          </Btn>
          <input ref={pick} type="file" accept="application/pdf" onChange={upload} style={{ display: 'none' }} />
          {sop.exists && (
            <>
              <Btn variant="ghost" size="sm" disabled={!!busy} onClick={() => pickHindi.current?.click()} icon={<Upload size={13} />}>
                {busy === 'hi' ? 'Saving...' : sop.hasHindi ? 'Replace Hindi SOP' : 'Add Hindi SOP'}
              </Btn>
              <input ref={pickHindi} type="file" accept="application/pdf" onChange={uploadHindi} style={{ display: 'none' }} />
            </>
          )}
        </>
      )}
      {/* A coordinator reads it on the screen, like his other papers: nothing is downloaded to his phone. */}
      {open && <DocViewer doc={doc} onGetData={() => sopsApi.file(order.id, shown)} onClose={() => setOpen(false)} download={!caps.isCoord}
        extra={sop.hasHindi ? <LangSwitch lang={shown} onChange={setLang} /> : null} />}
    </>
  )
}

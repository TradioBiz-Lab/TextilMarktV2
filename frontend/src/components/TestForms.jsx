import { useEffect, useRef, useState } from 'react'
import { Download, FileText, Trash2, Upload } from '../icons.jsx'
import { T } from '../constants.js'
import { capsFor } from '../caps.js'
import { useApp } from '../context.jsx'
import { testFormsApi } from '../api.js'
import { Btn, useToast } from './ui.jsx'

const MAX_BYTES = 8 * 1024 * 1024
const KINDS = ['.xlsx', '.xls', '.docx', '.doc', '.pdf']
const asDataUrl = file => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error('Could not read the file')); r.readAsDataURL(file) })
const sizeOf = n => (n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
const errText = (e, fallback) => (typeof e === 'string' ? e : (e?.message || fallback))

// The customer's blank test forms (Ankit, 11 Dec 2026): the lab's FPT / GPT requisition form and the testing protocols,
// kept once per customer and listed at the top of every one of its styles' Test Reports folder, to download and fill in.
// Seen by whoever may open the customer's SOP (the server decides); a Tradio admin adds and removes them here.
export function TestForms({ order }) {
  const { currentUser } = useApp()
  const mayEdit = capsFor(currentUser).isAdmin
  const toast = useToast()
  const [forms, setForms] = useState(null)
  const [busy, setBusy] = useState('')
  const pick = useRef(null)

  useEffect(() => {
    let live = true
    setForms(null)
    testFormsApi.list(order.id).then(r => { if (live) setForms(r.forms || []) }).catch(() => { if (live) setForms([]) })
    return () => { live = false }
  }, [order.id])

  if (!forms || (!forms.length && !mayEdit)) return null

  const download = async f => {
    setBusy(f.id)
    try {
      const { dataUrl } = await testFormsApi.file(f.id)
      const blob = await (await fetch(dataUrl)).blob()
      const url = URL.createObjectURL(blob)
      const a = Object.assign(document.createElement('a'), { href: url, download: f.fileName })
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    } catch (e) { toast(errText(e, 'Could not download the form'), 'error') }
    finally { setBusy('') }
  }
  const add = async e => {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    if (!KINDS.some(k => file.name.toLowerCase().endsWith(k))) { toast('A form must be an Excel, Word or PDF file', 'error'); return }
    if (file.size > MAX_BYTES) { toast('That file is too large (8 MB at most)', 'error'); return }
    setBusy('add')
    try {
      const f = await testFormsApi.add({ buyerId: order.buyerId, fileName: file.name, dataUrl: await asDataUrl(file) })
      setForms(p => [f, ...p])
      toast(`Added for every ${order.buyerCompany || 'customer'} style`, 'success')
    } catch (err) { toast(errText(err, 'Could not add the form'), 'error') }
    finally { setBusy('') }
  }
  const remove = async f => {
    if (!window.confirm(`Remove "${f.name}" from every ${order.buyerCompany || 'customer'} style?`)) return
    setBusy(f.id)
    try { await testFormsApi.remove(f.id); setForms(p => p.filter(x => x.id !== f.id)) }
    catch (err) { toast(errText(err, 'Could not remove the form'), 'error') }
    finally { setBusy('') }
  }

  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <span style={{ fontSize: 11, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.07em' }}>Blank forms</span>
        {mayEdit && <span style={{ fontSize: 11, color: T.textMuted }}>for every {order.buyerCompany || 'customer'} style</span>}
        <div style={{ flex: 1, height: 1, background: T.border }} />
      </div>
      {!forms.length && <div style={{ fontSize: 12, color: T.textMuted, padding: '2px 2px 6px' }}>No blank forms yet. Add the lab's FPT / GPT form so the factory can download it here.</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {forms.map(f => (
          <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 10, border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 10px', background: '#f8fafc' }}>
            <FileText size={16} color={T.primary} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</div>
              {/* Only the name for the factory and the customer: the least to read (Ankit, 11 Dec 2026). */}
              {mayEdit && <div style={{ fontSize: 11, color: T.textMuted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.fileName}{f.fileSize ? ` · ${sizeOf(f.fileSize)}` : ''}</div>}
            </div>
            <Btn size="sm" variant="secondary" icon={<Download size={12} />} disabled={busy === f.id} onClick={() => download(f)}>{busy === f.id ? 'Preparing…' : 'Download'}</Btn>
            {mayEdit && <Btn size="sm" variant="ghost" icon={<Trash2 size={12} />} disabled={busy === f.id} onClick={() => remove(f)}>Remove</Btn>}
          </div>
        ))}
      </div>
      {mayEdit && (
        <>
          <input ref={pick} type="file" accept={KINDS.join(',')} style={{ display: 'none' }} onChange={add} />
          <Btn size="sm" variant="ghost" style={{ marginTop: 6 }} icon={<Upload size={12} />} disabled={busy === 'add'} onClick={() => pick.current?.click()}>{busy === 'add' ? 'Adding…' : 'Add a blank form'}</Btn>
        </>
      )}
    </div>
  )
}

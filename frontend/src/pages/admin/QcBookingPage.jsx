import { useEffect, useMemo, useState } from 'react'
import { Search, X, Download, Mail, FileSpreadsheet, CheckCircle2, AlertTriangle, RefreshCw, Ban } from '../../icons.jsx'
import { PageHeader, Card, Input, Textarea, Btn, SectionLabel, EmptyState, FlexRow, useToast } from '../../components/ui.jsx'
import { useApp } from '../../context.jsx'
import { useNavState } from '../../navState.js'
import { qcBookingsApi } from '../../api.js'
import { T } from '../../constants.js'
import { pickable, readiness, mergeLines, lineKey, splitEmails, badEmails, tomorrowIST, slotLabel } from '../../qcBooking.js'
import { AdminOrderDetail } from './AdminOrderDetail.jsx'

// QC Booking (Ankit, 21 Dec 2026): Tradio's admins book a final inspection with the customer's QA team. Pick the styles,
// check what the inspector will ask for (approved measurements, size breakup, our Final QC measurements, FPT and GPT
// reports, shown as on the style page without the plan), choose a date and time, and submit: the booking is saved and an
// email draft (.eml, the customer's Inspection Request form attached) downloads, to open and send from the mail app.
const errText = (e, fallback) => (typeof e === 'string' ? e : (e?.message || fallback))
const STATUS_WORDS = ['Approved', 'Submitted', 'In progress', 'Pending', 'NA']

async function download({ name, dataUrl }) {
  const blob = await (await fetch(dataUrl)).blob()
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

const chip = (label, ok) => (
  <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, padding: '2px 9px', borderRadius: 999,
    background: ok ? T.successBg : T.warningBg, color: ok ? T.successDeep : T.warning, border: `1px solid ${ok ? T.successBorder : T.warningBorder}` }}>
    {ok ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />} {label}
  </span>
)

const cellInput = { width: '100%', minWidth: 70, border: `1px solid ${T.border}`, borderRadius: 6, padding: '5px 7px', fontSize: 12, fontFamily: 'inherit', color: T.text, background: T.surface }
const th = { textAlign: 'left', fontSize: 10, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', padding: '6px 6px', whiteSpace: 'nowrap', borderBottom: `1px solid ${T.border}` }
const td = { padding: '6px 6px', verticalAlign: 'top', fontSize: 12, color: T.text, borderBottom: `1px solid ${T.border}` }

export function QcBookingPage({ onOpenOrder }) {
  const { orders } = useApp()
  const toast = useToast()

  const [picked, setPicked] = useNavState('qcPicked', [])
  const [query, setQuery] = useState('')
  const [prefill, setPrefill] = useState(null)
  const [loadingPrefill, setLoadingPrefill] = useState(false)
  const [lines, setLines] = useState([])
  const [slotDate, setSlotDate] = useNavState('qcDate', tomorrowIST)
  const [slotTime, setSlotTime] = useNavState('qcTime', '11:00')
  const [to, setTo] = useState('')
  const [cc, setCc] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [viewing, setViewing] = useNavState('qcViewing', null)
  const [bookings, setBookings] = useState(null)
  const [buyerOfList, setBuyerOfList] = useState(null)   // whose saved To and CC are in the boxes

  const loadBookings = () => qcBookingsApi.list().then(r => setBookings(r.bookings || [])).catch(e => { setBookings([]); toast(errText(e, 'Could not load bookings'), 'error') })
  useEffect(() => { loadBookings() }, [])   // eslint-disable-line react-hooks/exhaustive-deps

  // Read the form lines and what is on file each time the styles change; keep what was typed on lines still there.
  useEffect(() => {
    if (!picked.length) { setPrefill(null); setLines([]); setBuyerOfList(null); return }
    let live = true
    setLoadingPrefill(true)
    qcBookingsApi.prefill(picked).then(r => {
      if (!live) return
      setPrefill(r)
      setLines(prev => mergeLines(r.lines, prev))
      // A new customer's saved list fills the boxes; the factories' addresses are added to CC.
      if (buyerOfList !== r.buyerId) {
        setTo((r.to || []).join(', '))
        setCc([...new Set([...(r.cc || []), ...(r.factoryCc || [])])].join(', '))
        setBuyerOfList(r.buyerId)
      } else if (r.factoryCc?.length) {
        setCc(c => [...new Set([...splitEmails(c), ...r.factoryCc])].join(', '))
      }
    }).catch(e => { if (live) toast(errText(e, 'Could not read these styles'), 'error') })
      .finally(() => { if (live) setLoadingPrefill(false) })
    return () => { live = false }
  }, [picked.join(',')])   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (picked.length && !picked.includes(viewing)) setViewing(picked[0]) }, [picked.join(','), viewing])   // eslint-disable-line react-hooks/exhaustive-deps

  const options = useMemo(() => pickable(orders, { query, picked }), [orders, query, picked])
  const orderBy = useMemo(() => new Map((orders || []).map(o => [o.id, o])), [orders])
  const setLine = (key, field, value) => setLines(ls => ls.map(l => (lineKey(l) === key ? { ...l, [field]: value } : l)))
  const add = id => { setPicked(p => [...p, id]); setQuery('') }
  const remove = id => setPicked(p => p.filter(x => x !== id))

  const badTo = badEmails(to), badCc = badEmails(cc)
  const problem = !picked.length ? 'Pick at least one style'
    : !lines.length ? 'Reading the styles...'
    : !slotDate ? 'Choose the date' : !slotTime ? 'Choose the time'
    : !splitEmails(to).length ? 'Add at least one To address'
    : badTo.length || badCc.length ? `Not an email address: ${[...badTo, ...badCc].join(', ')}` : ''

  const getFiles = async (id, which) => {
    setBusy(`${which}:${id}`)
    try {
      const f = await qcBookingsApi.files(id)
      await download(which === 'form' ? f.form : f.draft)
    } catch (e) { toast(errText(e, 'Could not make the file'), 'error') }
    finally { setBusy('') }
  }

  const submit = async () => {
    if (problem) { toast(problem, 'error'); return }
    setBusy('book')
    try {
      const b = await qcBookingsApi.create({
        lines: lines.map(l => ({ orderId: l.orderId, mfrId: l.mfrId, poNumber: l.poNumber, offeredQty: l.offeredQty, ppSample: l.ppSample, fpt: l.fpt, gpt: l.gpt, trimCard: l.trimCard, bkStatus: l.bkStatus, remarks: l.remarks })),
        slotDate, slotTime, to: splitEmails(to), cc: splitEmails(cc), note,
      })
      const f = await qcBookingsApi.files(b.id)
      await download(f.draft)
      toast('Booked. The email draft has downloaded: open it, check it and send.', 'success')
      setPicked([]); setNote(''); setLines([])
      loadBookings()
    } catch (e) { toast(errText(e, 'Could not book'), 'error') }
    finally { setBusy('') }
  }

  const cancel = async b => {
    if (!window.confirm(`Cancel the booking for ${slotLabel(b.slotDate, b.slotTime)}? It stays listed as cancelled.`)) return
    setBusy(`cancel:${b.id}`)
    try { await qcBookingsApi.cancel(b.id); loadBookings(); toast('Booking cancelled', 'success') }
    catch (e) { toast(errText(e, 'Could not cancel'), 'error') }
    finally { setBusy('') }
  }

  const today = tomorrowIST(new Date(Date.now() - 24 * 3600 * 1000))
  const upcoming = (bookings || []).filter(b => b.status === 'booked' && b.slotDate >= today).sort((a, b) => (a.slotDate + a.slotTime).localeCompare(b.slotDate + b.slotTime))
  const past = (bookings || []).filter(b => !upcoming.includes(b))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHeader title="QC Booking" subtitle="Book a final inspection with the customer's QA team. Submitting downloads the email draft with the inspection request form attached." />

      <Card>
        <SectionLabel>New booking</SectionLabel>

        {/* Styles */}
        <div style={{ marginTop: 10, position: 'relative', maxWidth: 560 }}>
          <Input label="Styles" placeholder={picked.length ? 'Add another style of the same customer' : 'Search by style ID, customer style no., product or customer'}
            value={query} onChange={e => setQuery(e.target.value)} aria-label="Search styles" />
          <Search size={14} color={T.textLight} style={{ position: 'absolute', right: 12, top: 33 }} />
          {query && (
            // In the page's flow, not floating: the card clips anything that hangs outside it.
            <div role="listbox" style={{ marginTop: 4, background: T.surface, border: `1px solid ${T.border}`, borderRadius: 8, boxShadow: '0 4px 14px rgba(15,23,42,0.08)', overflow: 'hidden' }}>
              {options.length === 0 && <div style={{ padding: '10px 12px', fontSize: 12, color: T.textMuted }}>No style matches{picked.length ? ' for this customer' : ''}.</div>}
              {options.map(o => (
                <button key={o.id} type="button" role="option" aria-selected="false" onClick={() => add(o.id)}
                  style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', border: 'none', borderBottom: `1px solid ${T.border}`, background: 'transparent', cursor: 'pointer', fontFamily: 'inherit' }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: T.text }}>{o.styleNumber || o.id} <span style={{ fontWeight: 500, color: T.textMuted }}>· {o.product}</span></div>
                  <div style={{ fontSize: 11, color: T.textLight }}>{o.buyerCompany || ''} · {o.id}</div>
                </button>
              ))}
            </div>
          )}
        </div>
        {picked.length > 0 && (
          <FlexRow gap={6} style={{ flexWrap: 'wrap', marginTop: 10 }}>
            {picked.map(id => {
              const o = orderBy.get(id)
              return (
                <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, padding: '4px 6px 4px 10px', borderRadius: 999, background: T.primaryLight, color: T.primaryDeep }}>
                  {o?.styleNumber || id}
                  <button type="button" onClick={() => remove(id)} aria-label={`Remove ${o?.styleNumber || id}`} style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 2, display: 'inline-flex', color: T.primaryDeep }}><X size={12} /></button>
                </span>
              )
            })}
            {prefill?.customer && <span style={{ fontSize: 12, color: T.textMuted }}>for {prefill.customer}</span>}
          </FlexRow>
        )}

        {picked.length > 0 && (
          <>
            {/* The form's rows */}
            <div style={{ marginTop: 18, fontSize: 11, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Inspection request form {loadingPrefill && <span style={{ textTransform: 'none', fontWeight: 500 }}>· reading...</span>}</div>
            <div style={{ overflowX: 'auto', marginTop: 6 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1320 }}>
                <thead><tr>
                  {['Style', 'Factory', 'PO No', 'Order qty', 'Offered qty', 'PP Sample', 'FPT', 'GPT', 'Trim Card', 'BK Status', 'Remarks'].map(h => <th key={h} style={th}>{h}</th>)}
                </tr></thead>
                <tbody>
                  {lines.map(l => {
                    const k = lineKey(l)
                    const text = (field, w) => <input value={l[field] ?? ''} onChange={e => setLine(k, field, e.target.value)} style={{ ...cellInput, minWidth: w }} aria-label={`${field} for ${l.styleNumber || l.orderId}`} />
                    const status = field => <input list="qc-status-words" value={l[field] ?? ''} onChange={e => setLine(k, field, e.target.value)} style={{ ...cellInput, minWidth: 96 }} aria-label={`${field} for ${l.styleNumber || l.orderId}`} />
                    return (
                      <tr key={k}>
                        <td style={td}><div style={{ fontWeight: 700 }}>{l.styleNumber || l.orderId}</div><div style={{ color: T.textMuted }}>{l.description}</div></td>
                        <td style={{ ...td, minWidth: 210, maxWidth: 260 }}><div style={{ fontWeight: 700 }}>{l.factoryName || 'No factory'}</div>{l.factoryAddress && <div style={{ color: T.textMuted, fontSize: 11 }}>{l.factoryAddress}</div>}</td>
                        <td style={td}>{text('poNumber', 90)}</td>
                        <td style={{ ...td, fontVariantNumeric: 'tabular-nums' }}>{l.orderQty ?? '-'}</td>
                        <td style={td}><input type="number" min="0" value={l.offeredQty ?? ''} onChange={e => setLine(k, 'offeredQty', e.target.value)} style={{ ...cellInput, minWidth: 70 }} aria-label={`Offered qty for ${l.styleNumber || l.orderId}`} /></td>
                        <td style={td}>{status('ppSample')}</td>
                        <td style={td}>{status('fpt')}</td>
                        <td style={td}>{status('gpt')}</td>
                        <td style={td}>{status('trimCard')}</td>
                        <td style={td}>{text('bkStatus', 100)}</td>
                        <td style={td}>{text('remarks', 140)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <datalist id="qc-status-words">{STATUS_WORDS.map(w => <option key={w} value={w} />)}</datalist>
            </div>

            {/* Slot and email */}
            <div className="grid-responsive-2" style={{ gap: 14, marginTop: 18 }}>
              <FlexRow gap={10} align="flex-end" style={{ flexWrap: 'wrap' }}>
                <Input label="Inspection date" type="date" value={slotDate} onChange={e => setSlotDate(e.target.value)} style={{ flex: '1 1 160px' }} />
                <Input label="Time" type="time" value={slotTime} onChange={e => setSlotTime(e.target.value)} style={{ flex: '1 1 120px' }} />
              </FlexRow>
              <div style={{ fontSize: 12, color: T.textMuted, alignSelf: 'end', paddingBottom: 8 }}>{slotDate && slotTime ? `Asks for a slot on ${slotLabel(slotDate, slotTime)}` : ''}</div>
              <Input label="To" value={to} onChange={e => setTo(e.target.value)} placeholder="QA contact, e.g. name@customer.com" error={badTo.length ? `Not an email: ${badTo.join(', ')}` : undefined}
                hint={prefill ? `Saved for ${prefill.customer || 'this customer'} once you book.` : undefined} />
              <Input label="CC" value={cc} onChange={e => setCc(e.target.value)} placeholder="Separate addresses with commas" error={badCc.length ? `Not an email: ${badCc.join(', ')}` : undefined}
                hint={prefill?.factoryCc?.length ? `The factory's address (${prefill.factoryCc.join(', ')}) is added for this booking only.` : undefined} />
            </div>
            <div style={{ marginTop: 12 }}>
              <Textarea label="A line to add to the email (optional)" value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={1000} placeholder="e.g. Goods are packed and ready from 10 AM." />
            </div>
            <FlexRow justify="flex-end" gap={10} style={{ marginTop: 14 }}>
              {problem && <span style={{ fontSize: 12, color: T.textMuted }}>{problem}</span>}
              <Btn onClick={submit} disabled={!!problem || busy === 'book'} icon={<Mail size={14} />}>{busy === 'book' ? 'Booking...' : 'Book and download email draft'}</Btn>
            </FlexRow>
          </>
        )}
      </Card>

      {/* What the inspector will check: each style as on its page, without the plan. */}
      {picked.length > 0 && prefill && (
        <Card>
          <SectionLabel>What the inspector will check</SectionLabel>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
            {prefill.styles.filter(s => picked.includes(s.orderId)).map(s => (
              <div key={s.orderId} role="button" tabIndex={0} onClick={() => setViewing(s.orderId)} onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && setViewing(s.orderId)}
                style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 12px', borderRadius: 10, cursor: 'pointer',
                  border: `1px solid ${viewing === s.orderId ? T.primaryDeep : T.border}`, background: viewing === s.orderId ? T.primaryLight : T.surface }}>
                <span style={{ fontSize: 13, fontWeight: 800, color: T.text, minWidth: 140 }}>{s.styleNumber || s.orderId}</span>
                <FlexRow gap={6} style={{ flexWrap: 'wrap' }}>{readiness(s.ready).map(([label, ok]) => chip(label, ok))}</FlexRow>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 12, color: T.textMuted, marginTop: 10 }}>The style below is shown as on its own page, without the plan. Upload a missing FPT or GPT report in its Test Reports folder; Final QC measurements are taken with the quality module.</div>
        </Card>
      )}
      {picked.length > 0 && viewing && orderBy.has(viewing) && (
        <AdminOrderDetail key={viewing} orderId={viewing} qcView onOpenOrder={onOpenOrder} onBack={() => {}} />
      )}

      {/* Bookings */}
      <Card>
        <FlexRow justify="space-between">
          <SectionLabel>Bookings</SectionLabel>
          <Btn variant="secondary" size="sm" onClick={loadBookings} icon={<RefreshCw size={12} />}>Refresh</Btn>
        </FlexRow>
        {bookings === null ? <div style={{ fontSize: 12, color: T.textMuted, marginTop: 10 }}>Loading...</div>
          : !bookings.length ? <EmptyState compact title="No bookings yet" desc="A booking you make above is listed here, with its email draft and form to download again." />
          : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
              {[...upcoming, ...past].map((b, i) => {
                const isPast = !upcoming.includes(b)
                return (
                  <div key={b.id}>
                    {(i === 0 && upcoming.length) || (isPast && i === upcoming.length) ? (
                      <div style={{ fontSize: 10.5, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', margin: i ? '10px 0 4px' : '0 0 4px' }}>{isPast ? 'Past and cancelled' : 'Upcoming'}</div>
                    ) : null}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 12px', border: `1px solid ${T.border}`, borderRadius: 10, opacity: b.status === 'cancelled' ? 0.6 : 1 }}>
                      <div style={{ minWidth: 190 }}>
                        <div style={{ fontSize: 13, fontWeight: 800, color: T.text, textDecoration: b.status === 'cancelled' ? 'line-through' : 'none' }}>{slotLabel(b.slotDate, b.slotTime)}</div>
                        <div style={{ fontSize: 11, color: T.textMuted }}>{b.customer} · booked by {b.createdByName || 'Tradio'}{b.status === 'cancelled' ? ` · cancelled${b.cancelledByName ? ` by ${b.cancelledByName}` : ''}` : ''}</div>
                      </div>
                      <div style={{ flex: 1, minWidth: 180, fontSize: 12, color: T.text }}>
                        {[...new Set(b.lines.map(l => l.styleNumber || l.orderId))].map((s, j, all) => {
                          const id = b.lines.find(l => (l.styleNumber || l.orderId) === s)?.orderId
                          return <span key={s}>{onOpenOrder && orderBy.has(id) ? <button type="button" onClick={() => onOpenOrder(id)} style={{ border: 'none', background: 'none', padding: 0, color: T.primaryDeep, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 }}>{s}</button> : s}{j < all.length - 1 ? ', ' : ''}</span>
                        })}
                        <div style={{ fontSize: 11, color: T.textMuted }}>{[...new Set(b.lines.map(l => l.factoryName).filter(Boolean))].join(', ')}</div>
                      </div>
                      <FlexRow gap={6} style={{ flexWrap: 'wrap' }}>
                        <Btn size="sm" variant="secondary" disabled={!!busy} onClick={() => getFiles(b.id, 'draft')} icon={<Download size={12} />}>{busy === `draft:${b.id}` ? 'Making...' : 'Email draft'}</Btn>
                        <Btn size="sm" variant="secondary" disabled={!!busy} onClick={() => getFiles(b.id, 'form')} icon={<FileSpreadsheet size={12} />}>{busy === `form:${b.id}` ? 'Making...' : 'Form'}</Btn>
                        {b.status === 'booked' && <Btn size="sm" variant="danger" disabled={!!busy} onClick={() => cancel(b)} icon={<Ban size={12} />}>Cancel</Btn>}
                      </FlexRow>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
      </Card>
    </div>
  )
}

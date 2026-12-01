import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Check, ArrowRight, ArrowLeft, Trash2 } from '../icons.jsx'
import { T, ST, PHASE_LABEL, isPreProduction, deliveryStatus, styleStatus, factoriesOnHold } from '../constants.js'
import { Btn, FlexRow, Modal, Textarea, useToast } from './ui.jsx'
import { useApp } from '../context.jsx'

// Everything about where a style stands, in one place: its status (applied to every manufacturer split at once), its
// stage (New Product Development, Replen or Production) and dropping it. Only On Hold (with a reason) and back to Processing
// are picked here: Delivered follows the Delivery step, and Delayed shows by itself once a step or the delivery date
// has passed (constants.js styleStatus is the one rule every screen uses).
const SETTABLE = ['Processing', 'On Hold']
export { styleStatus }

export function StyleStatusMenu({ order, canStatus, canStage, canDrop, onPromote, onDrop }) {
  const { updateAssignment, editOrder } = useApp()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  // Where the menu opens, relative to the button: right-aligned under it when there is room, else shifted so it stays
  // 12px inside both screen edges (a phone at 375px), and never wider than the screen allows.
  const [menuPos, setMenuPos] = useState({ left: 0, width: 280 })
  const placeMenu = () => {
    const r = ref.current.getBoundingClientRect()
    const width = Math.min(280, window.innerWidth - 24)
    const left = Math.min(Math.max(r.right - width, 12), window.innerWidth - 12 - width)
    setMenuPos({ left: left - r.left, width })
  }
  const [pick, setPick] = useState(null)      // the status being applied (asks for an optional note)
  const [note, setNote] = useState('')
  const [demoting, setDemoting] = useState(null) // the phase a production style is being moved back to
  const [busy, setBusy] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const close = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  const splits = order.assignments || []
  const live = splits.filter(a => !deliveryStatus(order, a).delivered)
  const current = styleStatus(order)
  const held = factoriesOnHold(order)
  const anyDelivered = splits.some(a => deliveryStatus(order, a).delivered)
  const dev = isPreProduction(order)
  const otherPre = order.phase === 'replen' ? 'development' : 'replen'
  const showStatus = canStatus && splits.length > 0
  if (!showStatus && !canStage && !canDrop) return null

  const apply = async () => {
    setBusy(true)
    try {
      const targets = live.filter(a => a.status !== pick)
      for (const a of targets) await updateAssignment(order.id, a.mid, pick, note.trim() || `Style set to ${pick}`)
      toast(`${order.product}: ${pick}`, 'success')
      setPick(null); setNote('')
    } catch (e) { toast(typeof e === 'string' ? e : (e?.message || 'Could not change the status'), 'error') }
    finally { setBusy(false) }
  }
  // Between New Product Development and Replen nothing else changes: no plan or date moves, so no confirmation is asked.
  const movePre = async phase => {
    setBusy(true)
    try { await editOrder(order.id, { phase }); toast(`Moved to ${PHASE_LABEL[phase]}`, 'success') }
    catch (e) { toast(typeof e === 'string' ? e : (e?.message || 'Could not move the style'), 'error') }
    finally { setBusy(false) }
  }
  const demote = async () => {
    setBusy(true)
    try { await editOrder(order.id, { phase: demoting }); toast(`Moved back to ${PHASE_LABEL[demoting]}`, 'success'); setDemoting(null) }
    catch (e) { toast(typeof e === 'string' ? e : (e?.message || 'Could not move the style'), 'error') }
    finally { setBusy(false) }
  }

  const st = ST[current] || { bg: '#f1f5f9', c: '#475569' }
  const item = (label, { onClick, disabled, active, danger, icon, hint } = {}) => (
    <button key={label} role="menuitem" disabled={disabled} title={hint}
      onClick={() => { setOpen(false); onClick?.() }}
      style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '8px 12px', border: 'none', background: 'none', textAlign: 'left', fontSize: 13, fontWeight: 600, fontFamily: 'inherit', cursor: disabled ? 'default' : 'pointer', color: disabled ? T.textLight : danger ? T.danger : T.text }}
      onMouseEnter={e => { if (!disabled) e.currentTarget.style.background = '#f8fafc' }} onMouseLeave={e => { e.currentTarget.style.background = 'none' }}>
      <span style={{ width: 14, display: 'inline-flex' }}>{active ? <Check size={13} color={T.primaryDeep} /> : icon}</span>{label}
    </button>
  )
  const heading = text => <div style={{ padding: '8px 12px 4px', fontSize: 10, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{text}</div>

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button onClick={() => { if (!open && ref.current) placeMenu(); setOpen(v => !v) }} aria-haspopup="menu" aria-expanded={open}
        style={{ display: 'inline-flex', flexWrap: 'wrap', maxWidth: '100%', alignItems: 'center', gap: 8, padding: '6px 10px 6px 12px', fontSize: 12, fontWeight: 700, borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.text, cursor: 'pointer', fontFamily: 'inherit' }}>
        Status
        <span style={{ fontSize: 11, fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: st.bg, color: st.c }}>{current}</span>
        {held > 0 && <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: '#f1f5f9', color: '#475569' }}>{held} {held === 1 ? 'factory' : 'factories'} on hold</span>}
        <ChevronDown size={13} color={T.textMuted} />
      </button>
      {open && (
        <div role="menu" style={{ position: 'absolute', left: menuPos.left, width: menuPos.width, top: 'calc(100% + 6px)', zIndex: 400, background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, boxShadow: '0 12px 32px rgba(15,23,42,0.14)', padding: '4px 0' }}>
          {showStatus && (<>
            {heading(splits.length > 1 ? `Status (all ${splits.length} splits)` : 'Status')}
            {current === 'Delivered'
              ? <div style={{ padding: '6px 12px 8px', fontSize: 12, color: T.textMuted }}>Delivered. Reopen the Delivery step on the plan to change it.</div>
              : SETTABLE.map(s => item(s, { active: current === s, disabled: current === s, onClick: () => { setPick(s); setNote('') } }))}
            {current !== 'Delivered' && <div style={{ padding: '2px 12px 8px', fontSize: 11, color: T.textLight }}>Delayed shows by itself when a step or the delivery date passes. Delivered follows the Delivery step.</div>}
          </>)}
          {canStage && (<>
            <div style={{ height: 1, background: T.border, margin: '4px 0' }} />
            {heading('Stage')}
            {dev ? (<>
              {item('Move to production', { icon: <ArrowRight size={13} />, onClick: onPromote })}
              {item(`Move to ${PHASE_LABEL[otherPre]}`, { icon: <ArrowLeft size={13} />, onClick: () => movePre(otherPre) })}
            </>) : (<>
              {item('Move back to New Product Development', { icon: <ArrowLeft size={13} />, disabled: anyDelivered, hint: anyDelivered ? 'A style with a delivered split stays in production' : undefined, onClick: () => setDemoting('development') })}
              {item('Move back to Pre-Production', { icon: <ArrowLeft size={13} />, disabled: anyDelivered, hint: anyDelivered ? 'A style with a delivered split stays in production' : undefined, onClick: () => setDemoting('replen') })}
            </>)}
          </>)}
          {canDrop && (<>
            <div style={{ height: 1, background: T.border, margin: '4px 0' }} />
            {item('Drop style...', { danger: true, icon: <Trash2 size={13} color={T.danger} />, onClick: onDrop })}
          </>)}
        </div>
      )}

      {pick && (
        <Modal title={`Set ${order.product} to ${pick}`} subtitle={live.length > 1 ? `Applies to all ${live.length} open manufacturer splits` : undefined} onClose={() => { if (!busy) setPick(null) }} size="sm">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {pick === 'On Hold' && <div style={{ fontSize: 12, color: T.textMuted }}>A style on hold leaves the TNA and Reports. Its master order page still lists it.</div>}
            <Textarea label={pick === 'On Hold' ? 'Reason *' : 'Note (optional)'} value={note} onChange={e => setNote(e.target.value)} placeholder="Why? It goes into the audit log." rows={3} />
            <FlexRow justify="flex-end" gap={8}>
              <Btn variant="secondary" disabled={busy} onClick={() => setPick(null)}>Cancel</Btn>
              <Btn disabled={busy || (pick === 'On Hold' && !note.trim())} onClick={apply}>{busy ? 'Saving...' : `Set to ${pick}`}</Btn>
            </FlexRow>
          </div>
        </Modal>
      )}
      {demoting && (
        <Modal title={`Move back to ${PHASE_LABEL[demoting]}`} onClose={() => { if (!busy) setDemoting(null) }} size="sm">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13, color: T.textMuted }}>The style leaves the production numbers. Its plans lose the Delivery step and the style its delivery date; both come back when it moves to production again.</div>
            <FlexRow justify="flex-end" gap={8}>
              <Btn variant="secondary" disabled={busy} onClick={() => setDemoting(null)}>Cancel</Btn>
              <Btn disabled={busy} onClick={demote}>{busy ? 'Moving...' : 'Move back'}</Btn>
            </FlexRow>
          </div>
        </Modal>
      )}
    </div>
  )
}

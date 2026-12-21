// Pure helpers for the QC Booking page (pages/admin/QcBookingPage.jsx). The server (routes/qcBookings.js) is the real check.

// A form line is one style at one factory.
export const lineKey = l => `${l.orderId}|${l.mfrId ?? ''}`

// Styles to offer in the picker: matching every word typed (Tradio ID, the customer's style ID, product, customer), only
// the customer already picked once one style is in, styles in production first. Delivered ones are left out unless asked.
export function pickable(orders, { query = '', picked = [], limit = 8 } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const chosen = new Set(picked)
  const buyer = (orders || []).find(o => chosen.has(o.id))?.buyerId
  const delivered = o => (o.assignments || []).length > 0 && o.assignments.every(a => a.status === 'Delivered')
  return (orders || [])
    .filter(o => !chosen.has(o.id))
    .filter(o => !buyer || String(o.buyerId) === String(buyer))
    .filter(o => {
      const text = [o.id, o.styleNumber, o.product, o.buyerCompany, o.brand].filter(Boolean).join(' ').toLowerCase()
      return words.every(w => text.includes(w))
    })
    .filter(o => words.length || !delivered(o))
    .sort((a, b) => (a.phase === 'production' ? 0 : 1) - (b.phase === 'production' ? 0 : 1))
    .slice(0, limit)
}

// What the inspector will ask for, per style, as chips: [label, ok].
export function readiness(r) {
  if (!r) return []
  return [
    ['Approved measurement', !!r.lockedMeasurement],
    ['Size breakup', !!r.sizeBreakup],
    [r.finalQc ? `Final QC measured (${r.finalQc})` : 'Final QC not measured', r.finalQc > 0],
    [r.fpt ? `FPT report (${r.fpt})` : 'No FPT report', r.fpt > 0],
    [r.gpt ? `GPT report (${r.gpt})` : 'No GPT report', r.gpt > 0],
  ]
}

// Merges freshly read lines with what the person already typed on lines still in the booking.
export const EDITABLE = ['poNumber', 'offeredQty', 'ppSample', 'fpt', 'gpt', 'trimCard', 'bkStatus', 'remarks']
export function mergeLines(fresh, typed) {
  const prev = new Map((typed || []).map(l => [lineKey(l), l]))
  return (fresh || []).map(l => {
    const p = prev.get(lineKey(l))
    if (!p) return l
    const out = { ...l }
    for (const k of EDITABLE) out[k] = p[k]
    return out
  })
}

// "a@b.co, c@d.co; e@f.co" -> ['a@b.co', 'c@d.co', 'e@f.co']
export const splitEmails = s => [...new Set(String(s || '').split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean))]
export const badEmails = s => splitEmails(s).filter(e => !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(e))

// Tomorrow in India, as YYYY-MM-DD: the date a new booking starts on.
export function tomorrowIST(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000 + 24 * 3600 * 1000)
  return ist.toISOString().slice(0, 10)
}

// "2026-12-28", "14:30" -> "Mon 28 Dec 2026, 2:30 PM"
export function slotLabel(date, time) {
  if (!date) return ''
  const d = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return date
  // Spelt out by hand: browsers disagree on the commas toLocaleDateString puts in.
  const day = `${'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[d.getUTCDay()]} ${d.getUTCDate()} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[d.getUTCMonth()]} ${d.getUTCFullYear()}`
  if (!time) return day
  const [h, m] = time.split(':').map(Number)
  return `${day}, ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

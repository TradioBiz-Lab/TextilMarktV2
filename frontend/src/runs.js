// A style and its replens are one style with several runs: the first order of it, then each time it was ordered again
// (a replen remembers the style it reorders, `replenOf`). What is fixed belongs to the style; a run has its own quantity,
// colours, size ratio, factory, plan and papers. Pure helpers for the screens: no React, no network.
import { phaseOf, styleStatus, PHASE_LABEL, fmtDate } from './constants.js'
import { breakupTotals } from './sizeBreakup.js'

/** The id of the style a run belongs to: the first order in its chain of replens (itself when it reorders nothing). */
export function styleIdOf(order, byId) {
  let o = order; const seen = new Set()
  while (o?.replenOf && byId[o.replenOf] && !seen.has(o.id)) { seen.add(o.id); o = byId[o.replenOf] }
  return o?.id ?? order?.id
}

/** Every run of the style `order` belongs to, newest first. A style ordered once is a list of one. */
export function runsOf(order, orders) {
  if (!order) return []
  const byId = Object.fromEntries((orders || []).map(o => [o.id, o]))
  if (!byId[order.id]) byId[order.id] = order
  const root = styleIdOf(order, byId)
  return Object.values(byId).filter(o => styleIdOf(o, byId) === root)
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
}

/** Where a run stands, in a word or two. */
export const runStatus = o => (phaseOf(o) === 'production' ? styleStatus(o) : PHASE_LABEL[phaseOf(o)] || '')

/** A run as one line: "Nov '26 Replen · 356 pcs · Processing". The master order names the run; its date stands in. */
export function runLabel(o, masterOrders = []) {
  const mo = (masterOrders || []).find(m => m.id === o.masterOrderId)
  const name = mo?.orderName || (o.createdAt ? fmtDate(o.createdAt) : o.id)
  const qty = o.totalQty ? `${Number(o.totalQty).toLocaleString('en-IN')} pcs` : ''
  return [name, qty, runStatus(o)].filter(Boolean).join(' · ')
}

/**
 * The size ratio of each run that has a size breakup, newest first, over one list of sizes (the newest run's order,
 * then any size only an older run had): [{ id, label, bySize, pct, total }], with `sizes` on the result.
 */
export function sizeRatios(runs, masterOrders = []) {
  const with_ = (runs || []).filter(r => r.sizeBreakup?.sizes?.length)
  const sizes = []
  for (const r of with_) for (const s of r.sizeBreakup.sizes) if (!sizes.some(x => x.toLowerCase() === String(s).toLowerCase())) sizes.push(String(s))
  const rows = with_.map(r => {
    const t = breakupTotals(r.sizeBreakup)
    const at = s => { const i = r.sizeBreakup.sizes.findIndex(x => String(x).toLowerCase() === s.toLowerCase()); return i === -1 ? 0 : t.bySize[i] }
    const bySize = sizes.map(at)
    return { id: r.id, label: runLabel(r, masterOrders).split(' · ')[0], bySize, total: t.total, pct: bySize.map(n => (t.total ? Math.round((n / t.total) * 100) : 0)) }
  })
  return Object.assign(rows, { sizes })
}

/**
 * One entry per style for a list or the search: its newest run, with how many runs there are and every run's ids so any
 * of them finds it. [{ order, runs: [...] }]
 */
export function stylesWithRuns(orders) {
  const list = orders || []
  const byId = Object.fromEntries(list.map(o => [o.id, o]))
  const groups = new Map()
  for (const o of list) { const k = styleIdOf(o, byId); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o) }
  return [...groups.values()].map(g => { const runs = g.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)); return { order: runs[0], runs } })
}

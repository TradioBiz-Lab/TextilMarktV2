// A style and its replens are one style with several runs: the first order of it, then each time it was ordered again
// (a replen remembers the style it reorders, `replenOf`). What is fixed belongs to the style; a run has its own quantity,
// colours, size ratio, factory, plan and papers. Pure helpers for the screens: no React, no network.
import { phaseOf, styleStatus, PHASE_LABEL, fmtDate } from './constants.js'

/** The id of the style a run belongs to: the first order in its chain of replens (itself when it reorders nothing). */
export function styleIdOf(order, byId) {
  // The chain is followed to the style it reorders even when that order is not among the ones loaded (a factory that
  // makes two replens of a style but not its first order): the two still share the id they both point at.
  let o = order; const seen = new Set()
  while (o?.replenOf && !seen.has(o.id)) { seen.add(o.id); if (!byId[o.replenOf]) return o.replenOf; o = byId[o.replenOf] }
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
 * The run people mean by "the style" today: the newest one being made (in production and not yet delivered). With none
 * being made, the newest run of all. `runs` is newest first.
 */
export function currentRun(runs) {
  const list = runs || []
  return list.find(r => phaseOf(r) === 'production' && !['Delivered', 'Not assigned'].includes(styleStatus(r))) || list[0] || null
}

/**
 * One entry per style for a list or the search: its current run (see currentRun), with all its runs, newest first, so
 * any of them finds it. [{ order, runs: [...] }]
 */
export function stylesWithRuns(orders) {
  const list = orders || []
  const byId = Object.fromEntries(list.map(o => [o.id, o]))
  const groups = new Map()
  for (const o of list) { const k = styleIdOf(o, byId); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o) }
  return [...groups.values()].map(g => { const runs = g.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)); return { order: currentRun(runs), runs } })
}

/** The papers that belong to the style and so show on every run of it: its reference files, not one order's papers. */
export const STYLE_DOC_TYPES = ['tech_pack', 'measurements', 'bom', 'pattern', 'lab_dip', 'test_report']

/**
 * The style's papers filed on its other runs, newest first, each marked with the run it was filed on (`carriedFrom`).
 * A run shows these under its own, so a replen starts with the tech pack, size chart, lab dips and test reports the
 * style already has. Step papers and one garment's measured workbook stay with their own run.
 */
export function carriedDocs(order, runs, docs) {
  const others = (runs || []).filter(r => r.id !== order?.id).map(r => r.id)
  if (!others.length) return []
  return (docs || []).filter(d => d.isActive !== false && others.includes(String(d.orderId)) && STYLE_DOC_TYPES.includes(d.type) && d.stageIndex == null && !d.measurementSessionId)
    .map(d => ({ ...d, carriedFrom: String(d.orderId) }))
    .sort((a, b) => new Date(b.uploadedAt || b.createdAt || 0) - new Date(a.uploadedAt || a.createdAt || 0))
}

/** The run whose bill of materials a run with none shows: the newest other run that has one, or null. */
export const styleBomRun = (order, runs) => (order?.bom ? null : (runs || []).find(r => r.id !== order?.id && r.bom?.items?.length) || null)

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase()
/**
 * The colours of a run that the style did not have under that name, and nobody has yet said what they are: for each,
 * the names the style's other runs use that this run does not (what it may have been called before).
 * [{ name, mayBe: ['Olivine', ...] }]. Only a replen is asked, and only against the runs that came before it: the first
 * order of a style, or an older run whose colour a later one dropped, is never asked about its own colours.
 */
export function unknownColours(order, runs) {
  if (!order?.replenOf) return []
  const at = new Date(order.createdAt || 0).getTime()
  const others = (runs || []).filter(r => r.id !== order.id && new Date(r.createdAt || 0).getTime() <= at)
  if (!others.length) return []
  const known = []
  for (const r of others) for (const c of r.colourways || []) if (!known.some(n => sameName(n, c.name))) known.push(c.name)
  const mine = (order?.colourways || []).map(c => c.name)
  const mayBe = known.filter(n => !mine.some(m => sameName(m, n)))
  return (order?.colourways || []).filter(c => !c.origin && !known.some(n => sameName(n, c.name))).map(c => ({ name: c.name, mayBe }))
}

import { useMemo, useState, useEffect, useRef } from 'react'
import { useNavState } from '../../navState.js'
import { CalendarClock, AlertTriangle, Package, Ban, CircleDot, CheckCircle2, Search, BarChart3, Folder, MessageCircle, Calendar, ChevronDown, ChevronRight, Play, Download, ArrowRight, Sparkles, Clock } from '../../icons.jsx'
import {
  T, dayNumber, getToday, fmtN, effectiveEta, planProgress, deliveryStatus, splitDue,
  stageStatusOf, stageIsOverdue, isStageDone, inFlightStages, stageProgressLabel, stageVariance, phaseOf, PHASES, PHASE_LABEL, isPreProduction, styleOnHold, fmtDate, dueDates, masterOrderComplete,
} from '../../constants.js'
import { toCsvCell } from '../../csvCell.js'
import { Btn, Card, EmptyState, FlexRow, Modal, Mono, LoadingScreen, PageHeader, ProductThumb, StatCard, activateOnKey } from '../../components/ui.jsx'
import { useApp } from '../../context.jsx'
import { rowCallout } from '../../dashboardSummary.js'
import { reportModel, summaryCsvRows, reportXlsxBlob } from '../../reportExport.js'

// This page answers one question per row: WHERE IS THIS ORDER?
//
// It follows the live action items — the steps actually in play — rather than
// laying out the plan. The full TNA grid lives on the order detail page, which
// is where you go when you want the plan itself.

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function downloadCsv(rows, filename) {
  // The BOM makes Excel read the file as UTF-8 (otherwise dashes and Indic text come out garbled).
  const csv = '\uFEFF' + rows.map(r => r.map(toCsvCell).join(',')).join('\r\n')
  saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), filename)
}

const HEALTH = {
  blocked: { label: 'Blocked', bg: '#fee2e2', fg: '#b91c1c' },
  late:    { label: 'Delayed', bg: '#fee2e2', fg: '#b91c1c' },
  risk:    { label: 'At risk', bg: '#fef3c7', fg: '#b45309' },
  ontrack: { label: 'On track', bg: '#d1fae5', fg: '#047857' },
  notstarted: { label: 'Yet to start', bg: '#f1f5f9', fg: '#475569' },
  done:    { label: 'Complete', bg: '#e0e7ff', fg: '#4338ca' },
  unassigned: { label: 'Not yet assigned', bg: '#f1f5f9', fg: '#475569' },
}

const Chip = ({ tone, children, title }) => (
  <span title={title} style={{
    fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 4,
    background: tone.bg, color: tone.fg, whiteSpace: 'nowrap',
  }}>{children}</span>
)

const GANTT_LEGEND = [
  ['Done', 'success'],
  ['In progress', 'primary'],
  ['Blocked', 'blocked'],
  ['Late', 'danger'],
  ['Upcoming', 'pending'],
]

// Plain HTML/CSS timeline — one row per stage, a bar from its planned start to
// its eta on a shared day-scale, colored by current state. A stage whose
// startDate equals its eta (a milestone like "Dyeing Start"/"Production
// Start", or any other single-day step) renders as a diamond instead of an
// invisible zero-width bar — the standard Gantt convention for a
// zero-duration item. A thin line marks today so slippage reads at a glance.
function GanttChart({ asgn }) {
  const stages = asgn.stages || []
  const todayNum = dayNumber(getToday())

  const validDays = stages
    .flatMap(s => [s.startDate, effectiveEta(s)])
    .filter(d => d && d !== 'NA')
    .map(dayNumber)
    .filter(d => d != null)

  const colorFor = key => key === 'success' ? T.success : key === 'primary' ? T.primary
    : key === 'blocked' ? '#7c3aed' : key === 'danger' ? T.danger : '#cbd5e1'

  if (validDays.length === 0) {
    return <EmptyState icon={<CalendarClock size={26} color={T.textLight} />} title="No dates on this timeline" desc="This order's stages don't have start/end dates set yet." />
  }

  const minDay = Math.min(...validDays, todayNum)
  const maxDay = Math.max(...validDays, todayNum)
  const span = Math.max(1, maxDay - minDay)
  const pctForDay = day => ((day - minDay) / span) * 100
  const todayPct = pctForDay(todayNum)

  return (
    <div>
      <FlexRow gap={16} style={{ marginBottom: 16, flexWrap: 'wrap' }}>
        {GANTT_LEGEND.map(([label, key]) => (
          <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 10, height: 10, borderRadius: 3, background: colorFor(key), display: 'inline-block', flexShrink: 0 }} />
            <span style={{ fontSize: 11, fontWeight: 600, color: T.textMuted }}>{label}</span>
          </div>
        ))}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
          <span style={{ width: 1, height: 12, background: T.textLight, display: 'inline-block' }} />
          <span style={{ fontSize: 11, fontWeight: 600, color: T.textMuted }}>Today ({fmtDate(getToday())})</span>
        </div>
      </FlexRow>

      <div style={{ overflowX: 'auto' }}>
        <div style={{ minWidth: 620, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {stages.map((s, i) => {
            const done = isStageDone(s)
            const endDate = effectiveEta(s)
            const hasDates = s.startDate && s.startDate !== 'NA' && endDate
            const overdue = !done && hasDates && stageIsOverdue(s)
            const colorKey = done ? 'success' : s.blocked ? 'blocked' : overdue ? 'danger'
              : stageStatusOf(s) === 'in_progress' ? 'primary' : 'pending'
            const left = hasDates ? pctForDay(dayNumber(s.startDate)) : 0
            const rawWidth = hasDates ? pctForDay(dayNumber(endDate)) - left : 0
            const isMilestone = hasDates && (s.startDate === endDate || rawWidth < 0.6)
            const width = Math.max(1.5, rawWidth)
            const tip = hasDates
              ? `${s.name}: ${fmtDate(s.startDate)}${isMilestone ? '' : ` → ${fmtDate(endDate)}`} · ${stageProgressLabel(s)}`
              : s.name
            return (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0' }}>
                <div
                  title={s.name}
                  style={{ width: 190, flexShrink: 0, fontSize: 12, fontWeight: colorKey === 'primary' ? 700 : 500, color: colorKey === 'primary' ? T.text : T.textMuted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                >
                  {i + 1}. {s.name}
                </div>
                <div style={{ flex: 1, position: 'relative', height: 22, background: '#f8fafc', borderRadius: 5 }}>
                  <div style={{ position: 'absolute', left: `${todayPct}%`, top: -3, bottom: -3, width: 1, background: T.textLight }} />
                  {hasDates ? (
                    isMilestone ? (
                      <div
                        title={tip}
                        style={{ position: 'absolute', left: `calc(${left}% - 5px)`, top: '50%', width: 10, height: 10, background: colorFor(colorKey), borderRadius: 2, transform: 'translateY(-50%) rotate(45deg)' }}
                      />
                    ) : (
                      <div
                        title={tip}
                        style={{ position: 'absolute', left: `${left}%`, width: `${width}%`, top: 3, bottom: 3, minWidth: 6, background: colorFor(colorKey), borderRadius: 4 }}
                      />
                    )
                  ) : (
                    <span style={{ position: 'absolute', left: 6, top: 3, fontSize: 10, color: T.textLight, fontStyle: 'italic' }}>No date</span>
                  )}
                </div>
                <span style={{ fontSize: 10, color: T.textMuted, width: 76, flexShrink: 0, textAlign: 'right', fontFamily: "'JetBrains Mono',monospace" }}>
                  {hasDates ? fmtDate(endDate) : '—'}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

const STAGE_PILL = {
  development: { bg: '#ede9fe', fg: '#5b21b6', bd: '#c4b5fd' },
  replen: { bg: '#ccfbf1', fg: '#0f766e', bd: '#5eead4' },
}
/** A small badge for a style that is not in production (New Product Development or Replen). */
function StagePill({ order }) {
  const t = STAGE_PILL[phaseOf(order)]
  return t ? <span style={{ marginLeft: 6, fontSize: 9.5, fontWeight: 800, padding: '1px 7px', borderRadius: 8, background: t.bg, color: t.fg, border: `1px solid ${t.bd}`, whiteSpace: 'nowrap' }}>{PHASE_LABEL[phaseOf(order)]}</span> : null
}

function GanttModal({ order, asgn, onClose, onOpen }) {
  const multi = (order.assignments || []).length > 1
  return (
    <Modal
      title={order.product}
      subtitle={`${order.id}${multi ? `-${asgn.sub}` : ''} · ${asgn.mfrCompany || 'Manufacturer'} · ${asgn.qty?.toLocaleString() || 0} pcs`}
      size="xxl"
      onClose={onClose}
    >
      <GanttChart asgn={asgn} />
      <FlexRow justify="flex-end" gap={8} style={{ marginTop: 20 }}>
        <Btn variant="secondary" onClick={onClose}>Close</Btn>
        {onOpen && <Btn onClick={() => { onClose(); onOpen(order.id, asgn.mid) }}>Open Order <ArrowRight size={13} style={{ marginLeft: -2 }} /></Btn>}
      </FlexRow>
    </Modal>
  )
}

export function ReportingPage({ onOpen, initialMo }) {
  const { orders: allOrders, masterOrders, currentUser, loading, loadError } = useApp()
  // Every style is here: in production, in New Product Development, or Replen. The stage filter narrows it.
  const [stageFilter, setStageFilter] = useNavState('reports.stage', 'All')
  const orders = useMemo(() => (allOrders || []).filter(o => stageFilter === 'All' || phaseOf(o) === stageFilter), [allOrders, stageFilter])
  const onHold = orders.filter(styleOnHold).length
  const [q, setQ] = useNavState('reports.q', '')
  const [healthFilter, setHealthFilter] = useNavState('reports.health', 'All')
  // Groups start collapsed; a search or filter opens them so results are never hidden.
  const [expanded, setExpanded] = useNavState('reports.expanded', {})
  // Arriving from the dashboard (or Back from a product page) on a specific master order: open just that
  // group and scroll to it.
  const [ganttTarget, setGanttTarget] = useState(null)
  const isBuyer = currentUser?.role === 'buyer'
  const todayNum = dayNumber(getToday())

  // One row per order × manufacturer split, summarizing where it stands.
  const rows = useMemo(() => {
    return (orders || []).flatMap(o => (o.assignments || []).filter(a => a.status !== 'On Hold').map(a => {
      const stages = a.stages || []
      const { done: doneCount, pct } = planProgress(stages)

      // The live action items — what someone is (or should be) doing right now.
      const live = inFlightStages(a, { windowDays: 3650 })
      const blocked = live.filter(({ stage }) => stage.blocked)
      const late = live.filter(({ stage }) => stageIsOverdue(stage))
      const working = live.filter(({ stage }) => stageStatusOf(stage) === 'in_progress')

      // Next thing due that isn't already late.
      const upcoming = live
        .filter(({ stage }) => effectiveEta(stage) && dayNumber(effectiveEta(stage)) >= todayNum)
        .sort((x, y) => dayNumber(effectiveEta(x.stage)) - dayNumber(effectiveEta(y.stage)))[0] || null

      // Delivered splits show the day they were delivered; open ones count down to the current plan's delivery date
      // (the Delivery step's revised date when it moved, else the promised one).
      const delivery = deliveryStatus(o, a)
      const due = splitDue(o, a)
      const deliveryDay = !delivery.delivered && due.date ? dayNumber(due.date) : null
      const daysToDelivery = deliveryDay != null ? deliveryDay - todayNum : null

      // A style before production (New Product Development or Pre-Production) has not started yet (Ankit, 11 Dec 2026).
      const health = delivery.delivered ? 'done'
        : isPreProduction(o) ? 'notstarted'
        : blocked.length ? 'blocked'
        : a.status === 'Delayed' ? 'late'   // the server's rule: an open step or the delivery date has passed
        : (daysToDelivery != null && daysToDelivery <= 7) ? 'risk'
        : 'ontrack'

      // The freshest word on this style, regardless of which stage it's on —
      // the "Updates" half of the Excel sheet's Planned/New/Actual/Updates row.
      const allUpdates = stages.flatMap(s => (s.updates || []).map(u => ({ ...u, stageName: s.name })))
      const lastUpdate = allUpdates.length
        ? allUpdates.reduce((a, b) => new Date(b.at) > new Date(a.at) ? b : a)
        : null

      return { order: o, asgn: a, stages, doneCount, pct, live, blocked, late, working, upcoming, delivery, due, daysToDelivery, health, lastUpdate }
    }))
  }, [orders, todayNum])

  // Styles with no manufacturer yet have no plan to report on, but they are part of what was ordered.
  const unassigned = useMemo(() => {
    const m = q.trim().toLowerCase()
    if (healthFilter !== 'All' && healthFilter !== 'unassigned') return []
    return (orders || []).filter(o => !(o.assignments || []).length)
      .filter(o => !m || o.id.toLowerCase().includes(m) || o.product.toLowerCase().includes(m) || (o.buyerCompany || '').toLowerCase().includes(m))
  }, [orders, q, healthFilter])

  const filtered = useMemo(() => {
    const m = q.trim().toLowerCase()
    return rows.filter(r => {
      if (healthFilter !== 'All' && r.health !== healthFilter) return false
      if (!m) return true
      return r.order.id.toLowerCase().includes(m)
        || r.order.product.toLowerCase().includes(m)
        || (r.order.buyerCompany || '').toLowerCase().includes(m)
        || (r.asgn.mfrCompany || '').toLowerCase().includes(m)
    })
  }, [rows, q, healthFilter])

  // Counted in styles, never factory splits: a style takes its worst factory's state.
  const stats = useMemo(() => {
    const rank = { blocked: 0, late: 1, risk: 2, ontrack: 3, notstarted: 4, done: 5 }
    const worst = new Map()
    for (const r of rows) { const w = worst.get(r.order.id); if (!w || rank[r.health] < rank[w]) worst.set(r.order.id, r.health) }
    const h = [...worst.values()]
    return {
      orders: worst.size + (orders || []).filter(o => !(o.assignments || []).length).length,
      blocked: h.filter(x => x === 'blocked').length,
      late: h.filter(x => x === 'late').length,
      risk: h.filter(x => x === 'risk').length,
      ontrack: h.filter(x => x === 'ontrack' || x === 'done').length,
      notstarted: h.filter(x => x === 'notstarted').length,
    }
  }, [rows])

  const groups = useMemo(() => {
    const map = new Map()
    for (const r of filtered) {
      const moId = r.order.masterOrderId || '__none__'
      const key = `${r.order.buyerId || '__none__'}:${moId}`
      if (!map.has(key)) {
        map.set(key, {
          key, moId,
          buyerCompany: r.order.buyerCompany || 'Unknown customer',
          mo: moId !== '__none__' ? (masterOrders || []).find(m => m.id === moId) : null,
          rows: [],
        })
      }
      map.get(key).rows.push(r)
    }
    for (const o of unassigned) {
      const moId = o.masterOrderId || '__none__'
      const key = `${o.buyerId || '__none__'}:${moId}`
      if (!map.has(key)) map.set(key, { key, moId, buyerCompany: o.buyerCompany || 'Unknown customer', mo: moId !== '__none__' ? (masterOrders || []).find(m => m.id === moId) : null, rows: [] })
      ;(map.get(key).unassigned ??= []).push(o)
    }
    const result = [...map.values()]
    // Worst-first inside a group: blocked, then late, then nearest delivery.
    const rank = { blocked: 0, late: 1, risk: 2, ontrack: 3, notstarted: 4, done: 5 }
    for (const g of result) {
      g.rows.sort((a, b) => (rank[a.health] - rank[b.health])
        || ((a.daysToDelivery ?? 9e9) - (b.daysToDelivery ?? 9e9)))
    }
    // A complete master order (everything delivered, or on hold for over a month) goes below the ones still being made.
    // Counted over all the master order's styles: a style on hold has no row here.
    const allDelivered = g => g.rows.length > 0 && !g.unassigned?.length
      && masterOrderComplete(g.moId === '__none__' ? g.rows.map(r => r.order) : (allOrders || []).filter(o => o.masterOrderId === g.moId))
    result.sort((a, b) => (allDelivered(a) - allDelivered(b))
      || a.buyerCompany.localeCompare(b.buyerCompany)
      || new Date(b.mo?.createdAt || 0) - new Date(a.mo?.createdAt || 0))
    return result
  }, [filtered, unassigned, masterOrders, allOrders])

  const handledMo = useRef(null)
  useEffect(() => {
    if (!initialMo || handledMo.current === initialMo) return
    const hit = groups.filter(g => g.moId === initialMo)
    if (!hit.length) return
    handledMo.current = initialMo // once per target, not again on every filter change
    setExpanded(Object.fromEntries(hit.map(g => [g.key, true])))
    const t = setTimeout(() => document.getElementById(`rp-group-${initialMo}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 80)
    return () => clearTimeout(t)
  }, [initialMo, groups.length])

  // Both downloads export what is on screen (the filtered rows), built from one model.
  const exportModel = () => reportModel(filtered, { masterOrders, isBuyer, healthLabel: h => HEALTH[h].label, summaryText: rowCallout })
  const exportCsv = () => downloadCsv(summaryCsvRows(exportModel()), `order-status-${getToday()}.csv`)
  const [exporting, setExporting] = useState(false)
  const exportExcel = async () => {
    if (exporting) return
    setExporting(true)
    try {
      saveBlob(await reportXlsxBlob(exportModel()), `order-status-${getToday()}.xlsx`)
    } catch (err) {
      console.error('Excel export failed', err)
      window.alert('Could not build the Excel file. Please try again, or use the CSV export.')
    } finally { setExporting(false) }
  }

  if (loading) return <LoadingScreen />
  if (loadError) return (
    <Card><EmptyState icon={<AlertTriangle size={26} color={T.textLight} />} title="Could not load report" desc="Check your connection and refresh the page." /></Card>
  )

  return (
    <div>
      <PageHeader
        title="Order Status"
        subtitle={`Where every style stands right now: what's open, what's stuck, what's next${onHold ? `. ${onHold} on hold not included.` : ''}`}
        action={(
          <FlexRow gap={8}>
            <Btn variant="secondary" icon={<Download size={16} />} onClick={exportExcel} disabled={filtered.length === 0 || exporting}>{exporting ? 'Preparing…' : 'Export to Excel'}</Btn>
            <Btn variant="secondary" onClick={exportCsv} disabled={filtered.length === 0}>CSV</Btn>
          </FlexRow>
        )}
      />

      <div style={{ gap: 12, marginBottom: 14 }} className="grid-responsive-6">
        <StatCard icon={<Package size={19} color={T.primary} />} label="Live styles" value={stats.orders} color={T.primary} />
        <StatCard icon={<Ban size={19} color={T.danger} />} label="Blocked" value={stats.blocked} color={T.danger} />
        <StatCard icon={<CircleDot size={19} color={T.danger} />} label="Delayed" value={stats.late} color={T.danger} />
        <StatCard icon={<AlertTriangle size={19} color={T.warning} />} label="At risk" value={stats.risk} color={T.warning} />
        <StatCard icon={<CheckCircle2 size={19} color={T.success} />} label="On track" value={stats.ontrack} color={T.success} />
        <StatCard icon={<Clock size={19} color={T.textMuted} />} label="Yet to start" value={stats.notstarted} color={T.textMuted} />
      </div>

      <FlexRow gap={8} style={{ marginBottom: 14, flexWrap: 'wrap' }}>
        <div style={{ position: 'relative', flex: '1 1 220px', minWidth: 0 }}>
          <Search size={14} color={T.textLight} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
          <input
            value={q} onChange={e => setQ(e.target.value)}
            placeholder="Search by customer, order ID, style, or manufacturer…"
            style={{ width: '100%', border: `1px solid ${T.border}`, borderRadius: 9, padding: '9px 14px 9px 34px', fontSize: 13, color: T.text, background: T.surface, fontFamily: 'inherit', boxSizing: 'border-box' }}
          />
        </div>
        <select
          value={healthFilter} onChange={e => setHealthFilter(e.target.value)}
          style={{ border: `1px solid ${T.border}`, borderRadius: 9, padding: '9px 12px', fontSize: 13, color: T.text, background: T.surface, fontFamily: 'inherit', cursor: 'pointer' }}
        >
          <option value="All">All styles</option>
          {Object.entries(HEALTH).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select
          value={stageFilter} onChange={e => setStageFilter(e.target.value)} aria-label="Stage"
          style={{ border: `1px solid ${T.border}`, borderRadius: 9, padding: '9px 12px', fontSize: 13, color: T.text, background: T.surface, fontFamily: 'inherit', cursor: 'pointer' }}
        >
          <option value="All">All stages</option>
          {PHASES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </FlexRow>

      {groups.length === 0 ? (
        <Card><EmptyState icon={<BarChart3 size={26} color={T.textLight} />} title={q || healthFilter !== 'All' || stageFilter !== 'All' ? 'No matching styles' : 'No styles yet'} desc={q || healthFilter !== 'All' || stageFilter !== 'All' ? 'Try adjusting the search or filter' : 'Styles show here as soon as they are created'} /></Card>
      ) : groups.map(g => {
        const isOpen = !!expanded[g.key] || !!q || healthFilter !== 'All' || stageFilter !== 'All'
        return (
          <Card key={g.key} pad={false} style={{ marginBottom: 12 }} id={`rp-group-${g.moId}`}>
            <FlexRow
              gap={10}
              onClick={() => setExpanded(p => ({ ...p, [g.key]: !isOpen }))}
              style={{ padding: '10px 16px', background: '#f1f5f9', borderRadius: '12px 12px 0 0', cursor: 'pointer' }}
            >
              <span style={{ color: T.textMuted, transform: isOpen ? 'none' : 'rotate(-90deg)', display: 'inline-flex' }}><ChevronDown size={13} /></span>
              <span style={{ fontSize: 13, fontWeight: 800, color: T.text, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Folder size={13} /> {!isBuyer ? `${g.buyerCompany} - ` : ''}{g.mo?.orderName || (g.moId === '__none__' ? 'Other styles' : g.moId)}
              </span>
              {g.mo?.season && <span style={{ fontSize: 10, fontWeight: 700, color: '#0369a1', background: '#dbeafe', padding: '1px 7px', borderRadius: 4 }}>{g.mo.season}</span>}
              <span style={{ fontSize: 11, color: T.textMuted, marginLeft: 'auto' }}>{(n => `${n} style${n !== 1 ? 's' : ''}`)(new Set(g.rows.map(r => r.order.id)).size + (g.unassigned || []).length)}</span>
            </FlexRow>

            {isOpen && g.rows.length > 0 && (
              <div className="table-scroll rep-scroll">
                <table className="rep-table" style={{ width: '100%', borderCollapse: 'collapse', minWidth: 880 }}>
                  <thead>
                    <tr style={{ background: '#f8fafc' }}>
                      {['Style', 'Progress', 'AI summary', 'Delivery', ''].map(h => (
                        <th key={h} style={{ padding: '9px 14px', textAlign: 'left', fontSize: 10, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.07em', whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map(r => {
                      const tone = HEALTH[r.health]
                      const multi = (r.order.assignments || []).length > 1
                      return (
                        <tr className="rep-row"
                          key={`${r.order.id}-${r.asgn.mid}`}
                          onClick={() => onOpen?.(r.order.id, r.asgn.mid)} role="button" tabIndex={0} onKeyDown={activateOnKey(() => onOpen?.(r.order.id, r.asgn.mid))}
                          style={{ borderTop: `1px solid ${T.border}`, cursor: 'pointer', background: r.health === 'blocked' || r.health === 'late' ? '#fffbfb' : 'transparent' }}
                        >
                          <td className="rep-style" style={{ padding: '10px 14px', minWidth: 230 }}>
                            <FlexRow gap={8}>
                              <ProductThumb order={r.order} size="sm" />
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontSize: 13, fontWeight: 600, color: T.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 190 }}>
                                  {r.order.product}
                                </div>
                                <Mono style={{ fontSize: 10 }}>{r.order.id}{multi ? `-${r.asgn.sub}` : ''}</Mono><StagePill order={r.order} />
                                <div style={{ fontSize: 10, color: T.textLight }}>{r.asgn.mfrCompany || '—'} · {fmtN(r.asgn.qty)} pcs</div>
                              </div>
                            </FlexRow>
                          </td>

                          <td className="rep-progress" style={{ padding: '10px 14px', minWidth: 140 }}>
                            <FlexRow gap={6}>
                              <Chip tone={tone}>{tone.label}</Chip>
                              <span style={{ fontSize: 11, fontWeight: 700, color: T.textMuted }}>{r.pct}%</span>
                            </FlexRow>
                            <div style={{ height: 4, background: '#e2e8f0', borderRadius: 3, marginTop: 5, overflow: 'hidden' }}>
                              <div style={{ width: `${r.pct}%`, height: '100%', background: tone.fg }} />
                            </div>
                            <div style={{ fontSize: 10, color: T.textLight, marginTop: 3 }}>{r.doneCount}/{r.stages.length} steps done</div>
                          </td>

                          <td className="rep-ai" style={{ padding: '10px 14px', minWidth: 300, maxWidth: 420 }}>
                            {(() => {
                              const text = rowCallout(r)
                              return (
                                <div title={text} style={{ display: 'flex', gap: 7, alignItems: 'flex-start', fontSize: 12, lineHeight: 1.45, color: r.health === 'blocked' || r.health === 'late' ? T.danger : T.text }}>
                                  <Sparkles size={12} color="#f97316" style={{ flexShrink: 0, marginTop: 2 }} />
                                  <span style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{text}</span>
                                </div>
                              )
                            })()}
                          </td>

                          <td className="rep-delivery" style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                            <div title={r.health === 'done' ? 'Delivered on' : 'Promised to the customer'} style={{ fontSize: 12, color: T.text, fontFamily: "'JetBrains Mono',monospace" }}>{fmtDate(r.delivery.date)}</div>
                            {r.health !== 'done' && dueDates(r.order).slipped && <div title="Where the plan's Delivery step now lands" style={{ fontSize: 11, fontWeight: 700, color: T.danger }}>Expected {fmtDate(dueDates(r.order).expected)}</div>}
                            {r.health === 'done' && <div style={{ fontSize: 11, fontWeight: 700, color: T.success }}>Delivered</div>}
                            {r.health === 'done' && r.delivery.deliveredQty != null && (
                              <div title="Delivered quantity against the order quantity" style={{ fontSize: 11, fontWeight: 700, color: r.delivery.diff ? '#b45309' : T.textMuted }}>
                                {r.delivery.deliveredQty.toLocaleString('en-IN')} / {(r.delivery.ordered ?? 0).toLocaleString('en-IN')} pcs{r.delivery.diff ? ` (${r.delivery.diff > 0 ? '+' : ''}${r.delivery.diff.toLocaleString('en-IN')})` : ''}
                              </div>
                            )}
                            {r.health === 'done' && r.delivery.deliveredQty == null && !isBuyer && (
                              <div title="Open the order and record how many pieces were delivered" style={{ fontSize: 10, color: T.textLight }}>Qty not recorded</div>
                            )}
                            {r.health !== 'done' && r.daysToDelivery != null && (
                              <div style={{ fontSize: 11, fontWeight: 700, color: r.daysToDelivery < 0 ? T.danger : r.daysToDelivery <= 7 ? '#b45309' : T.textMuted }}>
                                {r.daysToDelivery < 0 ? `Late ${Math.abs(r.daysToDelivery)} day${Math.abs(r.daysToDelivery) === 1 ? '' : 's'}` : `${r.daysToDelivery}d left`}
                              </div>
                            )}
                          </td>

                          <td className="rep-actions" style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <button className="tap-target"
                              onClick={e => { e.stopPropagation(); setGanttTarget({ order: r.order, asgn: r.asgn }) }}
                              title="View timeline" aria-label="View timeline"
                              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, marginRight: 4, display: 'inline-flex', verticalAlign: 'middle', color: T.textMuted }}
                            ><Calendar size={15} /></button>
                            <Btn size="sm" variant="secondary" onClick={e => { e.stopPropagation(); onOpen?.(r.order.id, r.asgn.mid) }}>
                              Dive deeper <ArrowRight size={12} style={{ marginLeft: 2 }} />
                            </Btn>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {isOpen && (g.unassigned || []).map(o => (
              <div key={o.id} role="button" tabIndex={0} onClick={() => onOpen?.(o.id)} onKeyDown={activateOnKey(() => onOpen?.(o.id))}
                style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderTop: `1px solid ${T.border}`, cursor: 'pointer', flexWrap: 'wrap' }}>
                <ProductThumb order={o} />
                <div style={{ flex: 1, minWidth: 160 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: T.text }}>{o.product}{o.styleNumber ? ` (${o.styleNumber})` : ''}</div>
                  <div style={{ fontSize: 10, color: T.textLight }}><Mono style={{ fontSize: 10 }}>{o.id}</Mono><StagePill order={o} /> · {o.totalQty ? `${fmtN(o.totalQty)} pcs` : 'quantity not set'} · No manufacturer yet</div>
                </div>
                <Chip tone={HEALTH.unassigned}>{HEALTH.unassigned.label}</Chip>
                <span style={{ fontSize: 12, color: T.textMuted, fontFamily: "'JetBrains Mono',monospace" }}>{fmtDate(o.delivery)}</span>
              </div>
            ))}
          </Card>
        )
      })}

      {ganttTarget && (
        <GanttModal order={ganttTarget.order} asgn={ganttTarget.asgn} onClose={() => setGanttTarget(null)} onOpen={onOpen} />
      )}
    </div>
  )
}

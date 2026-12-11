import { useState, useEffect } from 'react'
import { DashboardSummary } from '../../components/DashboardSummary.jsx'
import { capsFor } from '../../caps.js'
import { FileIntoStyle } from '../../components/FileIntoStyle.jsx'
import { CustomerActions } from '../../components/CustomerActions.jsx'
import { ShoppingBag, Factory, Package, Siren, Target, Check, Shirt, Layers, ClipboardList, Megaphone, ChevronRight, Building2, Truck, FlaskConical, RefreshCw, Scissors, ArrowRight, Clock } from '../../icons.jsx'
import { T, ST, productionMetrics, productionOrders, developmentOrders, replenOrders, phaseOf, isExpiringSoon, isExpired, getToday, dayNumber, effectiveEta, withBuyerPrefix, fmtDate, styleStatus, masterOrderStatus, masterOrderComplete, inFlightStages } from '../../constants.js'
import { StatCard, Card, Grid, EmptyState, Mono, PageHeader, Badge, Btn, FlexRow, Modal, Select, Textarea, Input, Alert, LoadingScreen, DocCard } from '../../components/ui.jsx'
import { useApp } from '../../context.jsx'

// Orders grouped by their Master Order (in the master orders' own list order), with
// orders lacking a masterOrderId collected into a trailing "No Master Order" group.
function buildOrdersByMasterOrder(orders, masterOrders) {
  const groups = {}
  orders.forEach(o => {
    const key = o.masterOrderId || '__unassigned__'
    ;(groups[key] ??= []).push(o)
  })
  const orderedKeys = masterOrders.map(mo => mo.id).filter(id => groups[id])
  Object.keys(groups).forEach(k => { if (k !== '__unassigned__' && !orderedKeys.includes(k)) orderedKeys.push(k) })
  // A complete master order (everything delivered, or on hold for over a month) goes below the ones still being made
  // (the sort keeps the rest in order).
  const allDelivered = k => masterOrderComplete(groups[k])
  orderedKeys.sort((a, b) => allDelivered(a) - allDelivered(b))
  if (groups.__unassigned__) orderedKeys.push('__unassigned__')

  return orderedKeys.map(key => {
    const mo = masterOrders.find(m => m.id === key)
    return {
      key,
      label: key === '__unassigned__' ? 'No Master Order' : withBuyerPrefix(mo?.orderName || key, groups[key]),
      season: mo?.season || null,
      orders: groups[key],
    }
  })
}

function SectionHeader({ icon, label, count, open, onToggle }) {
  return (
    <button onClick={onToggle}
      style={{ width: '100%', border: 'none', cursor: 'pointer', padding: '14px 18px', fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 10, background: '#fff', textAlign: 'left' }}>
      <span style={{ fontSize: 14, fontWeight: 700, color: T.text, flex: 1, display: 'flex', alignItems: 'center', gap: 8 }}>{icon} {label}</span>
      {count != null && <span style={{ fontSize: 11, fontWeight: 700, color: T.textMuted, background: '#f1f5f9', border: `1px solid ${T.border}`, borderRadius: 10, padding: '2px 9px' }}>{count}</span>}
      <span style={{ color: T.textMuted, transition: 'transform 0.2s', transform: open ? 'rotate(90deg)' : 'rotate(0deg)', flexShrink: 0, display: 'flex' }}><ChevronRight size={14} /></span>
    </button>
  )
}

export function AdminDashboard({ onNavigate, onOpen }) {
  const { orders: allOrders, users, docs, masterOrders, actionItems, currentUser, loading, getDocData, listAllRibbons, createRibbon, updateRibbon, removeRibbon } = useApp()
  // The two sections that answer "what needs me today" open by default — a
  // dashboard that opens as four shut drawers makes the reader work to see
  // state it already knows. Requests/ribbons stay collapsed: they're reference,
  // not triage, and keep the page scannable. Same open-by-default posture
  // ReportingPage already uses.
  // One dashboard for every role; caps decides which sections each sees (see caps.js).
  const caps = capsFor(currentUser)
  // Everything on the dashboard is about styles in production; the ones still being sampled are counted on their own.
  const orders = productionOrders(allOrders)
  const inDevelopment = developmentOrders(allOrders).length
  const inReplen = replenOrders(allOrders).length
  const [openSections, setOpenSections] = useState({ orders: !!caps.isBuyer, actions: false, requests: false, alerts: false, ribbons: false })
  const toggleSection = id => setOpenSections(p => ({ ...p, [id]: !p[id] }))

  // ── Ribbon management state ──
  const [allRibbons, setAllRibbons] = useState([])
  const [ribbonsLoaded, setRibbonsLoaded] = useState(false)
  const [showRibbon, setShowRibbon] = useState(false)
  const [rf, setRf] = useState({ message: '', type: 'info', audience: 'all', expiresAt: '', targetUserIds: [] })
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (currentUser?.role === 'admin' && listAllRibbons) {
      // Expired ribbons are no longer shown to users (the server filters them), so nothing needs
      // deleting here. The page used to remove them for good the moment the dashboard loaded, and
      // since a bare date parses as UTC midnight that happened at 05:30 IST on the expiry date,
      // before the day was over.
      listAllRibbons().then(r => {
        setAllRibbons(r)
        setRibbonsLoaded(true)
      }).catch(() => setRibbonsLoaded(true))
    }
  }, [currentUser, listAllRibbons])

  if (loading) return <LoadingScreen />

  // What customers sent in with no style yet; once Tradio files one into a style it leaves this list.
  // Files sent with a style request wait in Style Requests, not here.
  const buyerRequests = docs.filter(d => d.isActive !== false && ['RFQ', 'tech_pack', 'PO'].includes(d.type) && !d.orderId && !d.masterOrderId && !d.styleRequestId && d.stageIndex == null && users.find(u => String(u.id) === String(d.uploadedBy) && u.role === 'buyer')).sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt))

  const buyers = users.filter(u => u.role === 'buyer' && u.isActive)
  // For a customer or manufacturer the users list is just themselves, so count the other side from their own orders.
  const counterparties = caps.isBuyer
    ? new Set(orders.flatMap(o => (o.assignments || []).map(a => a.mid))).size
    : new Set(orders.map(o => o.buyerId)).size
  const mfrs = users.filter(u => u.role === 'manufacturer' && u.isActive)
  // Alerts: styles that are Delayed, or wholly on hold. One factory on hold while the others work is not an alert.
  const delayed = orders.filter(o => ['Delayed', 'On Hold'].includes(styleStatus(o)))
  const expDocs = docs.filter(d => d.isActive !== false && (isExpiringSoon(d.expiryDate) || isExpired(d.expiryDate)))
  const prod = productionMetrics(orders)
  // A factory's Late count is its styles in production only: New Product Development and Pre-Production are not counted (Ankit, 11 Dec 2026).
  const lateStyles = (caps.isMfr ? orders : allOrders).filter(o => styleStatus(o) === 'Delayed').length
  // Orders by Status lists every style, so styles in New Product Development and Replen show here too (the tiles above count them).
  const ordersByMO = buildOrdersByMasterOrder(allOrders, masterOrders)

  // A factory gets only what is pending on its styles in production (Ankit, 11 Dec 2026); it has no Action Items tab.
  const productionIds = new Set(orders.map(o => o.id))
  const forViewer = o => !caps.isMfr || productionIds.has(o?.id ?? o)
  const myOpenItems = (actionItems || []).filter(a => a.status === 'open' && String(a.assigneeId) === String(currentUser?.id) && (!caps.isMfr || (a.orderId && forViewer(a.orderId)))).map(a => ({ ...a, _kind: 'item' }))
  const todayNum = dayNumber(getToday())

  // TNA stages the logged-in admin is responsible for — one per assignment, its
  // currently active stage only (the first not-yet-complete one), not every future
  // stage still waiting its turn. Surfaced alongside real Action Items in the same
  // widget (see ActionItemsCenter.jsx for the matching read-only view).
  // The same rule as the Action Items page: every step in play (open within 3 days of its dates, overdue, in progress
  // or blocked) on a split that is not delivered or on hold. Steps run in parallel, so not only the first open one.
  const myPendingStages = allOrders.filter(forViewer).flatMap(o => (o.assignments || [])
    .filter(asgn => asgn.status !== 'Delivered' && asgn.status !== 'On Hold')
    .flatMap((asgn, ai) => inFlightStages(asgn, { windowDays: 3, includeOverdue: true }).map(({ stage, index }) => ({ s: stage, o, asgn, ai, si: index }))))
    .filter(({ s }) => s.responsibleId && String(s.responsibleId) === String(currentUser?.id))
    .map(({ s, o, asgn, ai, si }) => ({
      id: `stage:${o.id}:${asgn.mid || ai}:${si}`,
      title: `${s.name} - ${o.product}`,
      buyerCompany: o.buyerCompany,
      eta: effectiveEta(s),
      orderId: o.id,
      priority: 'medium',
      _kind: 'stage',
    }))

  const combinedOpen = [...myOpenItems, ...myPendingStages]
  const overdueItems = combinedOpen.filter(a => a.eta && dayNumber(a.eta) - todayNum < 0)
  const dueTodayItems = combinedOpen.filter(a => a.eta && dayNumber(a.eta) - todayNum === 0)
  const priorityRank = { high: 0, medium: 1, low: 2 }
  const topActionItems = [...combinedOpen].sort((a, b) => {
    const aEta = a.eta ? dayNumber(a.eta) : Infinity, bEta = b.eta ? dayNumber(b.eta) : Infinity
    if (aEta !== bEta) return aEta - bEta
    return priorityRank[a.priority] - priorityRank[b.priority]
  }).slice(0, 5)

  const resetRibbonForm = () => setRf({ message: '', type: 'info', audience: 'all', expiresAt: '', targetUserIds: [] })

  const submitRibbon = async () => {
    if (!rf.message.trim()) return
    setSaving(true)
    try {
      await createRibbon({ message: rf.message.trim(), type: rf.type, audience: rf.audience, expiresAt: rf.expiresAt || null, targetUserIds: rf.targetUserIds.length > 0 ? rf.targetUserIds : undefined })
      const updated = await listAllRibbons()
      setAllRibbons(updated)
      setShowRibbon(false)
      resetRibbonForm()
    } finally { setSaving(false) }
  }

  const toggleRibbon = async (ribbon) => {
    setSaving(true)
    try {
      await updateRibbon(ribbon.id, { isActive: !ribbon.isActive })
      const updated = await listAllRibbons()
      setAllRibbons(updated)
    } finally { setSaving(false) }
  }

  const deleteRibbon = async (id) => {
    setSaving(true)
    try {
      await removeRibbon(id)
      setAllRibbons(p => p.filter(r => r.id !== id))
    } finally { setSaving(false) }
  }

  const audienceLabel = a => ({ all: 'All Users', buyer: 'Buyers Only', manufacturer: 'Manufacturers Only' }[a] || a)
  const typeColors = { urgent: { bg: '#fff1f2', c: '#9f1239', border: '#fecdd3' }, warning: { bg: '#fffbeb', c: '#92400e', border: '#fde68a' }, info: { bg: '#eff6ff', c: '#1e40af', border: '#bfdbfe' } }

  return (
    <div>
      <PageHeader
        title={caps.isAdmin ? 'Admin Dashboard' : 'Dashboard'}
        subtitle={caps.isAdmin ? 'Platform overview, alerts, and ribbon notifications'
          : caps.isBuyer ? 'Your orders, what needs you, and any alerts'
          : 'Your assigned orders, what needs you, and any alerts'} />


      {/* ── Ribbon Publish Modal ── */}
      {showRibbon && (
        <Modal title="Publish Ribbon Notification" subtitle="Only one active ribbon per audience - previous active ribbon will be deactivated" onClose={() => { setShowRibbon(false); resetRibbonForm() }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Textarea label="Message *" value={rf.message} onChange={e => setRf({ ...rf, message: e.target.value })} placeholder="Enter the notification message (max 160 chars)…" hint={`${rf.message.length}/160`} />
            <div className="form-grid-2">
              <Select label="Type" value={rf.type} onChange={e => setRf({ ...rf, type: e.target.value })}>
                <option value="info">Info</option>
                <option value="warning">Warning</option>
                <option value="urgent">Urgent</option>
              </Select>
              <Select label="Audience" value={rf.audience} onChange={e => setRf({ ...rf, audience: e.target.value, targetUserIds: [] })}>
                <option value="all">All Users</option>
                <option value="buyer">Buyers Only</option>
                <option value="manufacturer">Manufacturers Only</option>
              </Select>
            </div>
            {/* Multi-select: target specific users by name */}
            {rf.audience !== 'all' && (() => {
              const targetUsers = users.filter(u => u.role === rf.audience && u.isActive)
              return targetUsers.length > 0 ? (
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 5 }}>Target Specific {rf.audience === 'buyer' ? 'Buyers' : 'Manufacturers'} (optional)</label>
                  <div style={{ border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px', maxHeight: 140, overflowY: 'auto', background: '#f8fafc' }}>
                    {targetUsers.map(u => {
                      const checked = rf.targetUserIds.includes(u.id)
                      return (
                        <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', cursor: 'pointer', borderRadius: 6, background: checked ? T.primaryLight : 'transparent', fontSize: 12, color: T.text }}>
                          <input type="checkbox" checked={checked} onChange={() => {
                            setRf(prev => ({ ...prev, targetUserIds: checked ? prev.targetUserIds.filter(id => id !== u.id) : [...prev.targetUserIds, u.id] }))
                          }} style={{ accentColor: T.primary }} />
                          <span style={{ fontWeight: 600 }}>{u.company}</span>
                          <span style={{ color: T.textMuted }}>({u.name})</span>
                        </label>
                      )
                    })}
                  </div>
                  <div style={{ fontSize: 11, color: T.textLight, marginTop: 3 }}>{rf.targetUserIds.length === 0 ? 'Leave empty to target all ' + (rf.audience === 'buyer' ? 'buyers' : 'manufacturers') : `${rf.targetUserIds.length} selected`}</div>
                </div>
              ) : null
            })()}
            <Input label="Expiry Date (optional)" type="date" value={rf.expiresAt} onChange={e => setRf({ ...rf, expiresAt: e.target.value })} hint="Leave blank for no auto-expiry" />
            <Alert type="info">Publishing will deactivate any existing active ribbon for the same audience.</Alert>
            <FlexRow justify="flex-end" gap={8}>
              <Btn variant="secondary" onClick={() => { setShowRibbon(false); resetRibbonForm() }}>Cancel</Btn>
              <Btn disabled={!rf.message.trim() || rf.message.length > 160 || saving} onClick={submitRibbon}>{saving ? 'Publishing…' : 'Publish Ribbon'}</Btn>
            </FlexRow>
          </div>
        </Modal>
      )}

      {/* ── Stat cards ── grouped under a heading, each tile named by its status; every tile opens the list behind it ── */}
      {(() => {
        const go = (view, params) => () => onNavigate && onNavigate(view, params)
        const openUsers = tab => (currentUser?.adminType === 'master') ? go('users', { tab }) : undefined
        const group = (title, tiles) => (
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.08em', margin: '0 2px 8px' }}>{title}</div>
            <Grid cols={tiles.length} gap={12}>{tiles}</Grid>
          </div>
        )
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18, marginBottom: 22 }}>
            {group('Styles', [
              // What is late comes first, so it is the first thing anyone sees.
              <StatCard key="late" label="Late" value={lateStyles} icon={<Clock size={19} color={lateStyles ? T.danger : T.textMuted} />} bg={lateStyles ? T.dangerBg : '#f1f5f9'} onClick={go('orders', { status: 'Delayed' })} hint="Open the late styles" />,
              <StatCard key="total" label="Total" value={allOrders.length} icon={<Shirt size={19} color={T.primaryDeep} />} bg={T.primaryLight} onClick={go('orders')} hint="Open Orders" />,
              <StatCard key="deliv" label="Delivered" value={prod.stylesDelivered} icon={<Truck size={19} color={T.success} />} bg={T.successBg} onClick={go('reports')} hint="Open Reports" />,
              <StatCard key="prod" label="In production" value={prod.stylesInProduction} note={prod.stylesOnHold ? `incl. ${prod.stylesOnHold} on hold` : undefined} icon={<Scissors size={19} color="#92400e" />} bg="#fef9c3" onClick={go('orders')} hint="Open Orders" />,
              <StatCard key="pre" label="New product development" value={inDevelopment} icon={<FlaskConical size={19} color="#5b21b6" />} bg="#ede9fe" onClick={go('orders', { phase: 'development' })} hint="Open New Product Development" />,
              <StatCard key="replen" label="Pre-Production" value={inReplen} icon={<RefreshCw size={19} color="#0f766e" />} bg="#ccfbf1" onClick={go('orders', { phase: 'replen' })} hint="Open Replen" />,
            ])}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 18 }}>
              {caps.isAdmin && group('Products (pieces)', [
                <StatCard key="pdeliv" label="Delivered" value={prod.productsDelivered.toLocaleString()} icon={<Truck size={19} color={T.success} />} bg={T.successBg} onClick={go('reports')} hint="Open Reports" />,
                <StatCard key="pprod" label="In production" value={prod.productsInProduction.toLocaleString()} icon={<Package size={19} color="#92400e" />} bg="#fef9c3" onClick={go('orders')} hint="Open Orders" />,
              ])}
              {/* A customer does not get a factories tile for now. */}
              {!caps.isBuyer && group(caps.isAdmin ? 'Network' : 'Your customers', caps.isAdmin ? [
                <StatCard key="buyers" label="Customers" value={buyers.length} icon={<Building2 size={19} color="#1d4ed8" />} bg="#dbeafe" onClick={openUsers('buyer')} hint="Open the customers in User Setup" />,
                <StatCard key="mfrs" label="Manufacturers" value={mfrs.length} icon={<Factory size={19} color="#92400e" />} bg="#fef9c3" onClick={openUsers('manufacturer')} hint="Open the manufacturers in User Setup" />,
              ] : [
                <StatCard key="cp" label="Customers" value={counterparties} icon={<Building2 size={19} color="#1d4ed8" />} bg="#dbeafe" />,
              ])}
            </div>
          </div>
        )
      })()}

      {/* A customer starts its requests here, under its numbers: Order replen and New product development. */}
      {caps.isBuyer && <CustomerActions />}

      <DashboardSummary />

      {/* ── Orders by Status — one overall status per Master Order, not a per-item breakdown ── */}
      <Card pad={false} style={{ marginBottom: 14 }}>
        <SectionHeader icon={<Package size={15} />} label="Orders by Status" count={null} open={openSections.orders} onToggle={() => toggleSection('orders')} />
        {openSections.orders && (
          <div style={{ padding: '0 18px 18px' }}>
            {ordersByMO.length === 0 ? <EmptyState icon={<Package size={26} color={T.textLight} />} title="No orders yet" desc="" /> : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {ordersByMO.map(group => {
                  // The same rule as every screen: Delayed if any style is, On Hold only if every live style is.
                  const overallStatus = masterOrderStatus(group.orders)
                  const st = ST[overallStatus] || { bg: '#f1f5f9', c: '#475569' }
                  return (
                    <div key={group.key}
                      onClick={() => onNavigate && (group.key === '__unassigned__' ? onNavigate('orders', { mo: '__none__' }) : onNavigate('master_order', { mo: group.key }))}
                      style={{ border: `1px solid ${T.border}`, borderRadius: 10, padding: '12px 14px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12, transition: 'all 0.15s', background: T.surface }}
                      onMouseEnter={e => { e.currentTarget.style.background = st.bg; e.currentTarget.style.borderColor = st.c + '55' }}
                      onMouseLeave={e => { e.currentTarget.style.background = T.surface; e.currentTarget.style.borderColor = T.border }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 700, color: T.text, flex: 1 }}>{group.label}{group.season ? ` · ${group.season}` : ''}</span>
                      <span style={{ fontSize: 11, fontWeight: 600, color: T.textMuted, whiteSpace: 'nowrap' }}>{group.orders.length} style{group.orders.length !== 1 ? 's' : ''}{(() => {
                        // Say how many are still in New Product Development or Replen, so they are not lost in the count.
                        const npd = group.orders.filter(o => phaseOf(o) === 'development').length
                        const rep = group.orders.filter(o => phaseOf(o) === 'replen').length
                        return npd || rep ? ` (${[npd ? `${npd} NPD` : '', rep ? `${rep} Pre-Production` : ''].filter(Boolean).join(', ')})` : ''
                      })()}</span>
                      {/* A customer sees its master orders here without a status (no "Delayed" on its own home page); Tradio and factories keep it. */}
                      {!caps.isBuyer && <span style={{ padding: '3px 12px', borderRadius: 20, fontSize: 11, fontWeight: 700, background: st.bg, color: st.c, border: `1px solid ${st.c}22`, whiteSpace: 'nowrap' }}>{overallStatus}</span>}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </Card>

      {/* ── Action Items Summary ── */}
      <Card style={{ marginBottom: 14 }}>
        <FlexRow justify="space-between" onClick={() => toggleSection('actions')} style={{ marginBottom: openSections.actions ? 14 : 0, cursor: 'pointer' }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: T.text, display: 'flex', alignItems: 'center', gap: 7 }}>
            <span style={{ color: T.textMuted, transition: 'transform 0.2s', transform: openSections.actions ? 'rotate(90deg)' : 'rotate(0deg)', display: 'flex' }}><ChevronRight size={14} /></span>
            <Target size={15} /> My Action Items
            <span style={{ fontSize: 11, fontWeight: 700, color: T.textMuted, background: '#f1f5f9', border: `1px solid ${T.border}`, borderRadius: 10, padding: '2px 9px' }}>{combinedOpen.length}</span>
          </span>
          {caps.seeActionItems && <Btn size="sm" variant="secondary" onClick={e => { e.stopPropagation(); onNavigate && onNavigate('action_items') }} icon={<ArrowRight size={13} />}>Open Action Items</Btn>}
        </FlexRow>
        {!openSections.actions ? null : combinedOpen.length === 0 ? (
          <EmptyState icon={<Check size={26} color={T.success} strokeWidth={2.5} />} compact title="All caught up" desc="No open action items assigned to you" />
        ) : (
          <>
            <FlexRow gap={10} style={{ marginBottom: 14, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 11, fontWeight: 700, padding: '4px 10px', borderRadius: 8, background: '#f1f5f9', color: T.textMuted, border: `1px solid ${T.border}` }}>{combinedOpen.length} open</div>
              {overdueItems.length > 0 && <div style={{ fontSize: 11, fontWeight: 700, padding: '4px 10px', borderRadius: 8, background: T.dangerBg, color: T.danger, border: `1px solid ${T.dangerBorder}` }}>{overdueItems.length} overdue</div>}
              {dueTodayItems.length > 0 && <div style={{ fontSize: 11, fontWeight: 700, padding: '4px 10px', borderRadius: 8, background: T.warningBg, color: T.warning, border: `1px solid ${T.warningBorder}` }}>{dueTodayItems.length} due today</div>}
            </FlexRow>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {topActionItems.map(item => {
                const overdue = item.eta && dayNumber(item.eta) - todayNum < 0
                return (
                  <div key={item.id} onClick={() => item._kind === 'stage' || !caps.seeActionItems ? (onOpen && onOpen(item.orderId)) : (onNavigate && onNavigate('action_items'))}
                    style={{ border: `1px solid ${overdue ? T.dangerBorder : T.border}`, borderRadius: 8, padding: '8px 12px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10, background: overdue ? T.dangerBg : '#fafbfc' }}>
                    {item._kind === 'stage' && <span style={{ fontSize: 9, fontWeight: 800, color: T.primaryDark, background: T.primaryLight, padding: '1px 6px', borderRadius: 4 }}>TNA</span>}
                    <span style={{ fontSize: 12, fontWeight: 600, color: T.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</span>
                    <span style={{ fontSize: 11, color: T.textMuted, whiteSpace: 'nowrap' }}>{item.buyerCompany || 'Internal'}</span>
                    {item.eta && <span style={{ fontSize: 10, fontWeight: 700, color: overdue ? T.danger : T.textMuted, whiteSpace: 'nowrap' }}>{fmtDate(item.eta)}</span>}
                  </div>
                )
              })}
            </div>
          </>
        )}
      </Card>

      {caps.seeBuyerRequests && (<>
      {/* ── Buyer Requests ── */}
      <Card pad={false} style={{ marginBottom: 14 }}>
        <SectionHeader icon={<ClipboardList size={15} />} label="Buyer Requests" count={buyerRequests.length} open={openSections.requests} onToggle={() => toggleSection('requests')} />
        {openSections.requests && (
          <div style={{ padding: '0 18px 18px' }}>
            {buyerRequests.length === 0 ? (
              <EmptyState icon={<ClipboardList size={26} color={T.textLight} />} compact title="No buyer requests yet" desc="RFQs, tech packs and POs customers send in will appear here, until they are filed into a style" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                {buyerRequests.map(d => <div key={d.id}><DocCard doc={d} users={users} onGetData={getDocData} /><FileIntoStyle doc={d} /></div>)}
              </div>
            )}
          </div>
        )}
      </Card>
      </>)}

      {/* ── Active Alerts ── */}
      <div id="dash-alerts" />
      <Card pad={false} style={{ marginBottom: 14 }}>
        <SectionHeader icon={<Siren size={15} />} label="Alerts" count={delayed.length + expDocs.length} open={openSections.alerts} onToggle={() => toggleSection('alerts')} />
        {openSections.alerts && (
          <div style={{ padding: '0 18px 18px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {delayed.map(o => (
                <div key={o.id} style={{ background: T.dangerBg, border: `1px solid ${T.dangerBorder}`, borderRadius: 8, padding: '8px 12px' }}>
                  <Mono style={{ fontSize: 10 }}>{o.id}</Mono>
                  <div style={{ fontSize: 12, color: T.danger, marginTop: 2 }}>{o.product} - {styleStatus(o)}</div>
                </div>
              ))}
              {expDocs.map(d => (
                <div key={d.id} style={{ background: T.warningBg, border: `1px solid ${T.warningBorder}`, borderRadius: 8, padding: '8px 12px' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: T.warning }}>{d.name}</div>
                  <div style={{ fontSize: 11, color: '#92400e' }}>{isExpired(d.expiryDate) ? 'Expired' : 'Expiring soon'} - {fmtDate(d.expiryDate)}</div>
                </div>
              ))}
              {delayed.length === 0 && expDocs.length === 0 && <EmptyState icon={<Check size={26} color={T.success} strokeWidth={2.5} />} title="No active alerts" desc="All orders and documents are in good standing" />}
            </div>
          </div>
        )}
      </Card>

      {caps.seeRibbonsAdmin && (<>
      {/* ── Ribbon Notifications ── */}
      <Card pad={false} style={{ marginBottom: 14 }}>
        <SectionHeader icon={<Megaphone size={15} />} label="Ribbons" count={allRibbons.length} open={openSections.ribbons} onToggle={() => toggleSection('ribbons')} />
        {openSections.ribbons && (
          <div style={{ padding: '0 18px 18px' }}>
            <FlexRow justify="flex-end" style={{ marginBottom: 14 }}>
              <Btn onClick={() => setShowRibbon(true)} icon={<Megaphone size={13} />} size="sm">Publish Ribbon</Btn>
            </FlexRow>
            {!ribbonsLoaded ? (
              <div style={{ padding: 24, textAlign: 'center', color: T.textMuted, fontSize: 13 }}>Loading ribbons…</div>
            ) : allRibbons.length === 0 ? (
              <EmptyState icon={<Megaphone size={26} color={T.textLight} />} compact title="No ribbons published" desc="Publish a ribbon notification to display a banner to your users" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {allRibbons.map(r => {
                  const tc = typeColors[r.type] || typeColors.info
                  const expired = r.expiresAt && new Date(r.expiresAt) < new Date()
                  const isActive = r.isActive && !expired
                  return (
                    <div key={r.id} style={{ border: `1px solid ${isActive ? tc.border : T.border}`, borderRadius: 10, padding: '14px 16px', background: isActive ? tc.bg : '#f8fafc', opacity: !r.isActive || expired ? 0.65 : 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 600, color: T.text, marginBottom: 8, wordBreak: 'break-word', lineHeight: 1.4 }}>{r.message}</div>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                            <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 10, background: tc.bg, color: tc.c, border: `1px solid ${tc.border}` }}>{r.type}</span>
                            <span style={{ fontSize: 11, color: T.textMuted, padding: '2px 0' }}>{audienceLabel(r.audience)}</span>
                            <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 10, background: isActive ? T.successBg : '#e2e8f0', color: isActive ? T.success : T.textLight, border: `1px solid ${isActive ? T.successBorder : T.border}` }}>
                              {expired ? 'Expired' : r.isActive ? 'Active' : 'Inactive'}
                            </span>
                            {r.expiresAt && <span style={{ fontSize: 10, color: T.textMuted }}>Expires {fmtDate(r.expiresAt)}</span>}
                          </div>
                        </div>
                        <FlexRow gap={6} style={{ flexShrink: 0, alignSelf: 'center' }}>
                          <Btn size="sm" variant={r.isActive ? 'warning' : 'success'} disabled={saving} onClick={() => toggleRibbon(r)}>
                            {r.isActive ? 'Deactivate' : 'Activate'}
                          </Btn>
                          <Btn size="sm" variant="danger" disabled={saving} onClick={() => deleteRibbon(r.id)}>Delete</Btn>
                        </FlexRow>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </Card>
      </>)}
    </div>
  )
}

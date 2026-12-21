import { useState, useEffect, useRef, useCallback, Fragment } from 'react'
import { CheckCircle2, AlertTriangle } from './icons.jsx'
import { AppProvider, useApp } from './context.jsx'
import { Shell } from './components/Shell.jsx'
import { LoginPage } from './pages/LoginPage.jsx'
import { BuyerSubmitReq } from './pages/buyer/BuyerSubmitReq.jsx'
import { AdminDashboard } from './pages/admin/AdminDashboard.jsx'
import { AdminOrders } from './pages/admin/AdminOrders.jsx'
import { AdminOrderDetail } from './pages/admin/AdminOrderDetail.jsx'
import { MasterOrderPage } from './pages/admin/MasterOrderPage.jsx'
import { AdminDocuments } from './pages/admin/AdminDocuments.jsx'
import { AdminAuditLog } from './pages/admin/AdminAuditLog.jsx'
import { UserSetup } from './pages/admin/UserSetup.jsx'
import { KriyaaPage } from './pages/admin/KriyaaPage.jsx'
import { ReviewQueuePage } from './pages/admin/ReviewQueuePage.jsx'
import { PartnersPage } from './pages/admin/PartnersPage.jsx'
import { StyleRequestsPage } from './pages/admin/StyleRequestsPage.jsx'
import { PartnerDetailPage } from './pages/admin/PartnerDetailPage.jsx'
import { VisitsPage } from './pages/admin/VisitsPage.jsx'
import { QcBookingPage } from './pages/admin/QcBookingPage.jsx'
import { FieldUpdatesPage } from './pages/admin/FieldUpdatesPage.jsx'
import { FactoriesPage } from './pages/coordinator/FactoriesPage.jsx'
import { FactoryOrdersPage } from './pages/coordinator/FactoryOrdersPage.jsx'
import { FactoryProductsPage } from './pages/coordinator/FactoryProductsPage.jsx'
import { masterOrderTarget } from './coordinatorStyles.js'
import { capsFor } from './caps.js'
import { LiveRefresh } from './components/LiveRefresh.jsx'
import { KriyaaChatProvider } from './kriyaaChatContext.jsx'
import { ReportingPage } from './pages/shared/ReportingPage.jsx'
import { ActionItemsPage } from './pages/shared/ActionItemsPage.jsx'
import { authApi } from './api.js'
import { NavEntryContext } from './navState.js'
import { T } from './constants.js'
import { Input, Btn, ToastProvider } from './components/ui.jsx'

function ForceChangePassword() {
  const { logout } = useApp()
  const [cur, setCur]   = useState('')
  const [nw, setNw]     = useState('')
  const [conf, setConf] = useState('')
  const [err, setErr]   = useState('')
  const [ok, setOk]     = useState(false)
  const [busy, setBusy] = useState(false)

  const submit = async e => {
    e.preventDefault()
    if (nw.length < 8 || !/[A-Z]/.test(nw) || !/[a-z]/.test(nw) || !/[0-9]/.test(nw) || !/[^A-Za-z0-9]/.test(nw)) {
      setErr('Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character.')
      return
    }
    if (nw !== conf)   { setErr('Passwords do not match.'); return }
    setBusy(true); setErr('')
    try {
      await authApi.changePassword(cur, nw)
      setOk(true)
      setTimeout(logout, 2000)
    } catch (e) {
      setErr(e?.message || 'Failed to change password. Check your current password.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ minHeight: '100vh', background: T.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: T.surface, borderRadius: 14, border: `1px solid ${T.border}`, padding: 32, width: '100%', maxWidth: 400, boxShadow: '0 8px 32px rgba(0,0,0,0.08)' }}>
        <div style={{ fontSize: 20, fontWeight: 800, color: T.text, marginBottom: 6 }}>Set your password</div>
        <div style={{ fontSize: 13, color: T.textMuted, marginBottom: 24 }}>You must change your temporary password before continuing.</div>
        {ok ? (
          <div style={{ color: T.success, fontWeight: 600, textAlign: 'center', padding: '16px 0', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}><CheckCircle2 size={16} /> Password changed - redirecting to login…</div>
        ) : (
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Input label="Current (temporary) password" type="password" value={cur} onChange={e => { setCur(e.target.value); setErr('') }} required />
            <Input label="New password" type="password" value={nw} onChange={e => { setNw(e.target.value); setErr('') }} required />
            <Input label="Confirm new password" type="password" value={conf} onChange={e => { setConf(e.target.value); setErr('') }} required />
            {err && <div style={{ fontSize: 12, color: T.danger, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 5 }}><AlertTriangle size={13} /> {err}</div>}
            <Btn type="submit" block disabled={busy}>{busy ? 'Saving…' : 'Set Password'}</Btn>
            <button type="button" onClick={logout} style={{ background: 'none', border: 'none', fontSize: 12, color: T.textLight, cursor: 'pointer', fontFamily: 'inherit' }}>Sign out instead</button>
          </form>
        )}
      </div>
    </div>
  )
}

function Inner() {
  const { currentUser: user, loading, orders } = useApp()
  const [view, setView] = useState('dashboard')
  const [selOid, setSelOid] = useState(null)
  const [selMid, setSelMid] = useState(null)
  const [ordersStatus, setOrdersStatus] = useState(null)
  const [ordersPhase, setOrdersPhase] = useState(null)   // 'production' | 'development' to open the Orders page on
  const [ordersNewStyle, setOrdersNewStyle] = useState(false) // open Create Style for ordersMo on arrival
  const [usersTab, setUsersTab] = useState(null) // User Setup opens on this tab ('buyer', 'manufacturer')
  const [ordersMo, setOrdersMo] = useState(null)     // master order to open on the Orders page
  const [reportsMo, setReportsMo] = useState(null)   // master order to open on the Reports page
  const [selMo, setSelMo] = useState(null)           // master order open on its own page
  const [selPartner, setSelPartner] = useState(null)  // partner open on its detail page (admins only)
  const [selFactory, setSelFactory] = useState(null)  // a coordinator's factory, and the client open within it
  const [selClient, setSelClient] = useState(null)

  // ── Navigation with real history ──
  // Every screen change is a snapshot pushed onto a stack that is mirrored into the browser's own
  // history, so the in-app Back buttons AND the browser's Back/Forward return you to exactly where
  // you came from. Before leaving a list for an order, that list's snapshot is stamped with the
  // order's master order, so coming back re-opens (and scrolls to) the group you were in.
  const hist = useRef({ stack: [], idx: -1 })
  // A step to open straight away on the style's page (from a Field Updates card). Used once, then forgotten, so Back
  // and Forward do not reopen it.
  const stageOnce = useRef(null)
  const [navKey, setNavKey] = useState(0) // changes with every history step, so each screen opens fresh from its own entry
  // Where a session starts: a coordinator at his factories, everyone else at the dashboard.
  const isCoord = user?.role === 'coordinator'
  const BLANK = { view: isCoord ? 'factories' : 'dashboard', selOid: null, selMid: null, ordersStatus: null, ordersMo: null, ordersPhase: null, reportsMo: null, selPartner: null, selFactory: null, selClient: null }
  const apply = useCallback(s => {
    setView(s.view); setSelOid(s.selOid); setSelMid(s.selMid)
    setOrdersStatus(s.ordersStatus); setOrdersMo(s.ordersMo); setOrdersPhase(s.ordersPhase ?? null); setOrdersNewStyle(!!s.ordersNewStyle); setUsersTab(s.usersTab ?? null); setReportsMo(s.reportsMo); setSelMo(s.selMo ?? null); setSelPartner(s.selPartner ?? null); setSelFactory(s.selFactory ?? null); setSelClient(s.selClient ?? null)
    setNavKey(k => k + 1)
  }, [])
  // The entry being shown, which holds what its screen remembers (navState.js) and how far it was scrolled.
  const currentEntry = useCallback(() => hist.current.stack[hist.current.idx], [])
  const mainEl = () => document.querySelector('main.main-content')
  const saveScroll = () => { const e = currentEntry(); const m = mainEl(); if (e && m) e.scroll = m.scrollTop }
  // The screen fills in after it mounts (lists load), so keep trying until the saved position can be reached.
  const restoreScroll = top => {
    const t0 = Date.now()
    const tick = () => {
      const m = mainEl()
      if (!m) return
      m.scrollTop = top
      if (Math.abs(m.scrollTop - top) <= 2 || Date.now() - t0 > 1500) return
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }
  const go = useCallback(next => {
    const h = hist.current
    const snap = { ...BLANK, ...next }
    saveScroll()
    h.stack = h.stack.slice(0, h.idx + 1); h.stack.push(snap); h.idx = h.stack.length - 1
    window.history.pushState({ nav: h.idx }, '')
    apply(snap)
    restoreScroll(0) // a new screen opens at the top, not wherever the last one was scrolled to
    // Create Style opens once on arrival: coming Back or Forward to this screen later shows the list only.
    if (snap.ordersNewStyle) h.stack[h.idx] = { ...snap, ordersNewStyle: false }
  }, [apply])
  const goBack = useCallback(fallback => {
    if (hist.current.idx > 0) window.history.back()
    else go(fallback || { view: 'orders' })
  }, [go])

  // Start at the dashboard on login or session restore, with a fresh history.
  useEffect(() => {
    if (!user?.id) return
    hist.current = { stack: [{ ...BLANK }], idx: 0 }
    window.history.replaceState({ nav: 0 }, '')
    apply({ ...BLANK })
  }, [user?.id, apply])

  // Browser Back / Forward move along the same stack.
  useEffect(() => {
    const onPop = e => {
      const i = e.state?.nav
      const h = hist.current
      if (typeof i === 'number' && h.stack[i]) { saveScroll(); h.idx = i; apply(h.stack[i]); restoreScroll(h.stack[i].scroll || 0) }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [apply])

  if (loading && !user) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: T.bg }}>
        <div style={{ fontSize: 14, color: T.textMuted }}>Loading…</div>
      </div>
    )
  }

  if (!user) return <LoginPage />

  if (user.mustChangePw) return <ForceChangePassword />

  const navTo = (v, params) => go({
    view: v,
    ordersStatus: params?.status ?? null,
    ordersPhase: v === 'orders' ? (params?.phase ?? null) : null,
    ordersNewStyle: v === 'orders' && !!params?.newStyle,
    usersTab: v === 'users' ? (params?.tab ?? null) : null,
    ordersMo: v === 'orders' ? (params?.mo ?? null) : null,
    reportsMo: v === 'reports' ? (params?.mo ?? null) : null,
    selMo: v === 'master_order' ? (params?.mo ?? null) : null,
    selPartner: v === 'partner_detail' ? (params?.id ?? null) : null,
    selFactory: params?.factoryId ?? null,
    selClient: params?.clientId ?? null,
  })
  const openMo = id => navTo('master_order', { mo: id })
  const openOrder = (id, mid, stageIndex) => {
    stageOnce.current = Number.isInteger(stageIndex) && mid ? { id, stageIndex } : null
    // Remember which master order we are leaving from, so Back re-opens that group.
    const h = hist.current
    const here = h.stack[h.idx]
    const mo = orders?.find(o => o.id === id)?.masterOrderId || '__none__'
    if (here) { if (here.view === 'orders') here.ordersMo = mo; if (here.view === 'reports') here.reportsMo = mo }
    go({ view: 'order_detail', selOid: id, selMid: mid ? String(mid) : null })
  }

  const renderView = () => {
    // A coordinator has his own screens and no others (the server refuses him the rest).
    if (isCoord) {
      const home = { view: 'factories' }
      const openFactory = factoryId => navTo('factory_orders', { factoryId })
      if (view === 'factory_orders' && selFactory) return <FactoryOrdersPage factoryId={selFactory} onBack={() => goBack(home)} onOpenClient={clientId => navTo('factory_products', { factoryId: selFactory, clientId })} />
      if (view === 'factory_products' && selFactory && selClient) return <FactoryProductsPage factoryId={selFactory} clientId={selClient} focusMo={selMo} onBack={() => goBack({ view: 'factory_orders', selFactory })} onOpen={id => openOrder(id, selFactory)} />
      // A master order (from the search, or the button on a style's page) opens as its client's products at a factory.
      const openMoForCoord = (moId, preferFactory) => { const to = masterOrderTarget(orders, moId, preferFactory); if (to) go({ view: 'factory_products', selFactory: to.factoryId, selClient: to.clientId, selMo: moId }) }
      if (view === 'master_order' && selMo) { const to = masterOrderTarget(orders, selMo); if (to) return <FactoryProductsPage factoryId={to.factoryId} clientId={to.clientId} focusMo={selMo} onBack={() => goBack(home)} onOpen={id => openOrder(id, to.factoryId)} /> }
      if (view === 'order_detail' && selOid) return <AdminOrderDetail orderId={selOid} initialMid={selMid} onOpenMo={moId => openMoForCoord(moId, selMid)} onOpenOrder={openOrder} onBack={() => goBack(home)} />
      return <FactoriesPage onOpenFactory={openFactory} onOpenOrder={openOrder} />
    }

    // Action Items and the daily update are one page now — the same job, split
    // across two screens. Shared by all three roles; it scopes rows to what the
    // viewer may act on, and the server enforces the same boundary.
    if ((view === 'action_items' || view === 'daily') && capsFor(user).seeActionItems) return <ActionItemsPage onOpen={openOrder} onNavigate={navTo} />

    // One set of screens for every role. Each reads only what the server returns for the
    // signed-in user, and hides the controls that role cannot use (see caps.js).
    if (view === 'dashboard') return <AdminDashboard onNavigate={navTo} onOpen={openOrder} />
    if (view === 'kriyaa') return <KriyaaPage />
    if (view === 'orders') return <AdminOrders key={`o:${ordersMo || 'all'}:${ordersPhase || ''}`} onOpen={openOrder} onOpenMo={openMo} initialStatus={ordersStatus} initialMo={ordersMo} initialPhase={ordersPhase} openWizardFor={ordersNewStyle ? ordersMo : null} />
    if (view === 'master_order' && selMo) return <MasterOrderPage moId={selMo} onOpen={openOrder} onNavigate={navTo} onBack={() => goBack({ view: 'orders', ordersMo: selMo })} />
    if (view === 'order_detail' && selOid) return <AdminOrderDetail orderId={selOid} initialMid={selMid} initialStage={stageOnce.current?.id === selOid ? stageOnce.current.stageIndex : null} onInitialStageUsed={() => { stageOnce.current = null }} onOpenMo={openMo} onOpenOrder={openOrder} onBack={() => goBack({ view: 'orders', ordersMo: orders?.find(o => o.id === selOid)?.masterOrderId || '__none__' })} />
    if (view === 'documents') return <AdminDocuments />
    if (view === 'reports') return <ReportingPage key={`r:${reportsMo || 'all'}`} onOpen={openOrder} initialMo={reportsMo} />
    if (user.role === 'buyer' && view === 'submit_req') return <BuyerSubmitReq />
    if (user.role === 'admin') {
      if (view === 'review') return <ReviewQueuePage />
      if (view === 'audit') return <AdminAuditLog />
      if (view === 'style_requests' && capsFor(user).seeStyleRequests) return <StyleRequestsPage onOpen={openOrder} onOpenMo={openMo} />
      if (view === 'users' && user.adminType === 'master') return <UserSetup key={usersTab || 'all'} initialTab={usersTab} />
      // The Partner Directory is admin-only sourcing data; capsFor gates it here and the server refuses every other role.
      if (view === 'partners' && capsFor(user).seePartners) return <PartnersPage onNavigate={navTo} />
      if (view === 'visits' && capsFor(user).seeVisits) return <VisitsPage onNavigate={navTo} />
      if (view === 'qc_booking' && capsFor(user).seeQcBooking) return <QcBookingPage onOpenOrder={openOrder} />
      if (view === 'field_updates' && capsFor(user).seeFieldUpdates) return <FieldUpdatesPage onOpenStyle={openOrder} />
      if (view === 'partner_detail' && selPartner && capsFor(user).seePartners) return <PartnerDetailPage key={selPartner} partnerId={selPartner} onNavigate={navTo} onBack={() => goBack({ view: 'partners' })} />
    }
    return <div style={{ textAlign: 'center', padding: '60px', color: T.textLight }}>Page not found</div>
  }

  return (
    <KriyaaChatProvider>
      <LiveRefresh />
      <Shell view={view} setView={navTo} onOpenOrder={openOrder}>
        <NavEntryContext.Provider value={currentEntry}>
          <Fragment key={navKey}>{renderView()}</Fragment>
        </NavEntryContext.Provider>
      </Shell>
    </KriyaaChatProvider>
  )
}

export default function App() {
  return (
    <ToastProvider>
      <AppProvider>
        <Inner />
      </AppProvider>
    </ToastProvider>
  )
}

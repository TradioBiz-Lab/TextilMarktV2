import {
  ClipboardList, ShoppingCart, Ruler, Wallet, Mail, FileText, ShieldCheck, Search,
  FlaskConical, Leaf, ShieldPlus, Package, Layers, CheckCircle2, Palette, Settings2,
  Scissors, Shirt, Trophy, Truck, Factory, Camera, Receipt, ListChecks } from './icons.jsx'

// Legacy status flow (kept for admin/mfr pages not yet migrated)
export const STATUS_FLOW = [
  'Order Confirmed', 'Material Sourcing', 'In Production',
  'Quality Inspection', 'Packaging', 'Ready to Ship', 'In Transit', 'Delivered',
]
export const ALL_ST = [...STATUS_FLOW, 'On Hold', 'Delayed']

// Default production stages — admin can define custom stages per order
export const DEFAULT_STAGE_NAMES = [
  'Lab Dip Approval', 'PP Sample',
  'Material Sourcing', 'Knitting', 'Dyeing', 'Processing',
  'Cutting', 'Stitching', 'Finishing', 'Packing', 'QC', 'Dispatch', 'Delivery',
]

// BRD §4 — Order-level status overlay (4 values, stored on assignment.status)
export const ORDER_STATUSES = ['Processing', 'On Hold', 'Delayed', 'Delivered']

export const ST = {
  // Legacy
  'Order Confirmed':    { bg: '#dbeafe', c: '#1d4ed8' },
  'Material Sourcing':  { bg: '#ede9fe', c: '#6d28d9' },
  'In Production':      { bg: '#fef9c3', c: '#92400e' },
  'Quality Inspection': { bg: '#ffedd5', c: '#c2410c' },
  'Packaging':          { bg: '#cffafe', c: '#0e7490' },
  'Ready to Ship':      { bg: '#e0e7ff', c: '#3730a3' },
  'In Transit':         { bg: '#ccfbf1', c: '#0f766e' },
  // Current 4-value system
  'Processing': { bg: '#dbeafe', c: '#1d4ed8' },
  'Delivered':  { bg: '#dcfce7', c: '#15803d' },
  'On Hold':    { bg: '#f1f5f9', c: '#475569' },
  'Delayed':    { bg: '#fee2e2', c: '#b91c1c' },
  'Not assigned': { bg: '#f1f5f9', c: '#475569' },
  // Reporting page — schedule-derived status per line item (distinct from the 4-value overlay above)
  'On Track':   { bg: '#dcfce7', c: '#15803d' },
  'In Progress':{ bg: '#dbeafe', c: '#1d4ed8' },
  'Complete':   { bg: '#dcfce7', c: '#15803d' },
}

// Reporting page — the 3 schedule-derived statuses, computed from the active stage's ETA
export const REPORT_STATUSES = ['In Progress', 'On Track', 'Delayed']

export const DOC_TYPES = [
  { v: 'PO', l: 'Purchase Order' },
  { v: 'invoice', l: 'Invoice' },
  { v: 'tech_pack', l: 'Tech Pack' },
  { v: 'bom', l: 'BOM (Bill of Materials)' },
  { v: 'bom_evidence', l: 'BOM photo from the factory' },
  { v: 'cost_sheet', l: 'Cost Sheet' },
  { v: 'RFQ', l: 'RFQ' },
  { v: 'terms', l: 'Terms & Conditions' },
  { v: 'compliance_cert', l: 'Compliance Certificate' },
  { v: 'factory_audit', l: 'Factory Audit Report' },
  { v: 'chemical_cert', l: 'Chemical Test Certificate' },
  { v: 'environmental_cert', l: 'Environmental Certification' },
  { v: 'insurance', l: 'Insurance Certificate' },
  { v: 'mfr_profile', l: 'Manufacturer Profile' },
]

// Production stage evidence document types. stageIndex is the position in the 12-step plan (DEFAULT_STAGE_NAMES above); Lab Dip (0) and PP Sample (1) take no factory evidence types.
export const STAGE_DOC_TYPES = [
  { v: 'material_po',    l: 'Material PO',         stageIndex: 2 },
  { v: 'knitting_grn',   l: 'Knitting GRN',        stageIndex: 3 },
  { v: 'knitting_qc',    l: 'Knitting QC',         stageIndex: 3 },
  { v: 'dyeing_grn',     l: 'Dyeing GRN',          stageIndex: 4 },
  { v: 'dyeing_qc',      l: 'Dyeing QC',           stageIndex: 4 },
  { v: 'processing_grn', l: 'Processing GRN',      stageIndex: 5 },
  { v: 'processing_qc',  l: 'Processing QC',       stageIndex: 5 },
  { v: 'cutting_qc',     l: 'Cutting QC',          stageIndex: 6 },
  { v: 'stitching_qc',   l: 'Stitching QC',        stageIndex: 7 },
  { v: 'final_qc',       l: 'Final QC',            stageIndex: 10 },
  { v: 'packing_qc',     l: 'Packing QC',          stageIndex: 9 },
  { v: 'dispatch_docs',  l: 'Dispatch Documents',   stageIndex: 11 },
  // Auto-captured from factory messages; attaches to any stage, so it is never offered in the manual upload picker (-1 matches no stage).
  { v: 'floor_evidence', l: 'Floor evidence',       stageIndex: -1 },
]

// Map stageIndex → allowed evidence doc types for that stage
export const STAGE_DOC_MAP = STAGE_DOC_TYPES.reduce((acc, d) => {
  if (!acc[d.stageIndex]) acc[d.stageIndex] = []
  acc[d.stageIndex].push(d)
  return acc
}, {})

// STAGE_DOC_TYPES indices describe the 12-step default plan only. Imported or custom TNAs have
// their own stage lists (7, 10, 17, 27 steps in live data), where an index says nothing about
// what the stage is. The evidence form has no type selector, so the first type returned here is
// what gets saved, and an empty list would save '' (the API rejects it). Anything off the default
// plan, and the default plan's stages that have no specific type, therefore gets the generic type.
const sameStageName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase()
// Plans created before the mandatory Delivery step was added have the same steps minus that last one.
const PRE_DELIVERY_PLAN_LENGTH = DEFAULT_STAGE_NAMES.length - 1
export const isDefaultPlan = stages =>
  Array.isArray(stages) &&
  (stages.length === DEFAULT_STAGE_NAMES.length || stages.length === PRE_DELIVERY_PLAN_LENGTH) &&
  stages.every((s, i) => sameStageName(s?.name, DEFAULT_STAGE_NAMES[i]))
const GENERIC_EVIDENCE_TYPE = STAGE_DOC_TYPES.find(d => d.v === 'floor_evidence')

// Lab dip and FPT/GPT test evidence is also the product's own document (Documents & Assets lists "Lab Dip
// Receipts" and "Test Reports (FPT/GPT)"). Uploading it on the step files it under that type, so one upload
// serves both and nobody uploads it twice. Matched by step name, so it works on any plan.
export const PRODUCT_DOC_BY_STEP = [
  { re: /lab\s*dip/i, type: 'lab_dip', label: 'Lab Dip Receipts', one: 'Lab Dip Receipt' },
  { re: /\b(fpt|gpt)\b/i, type: 'test_report', label: 'Test Reports (FPT/GPT)', one: 'Test Report' },
  // Packing lists, carton stickers and the like: the Delivery step's papers are the order's Delivery documents.
  { re: /^\s*delivery\s*$/i, type: 'dispatch_docs', label: 'Delivery documents', one: 'Delivery document' },
]
// The step a stage document belongs to, by the order's own plan. A document links to a step by its position
// in that order's TNA, so the name has to come from that plan: the 13-step standard list is only right for
// orders built from it, and showed "Stage 13 - Delivery" on an FPT step of a 17-step plan.
export const stageForDoc = (orders, doc) => {
  if (doc?.stageIndex == null) return null
  const o = (orders || []).find(x => String(x.id) === String(doc.orderId))
  const asgns = o?.assignments || []
  const a = asgns.find(x => String(x.mid) === String(doc.mfrId)) || (asgns.length === 1 ? asgns[0] : null)
  return a?.stages?.[doc.stageIndex] || null
}
export const stageNameForDoc = (orders, doc) => stageForDoc(orders, doc)?.name || null

// The customer's purchase order and Tradio's invoice: the style's PO and Invoice folder. ('buyer_order' was a second name for
// the PO; the server reads old ones back as 'PO'.)
export const PO_INVOICE_DOC_TYPES = ['PO', 'invoice']
// Commercial papers: what the customer pays and on what terms. Tradio and the customer only; a factory never lists, opens or
// uploads them (the server enforces it, routes/documents.js HIDDEN_FROM_FACTORIES).
export const COMMERCIAL_DOC_TYPES = ['PO', 'invoice', 'cost_sheet', 'terms']

// An order's Delivery documents: delivery paperwork attached to the order or to its Delivery step. A delivery document
// that was filed against some other step by mistake is not listed here.
export const deliveryDocsOf = (orders, docs) => (docs || []).filter(d => {
  if (d.type !== 'dispatch_docs') return false
  if (d.stageIndex == null) return true
  const s = stageForDoc(orders, d)
  // Filed on the Delivery step, or on a Dispatch step (packing lists are often uploaded when the goods leave).
  return !!s && (!!s.isDelivery || /^\s*delivery\s*$/i.test(s.name || '') || /dispatch/i.test(s.name || ''))
})

export const productDocForStep = stageName => PRODUCT_DOC_BY_STEP.find(p => p.re.test(String(stageName || ''))) || null

export const evidenceTypesFor = (stageIndex, stages) => {
  const product = productDocForStep(stages?.[stageIndex]?.name)
  if (product) return [{ v: product.type, l: product.one, stageIndex }]
  const mapped = isDefaultPlan(stages) ? STAGE_DOC_MAP[stageIndex] : null
  return mapped?.length ? mapped : [GENERIC_EVIDENCE_TYPE]
}

// Values are Lucide icon COMPONENTS, not emoji — render as <DOC_ICONS[type] size={..}/>.
export const DOC_ICONS = {
  PO: ClipboardList, invoice: Receipt, buyer_order: ShoppingCart, tech_pack: Ruler, bom: ListChecks, cost_sheet: Wallet, RFQ: Mail, terms: FileText,
  compliance_cert: ShieldCheck, factory_audit: Search, chemical_cert: FlaskConical,
  environmental_cert: Leaf, insurance: ShieldPlus,
  // Stage evidence docs
  material_po: Package, knitting_grn: Layers, knitting_qc: CheckCircle2,
  dyeing_grn: Palette, dyeing_qc: CheckCircle2, processing_grn: Settings2, processing_qc: CheckCircle2,
  floor_evidence: Camera, bom_evidence: Camera, cutting_qc: Scissors, stitching_qc: Shirt, final_qc: Trophy,
  packing_qc: Package, dispatch_docs: Truck,
  mfr_profile: Factory,
}

export const CATEGORIES = ['TSHRT', 'JEANS', 'BEDSH', 'SHIRT', 'DRESS', 'JACKET', 'POLO', 'SHORTS', 'HOODIE']
export const SEASONS = ['SS26', 'FW26', 'SS27', 'FW27', 'SS28']

// A master order's commercial details (backend lib/masterOrderDetails.js). Price, currency and payment terms reach Tradio
// and the customer only: the server sends a factory blanks for them.
export const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED']
export const INCOTERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP']
const MO_DETAIL_KEYS = ['poNumber', 'poDate', 'shipBy', 'notes', 'currency', 'price', 'paymentTerms', 'incoterm', 'shipTo']
const MO_NULLABLE = ['poDate', 'shipBy', 'price']
/** A master order's details as form strings. */
export const moDetailsForm = mo => Object.fromEntries(MO_DETAIL_KEYS.map(k => [k, mo?.[k] == null ? '' : String(mo[k])]))
/** The form as the API takes it: trimmed, a blank date or price as null. Given `was`, only the fields that changed. */
export function moDetailsPayload(form, was) {
  const out = {}
  for (const k of MO_DETAIL_KEYS) {
    const v = String(form?.[k] ?? '').trim()
    if (was && v === String(was[k] ?? '').trim()) continue
    out[k] = v === '' && MO_NULLABLE.includes(k) ? null : v
  }
  return out
}
/** "USD 125,000.5", or "INR 1,25,000" (Indian grouping for rupees). Blank when there is no price. */
export const fmtMoney = (price, currency) => {
  if (price == null || price === '' || !Number.isFinite(Number(price))) return ''
  const n = Number(price).toLocaleString(!currency || currency === 'INR' ? 'en-IN' : 'en-US', { maximumFractionDigits: 2 })
  return currency ? `${currency} ${n}` : n
}
/** A customer's own seasons (set in User Setup), or the standard list; the value already on a record stays listed. */
export const seasonsFor = (buyer, current) => {
  const list = buyer?.seasons?.length ? buyer.seasons : SEASONS
  return current && !list.includes(current) ? [...list, current] : list
}
/** The step names the other styles in this style's master order use (so a new plan can match them). */
export const siblingStepNames = (orders, order) => {
  if (!order?.masterOrderId) return []
  const names = new Set()
  for (const o of orders || []) {
    if (o.masterOrderId !== order.masterOrderId || o.id === order.id) continue
    for (const a of o.assignments || []) for (const s of a.stages || []) if (!s.isDelivery && s.name) names.add(s.name)
  }
  return [...names]
}
const editDistance = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}
/**
 * A warning when a step name is not one the master order's other styles use, with the nearest one, since a spelling
 * variant ("Lab dip appr.") becomes a separate row in the master order matrix. Null when it matches or there are none.
 */
export function stepNameWarning(name, siblingNames) {
  const n = String(name || '').trim()
  if (!n || !siblingNames?.length || siblingNames.some(s => s.toLowerCase() === n.toLowerCase())) return null
  const key = s => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const near = siblingNames.map(s => ({ s, d: key(s) === key(n) ? 0 : editDistance(key(s), key(n)) })).sort((x, y) => x.d - y.d)[0]
  return near && near.d <= Math.max(2, Math.round(key(n).length / 4))
    ? `The other styles in this master order call it "${near.s}".`
    : 'No other style in this master order has a step with this name.'
}
/** Another style in the same master order with this Customer Style ID (a warning only; the id may really repeat). */
export const sameStyleIdIn = (orders, { masterOrderId, styleNumber, exceptId }) => {
  const id = String(styleNumber || '').trim().toLowerCase()
  return id && masterOrderId ? (orders || []).find(o => o.masterOrderId === masterOrderId && o.id !== exceptId && String(o.styleNumber || '').trim().toLowerCase() === id) || null : null
}

export const T = {
  bg: '#F8FAFC', surface: '#FFFFFF', border: '#e2e8f0', borderHover: '#CBD5E1',
  primary: '#F97316', primaryDark: '#EA580C', primaryLight: '#FFF7ED',
  // Text/fill-grade orange for anywhere contrast is measured, not just decorative
  // use: #F97316 only reaches 2.8:1 as white-on-fill or as small text on white,
  // under the 4.5:1 AA floor. primaryDeep carries the same hue to ~5.2:1 and is
  // what Btn's primary/ghost/outline variants use; primaryDeeper is the hover
  // state on the primary fill, ~7.3:1.
  primaryDeep: '#C2410C', primaryDeeper: '#9A3412',
  // successDeep/dangerDeep: same relationship — T.success/T.danger read fine as
  // small dots or icon fills (>=3:1, the non-text UI-component floor) but fall
  // under AA as TEXT on their own *Bg tint. Measured at ~5.2:1 / ~5.9:1.
  successDeep: '#047857', dangerDeep: '#B91C1C',
  // textMuted/textLight darkened from slate-500/slate-400 — the previous values read
  // as too low-contrast on line items (order rows, bulk-edit grids): ~4.8:1 and ~2.6:1
  // against a white surface, the latter failing WCAG AA outright. Now ~7.6:1 / ~4.8:1.
  text: '#0f172a', textMuted: '#475569', textLight: '#64748b',
  success: '#10B981', successBg: '#ECFDF5', successBorder: '#6EE7B7',
  danger: '#EF4444', dangerBg: '#FEF2F2', dangerBorder: '#FCA5A5',
  warning: '#C2410C', warningBg: '#FFF7ED', warningBorder: '#FDBA74',
  info: '#002B5B', infoBg: '#E6F0FF', infoBorder: '#93c5fd',
  master: '#7c3aed', masterBg: '#ede9fe',
  sidebar: '#1D2D50', sidebarBorder: 'rgba(255,255,255,0.1)',
  sidebarGradient: 'linear-gradient(180deg, #22355E 0%, #1D2D50 40%, #131D34 100%)',
  heroGradient: 'linear-gradient(135deg, #0a4f8a 0%, #003B73 55%, #002347 100%)',
  // Type scale. 916 inline fontSize declarations across 24 distinct values (some
  // under 11px) existed with no shared scale before this — new/touched call sites
  // should pull from here; this does not retroactively migrate existing ones.
  // Named for role, not size, so a future rebalance doesn't require touching call
  // sites: micro=badges/pills, xs=metadata/captions, sm=table cells, body=default
  // UI text, md=section labels, lg=card values, xl=page titles.
  fontSize: { micro: 10, xs: 11, sm: 12, body: 13, md: 14, lg: 16, xl: 20 },
  // Shared radius/shadow scale — every primitive in ui.jsx pulls from here so a
  // future tweak to "how rounded/how elevated" changes everywhere at once.
  radius: { sm: 8, md: 12, lg: 16, xl: 20, pill: 999 },
  shadow: {
    xs: '0 1px 2px rgba(18,20,26,0.04)',
    sm: '0 1px 3px rgba(18,20,26,0.06), 0 1px 2px rgba(18,20,26,0.04)',
    md: '0 6px 16px rgba(18,20,26,0.08), 0 2px 4px rgba(18,20,26,0.04)',
    lg: '0 16px 40px rgba(18,20,26,0.14), 0 4px 10px rgba(18,20,26,0.05)',
  },
}

// India Standard Time is a fixed UTC+5:30 offset (no DST) — the app's day
// boundary (today/overdue/expiry) always ticks over at IST midnight, regardless
// of the server's or browser's own local timezone.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000

// Whole-day index (safe for subtraction) for a plain 'YYYY-MM-DD' string or a
// full ISO datetime string — reads the calendar-date component directly via
// Date.UTC rather than round-tripping through the runtime's local timezone
// (new Date(dateOnlyString) parses as UTC midnight; calling .setHours() on it
// resets to LOCAL midnight, which silently shifts the date by a day in any
// timezone behind UTC — this avoids that entirely).
export const dayNumber = dateStr => {
  if (!dateStr) return null
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number)
  if (!y || !m || !d) return null
  return Date.UTC(y, m - 1, d) / 86400000
}

// Today's date, anchored to India Standard Time.
export const getToday = () => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10)

export const isExpiringSoon = d => {
  if (!d) return false
  const days = dayNumber(d) - dayNumber(getToday())
  return days >= 0 && days <= 30
}
export const isExpired = d => {
  if (!d) return false
  return dayNumber(d) - dayNumber(getToday()) < 0
}
export const fmtN = n => n?.toLocaleString?.() ?? n

// "Fitleasure — Core Series" rather than just "Core Series" — a master-order
// name alone doesn't say whose order it is. Only prefixes when every order in
// the group shares one buyer (a real master-order group always does; a
// catch-all "no master order" bucket can span several, so it stays bare).
export const withBuyerPrefix = (base, orders) => {
  const buyers = new Set((orders || []).map(o => o.buyerCompany).filter(Boolean))
  return buyers.size === 1 ? `${[...buyers][0]} - ${base}` : base
}

// ── Stage derivation ────────────────────────────────────────────────────────
// Mirrors backend/src/models/Order.js. The server already normalizes these in
// enrichOrder, so `kind`/`status` arrive resolved; the fallbacks here exist only
// so a stale cached order (or a frontend deployed ahead of the backend — Slate
// auto-deploys on push, AppSail does not) still renders sensibly.

export const STAGE_KINDS = ['milestone', 'checklist', 'quantity']
/** What each step type is called on screen. The stored words (milestone, checklist, quantity) and the CSV words stay as they are. */
export const STAGE_KIND_LABELS = { milestone: 'Tick when done', checklist: 'Checklist', quantity: 'Count pieces' }

export const STAGE_STATUS_LABELS = {
  not_started: 'Not started',
  in_progress: 'In progress',
  done: 'Done',
}

export const stageKindOf = s => s?.kind ?? 'quantity'

// One date format on every screen: 15 Dec 2026. A plain 'YYYY-MM-DD' (stage dates, ship-by) is read as that day
// with no timezone shift; a full timestamp is shown on the viewer's own calendar. 'NA' and nothing show a dash.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function fmtDate(d) {
  if (!d || d === 'NA') return '—'
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const [y, m, day] = d.split('-').map(Number)
    return MONTHS[m - 1] ? `${day} ${MONTHS[m - 1]} ${y}` : '—'
  }
  const dt = d instanceof Date ? d : new Date(d)
  return isNaN(dt.getTime()) ? '—' : `${dt.getDate()} ${MONTHS[dt.getMonth()]} ${dt.getFullYear()}`
}
/** A moment with its time: 15 Dec 2026 14:05 (the viewer's own clock). */
export function fmtDateTime(d) {
  if (!d) return ''
  const dt = d instanceof Date ? d : new Date(d)
  if (isNaN(dt.getTime())) return ''
  return `${fmtDate(dt)} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
}
/** Stage dates are 'YYYY-MM-DD' or 'NA'; same format as every other date. */
export const fmtStageDate = fmtDate
/** A note for a date field when the date chosen has already passed (allowed: old orders are entered late). */
export const pastDateNote = iso => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) && iso < getToday() ? 'This date has already passed.' : undefined)

// Mirrors backend/src/lib/stageMath.js. `eta` starts unset at creation — it's
// only written once someone explicitly revises the schedule — so overdue/
// sort/variance math has to fall back to the frozen baseline or it would read
// every unrevised stage as having no target date at all.
export const effectiveEta = s => {
  const e = s?.eta
  if (e && e !== 'NA') return e
  const b = s?.baselineEta
  return (b && b !== 'NA') ? b : null
}

export const stageStatusOf = s => {
  if (s?.status) return s.status
  const done = s?.unitsDone || 0
  const total = s?.totalUnits || 0
  if (total > 0 && done >= total) return 'done'
  return done > 0 ? 'in_progress' : 'not_started'
}

export const isStageDone = s => stageStatusOf(s) === 'done'

/**
 * Progress of a plan (an order split's stages): the share of steps that are done. This is the one
 * agreed definition of "% complete" everywhere an order or split shows progress. A stage's own
 * units-done (stagePct) is a different, per-step measure and stays separate.
 */
export const planProgress = stages => {
  const list = stages || []
  const done = list.filter(isStageDone).length
  return { done, total: list.length, pct: list.length ? Math.round((done / list.length) * 100) : 0 }
}

/**
 * What to send along when a step is handed to the customer. A customer may close a step they own, but
 * the server never lets them close a quantity-tracked step (that is production progress, which is the
 * factory's). Approvals such as Lab Dip and PP Sample are single-decision steps, so a quantity step given
 * to the customer becomes a milestone. Steps that are already milestones or checklists stay as they are.
 */
// A customer gives one decision on a step it owns (approve or reject), so a quantity or checklist step becomes one.
export const kindForCustomerOwner = stage => (stageKindOf(stage) !== 'milestone' ? { kind: 'milestone' } : {})

/** The step names of the standard production TNA, offered when a step is added (any name is still allowed). */
export const STANDARD_STEP_NAMES = [
  'Fit Sample Approved', 'Lab Dip/Cutting Shared', 'Lab Dip Approval', 'Greige Fabric (Inhouse)', 'Trims Order', 'Fabric Order',
  'Dyeing Start', 'Final Fabric Inhouse', 'Trims (Inhouse)', 'PP/Fit Sample Sent', 'FPT Sent', 'FPT Approval', 'GPT Sent',
  'GPT Approval', 'PP Approval', 'Production Start', 'Production End', 'Inspection',
]

/**
 * Who a new step belongs to unless someone picks otherwise: approvals sit with the customer, Tradio's own steps
 * (matching, pricing, inspection, ready for production) are left for Tradio to pick, and everything else is the
 * work of the factory on that split. Returns a user id, or null for unassigned.
 */
export const defaultStepOwner = (name, order, mfrId, options) => {
  const n = String(name || '')
  let id = null
  if (/inspect|\bqc\b|request received|matching|pricing|ready for production/i.test(n)) id = null
  else if (/approv/i.test(n)) id = order?.buyerId ? String(order.buyerId) : null
  else id = mfrId ? String(mfrId) : null
  // With the owner list given, someone not on it (an inactive account) is no default: the server would refuse them.
  return id && options && !options.some(o => o.value === id) ? null : id
}

/**
 * Who may own a step on one split: the style's customer (never the Delivery step, which only Tradio or the factory
 * closes), Tradio staff, and the factory making that split. Anyone already set as owner stays listed, so the picker
 * shows the truth even for an older plan. Returns [{ value, label, role }].
 */
export const stepOwnerOptions = (users, order, mfrId, { isDelivery = false, currentId = null } = {}) => {
  const active = (users || []).filter(u => u.isActive !== false)
  // Someone without the user list (a factory running its own plan) still gets the two companies from the order itself.
  // A company that is on the list but inactive is left out: the server refuses an inactive owner.
  const listed = id => (users || []).some(u => String(u.id) === String(id))
  const asgn = (order?.assignments || []).find(a => String(a.mid) === String(mfrId))
  const customer = active.find(u => u.role === 'buyer' && String(u.id) === String(order?.buyerId))
    || (order?.buyerId && order?.buyerCompany && !listed(order.buyerId) ? { id: order.buyerId, company: order.buyerCompany } : null)
  const factory = active.find(u => u.role === 'manufacturer' && String(u.id) === String(mfrId))
    || (mfrId && asgn?.mfrCompany && !listed(mfrId) ? { id: mfrId, company: asgn.mfrCompany } : null)
  const out = [
    ...(customer && !isDelivery ? [{ value: String(customer.id), label: `Customer: ${customer.company || customer.name}`, role: 'buyer' }] : []),
    ...active.filter(u => u.role === 'admin').map(u => ({ value: String(u.id), label: `Tradio: ${u.name}`, role: 'admin' })),
    ...(factory ? [{ value: String(factory.id), label: `Factory: ${factory.company}`, role: 'manufacturer' }] : []),
  ]
  if (currentId && !out.some(o => o.value === String(currentId))) {
    const u = (users || []).find(x => String(x.id) === String(currentId))
    if (u) out.push({ value: String(u.id), label: `${u.role === 'buyer' ? 'Customer' : u.role === 'admin' ? 'Tradio' : 'Factory'}: ${u.company || u.name} (not on this split)`, role: u.role })
  }
  return out
}

/**
 * Whether a split has been delivered, and the date to show for it. A split is delivered once its
 * Delivery step is done (the server then marks it Delivered), even if an unrelated step was left
 * open. Plans from before the Delivery step count as delivered when every step is done. The date is
 * the Delivery step's actual end once delivered, otherwise the order's promised delivery date. It also
 * carries the delivered quantity against the ordered one, which often differ.
 */
export const deliveryStatus = (order, asgn) => {
  const stages = asgn?.stages || []
  const step = stages.find(s => s.isDelivery)
  // A style still in New Product Development has no Delivery step; finishing its development steps is not delivery.
  const delivered = !isPreProduction(order) && (asgn?.status === 'Delivered'
    || (step ? isStageDone(step) : stages.length > 0 && stages.every(isStageDone)))
  const actualEnd = delivered && step?.actualEnd && step.actualEnd !== 'NA' ? step.actualEnd : null
  // Quantity actually delivered against what was ordered for this split. `diff` is negative when short.
  const ordered = asgn?.qty ?? null
  const got = asgn?.deliveredQty ?? null
  return {
    delivered, date: actualEnd || order?.delivery || null, isActual: !!actualEnd,
    ordered, deliveredQty: got, diff: got != null && ordered != null ? got - ordered : null,
  }
}

/**
 * A style is in New Product Development (being sampled), in Replen (a reorder of an existing style) or in production; styles
 * from before the field are production. Development and Replen behave the same: no delivery date or Delivery step yet.
 */
// What a measurement sheet is, in the fit process. Every measurement upload carries one; a master admin locks one per style.
// 'inline_qc' and 'final_qc' are production garments measured on the line and at final inspection with the quality module.
export const MEASUREMENT_LABELS = [['customer_submission', 'Customer Submission'], ['fit_approval', 'Fit Approval'], ['pp_approval', 'PP Approval'], ['inline_qc', 'Inline QC'], ['final_qc', 'Final QC']]
export const MEASUREMENT_LABEL_NAME = Object.fromEntries(MEASUREMENT_LABELS)

export const PHASES = [['production', 'Production'], ['development', 'New Product Development'], ['replen', 'Pre-Production']]
export const PHASE_LABEL = Object.fromEntries(PHASES)
const PRE_PRODUCTION = ['development', 'replen']
export const isPrePhase = phase => PRE_PRODUCTION.includes(phase)
export const isPreProduction = o => isPrePhase(o?.phase)
export const phaseOf = o => (isPreProduction(o) ? o.phase : 'production')
export const productionOrders = orders => (orders || []).filter(o => phaseOf(o) === 'production')
export const developmentOrders = orders => (orders || []).filter(o => phaseOf(o) === 'development')
export const replenOrders = orders => (orders || []).filter(o => phaseOf(o) === 'replen')
export const preProductionOrders = orders => (orders || []).filter(isPreProduction)
/** A style is on hold when it has manufacturer splits and every one of them is On Hold. It leaves the TNA. */
/** A style can be reordered (a replen) once it has been delivered: not while it is still in production. */
export const replenEligible = o => phaseOf(o) === 'production' && styleStatus(o) === 'Delivered'

export const styleOnHold = o => (o?.assignments || []).length > 0 && o.assignments.every(a => a.status === 'On Hold')

// ── Where a style stands: one rule for every screen ─────────────────────────────────────────────────────────────
// A split's status comes from the server, which works Delayed out from the plan (an open step or the delivery date
// past due); nobody sets it by hand. A style is Delivered once every split is, Delayed if any open split is, On Hold
// only when every open split is, and otherwise Processing (one factory on hold shows as a tag, not as the status).
export function styleStatus(order) {
  const splits = order?.assignments || []
  if (!splits.length) return 'Not assigned'
  const open = splits.filter(a => !deliveryStatus(order, a).delivered)
  if (!open.length) return 'Delivered'
  if (open.some(a => a.status === 'Delayed')) return 'Delayed'
  if (open.every(a => a.status === 'On Hold')) return 'On Hold'
  return 'Processing'
}
/** How many of a style's factories are on hold while the style itself goes on (shown as "N factories on hold"). */
export const factoriesOnHold = order => (styleStatus(order) === 'On Hold' ? 0
  : (order?.assignments || []).filter(a => a.status === 'On Hold' && !deliveryStatus(order, a).delivered).length)
/** A style on hold this many days is no longer waited for: its master order counts as complete without it. */
export const LONG_HOLD_DAYS = 30
/**
 * A style nobody is working on any more: delivered, or on hold (every open split) for over LONG_HOLD_DAYS. The hold is
 * counted from the day the split was put on hold (`onHoldSince`), or from when it was last touched for older records.
 */
export function styleSettled(order, now = Date.now()) {
  const st = styleStatus(order)
  if (st === 'Delivered') return true
  if (st !== 'On Hold') return false
  const limit = now - LONG_HOLD_DAYS * 86400000
  return (order.assignments || []).filter(a => !deliveryStatus(order, a).delivered).every(a => {
    const since = new Date(a.onHoldSince || a.updatedAt || NaN).getTime()
    return Number.isFinite(since) && since < limit
  })
}
/** A master order is complete when it has styles and every one is settled: it lists below the ones still being made. */
export const masterOrderComplete = orders => (orders || []).length > 0 && orders.every(o => styleSettled(o))
/** A group of styles (a master order): Delayed if any is, Delivered once all are, On Hold only if all live ones are. */
export function masterOrderStatus(orders) {
  const st = (orders || []).map(styleStatus)
  if (!st.length) return 'Not assigned'
  if (st.includes('Delayed')) return 'Delayed'
  if (st.every(s => s === 'Delivered')) return 'Delivered'
  const live = st.filter(s => s !== 'Delivered' && s !== 'Not assigned')
  if (live.length && live.every(s => s === 'On Hold')) return 'On Hold'
  return 'Processing'
}

// ── Due: two dates, named ────────────────────────────────────────────────────────────────────────────────────────
// Promised is the date agreed with the customer (the style's delivery date). Expected is where the plan now lands:
// the latest Delivery step date across its factories. They differ once a plan slips.
const isoDay = v => (!v ? null : typeof v === 'string' ? v.slice(0, 10) : new Date(v).toISOString().slice(0, 10))
export const promisedDate = order => isoDay(order?.delivery)
export function expectedDate(order) {
  const dates = (order?.assignments || []).map(a => effectiveEta((a.stages || []).find(st => st.isDelivery))).filter(Boolean).map(isoDay).sort()
  return dates.length ? dates[dates.length - 1] : null
}
/**
 * When one factory split is due: its Delivery step's current date (the revised one once the plan moved it), else the date
 * promised to the customer. { date, expected, promised, revised }, dates as 'YYYY-MM-DD'.
 */
export function splitDue(order, asgn) {
  const expected = isoDay(effectiveEta((asgn?.stages || []).find(st => st.isDelivery)))
  const promised = promisedDate(order)
  return { date: expected || promised, expected, promised, revised: !!(expected && promised && expected !== promised) }
}
/** { promised, expected, slipped } where slipped means the plan now lands after the promise. */
export function dueDates(order) {
  const promised = promisedDate(order), expected = expectedDate(order)
  return { promised, expected, slipped: !!(promised && expected && expected > promised) }
}
/** "Expected 20 Dec 2026 · Promised 15 Dec 2026", or one of them when they match or only one is known. */
export function dueText(order) {
  const { promised, expected } = dueDates(order)
  if (expected && promised && expected !== promised) return `Expected ${fmtDate(expected)} · Promised ${fmtDate(promised)}`
  if (promised) return `Promised ${fmtDate(promised)}`
  return expected ? `Expected ${fmtDate(expected)}` : ''
}

/**
 * Production headline numbers for the admin dashboard. A product is a piece: delivered pieces use the
 * quantity actually delivered when it was recorded, else the ordered one. A style is an order, delivered
 * once every manufacturer split on it is. A style with no manufacturer yet is in production (waiting for one),
 * with its ordered pieces, so Delivered, In production and the styles in development add up to every style.
 */
export const productionMetrics = orders => {
  // stylesOnHold: of the styles in production, those wholly on hold (they are still counted in stylesInProduction).
  const m = { productsDelivered: 0, productsInProduction: 0, stylesDelivered: 0, stylesInProduction: 0, stylesOnHold: 0 }
  for (const o of productionOrders(orders)) {
    const splits = o.assignments || []
    if (!splits.length) { m.stylesInProduction++; m.productsInProduction += o.totalQty ?? 0; continue }
    let all = true
    for (const a of splits) {
      if (deliveryStatus(o, a).delivered) m.productsDelivered += a.deliveredQty ?? a.qty ?? 0
      else { all = false; m.productsInProduction += a.qty ?? 0 }
    }
    if (all) m.stylesDelivered++; else { m.stylesInProduction++; if (styleOnHold(o)) m.stylesOnHold++ }
  }
  return m
}

/** Percent complete, by kind. Checklists count items, not units. */
export const stagePct = s => {
  if (stageKindOf(s) === 'checklist' && (s?.itemsTotal || 0) > 0)
    return Math.round(((s.itemsDone || 0) / s.itemsTotal) * 100)
  if (isStageDone(s)) return 100
  const total = s?.totalUnits || 0
  return total > 0 ? Math.round(((s.unitsDone || 0) / total) * 100) : 0
}

/** Short progress label for a stage row — "2 of 3", "6,200 / 10,800", or the status. */
export const stageProgressLabel = s => {
  const kind = stageKindOf(s)
  if (kind === 'checklist' && (s?.itemsTotal || 0) > 0) return `${s.itemsDone || 0} of ${s.itemsTotal}`
  if (kind === 'quantity') return `${fmtN(s?.unitsDone || 0)} / ${fmtN(s?.totalUnits || 0)}`
  return STAGE_STATUS_LABELS[stageStatusOf(s)]
}

export const stageIsOverdue = s => {
  if (isStageDone(s)) return false
  const eta = effectiveEta(s)
  if (!eta) return false
  const d = dayNumber(eta)
  return d != null && d - dayNumber(getToday()) < 0
}

/** Days late (positive) or early (negative) vs the frozen baseline; null if not measurable. */
export const stageVariance = s => {
  if (typeof s?.etaVarianceDays === 'number') return s.etaVarianceDays
  const base = s?.baselineEta, now = effectiveEta(s)
  if (!base || !now || base === 'NA') return null
  const a = dayNumber(base), b = dayNumber(now)
  return a == null || b == null ? null : b - a
}

/**
 * Days late (positive) or early (negative) that a stage ACTUALLY finished vs
 * its original `baselineEta` — null until it's actually done, and null if no
 * baseline was ever captured. Always measured against the frozen plan, never
 * the current/revised `eta` — a stage that's had its target eta pushed still
 * reports how far the real outcome landed from what was originally promised.
 */
export const stageActualVariance = s => {
  const planned = s?.baselineEta, actual = s?.actualEnd
  if (!planned || !actual || planned === 'NA') return null
  const a = dayNumber(planned), b = dayNumber(actual)
  return a == null || b == null ? null : b - a
}

// Shared step×style matrix building blocks — used by both the admin Order
// Management matrix and the buyer dashboard's read-only equivalent, so the
// two views can never silently drift into different cell colors/labels.
export const CELL_STATE = {
  done:    { bg: '#d1fae5', fg: '#047857', label: 'Done' },
  blocked: { bg: '#fee2e2', fg: '#b91c1c', label: 'Blocked' },
  overdue: { bg: '#fee2e2', fg: '#b91c1c', label: 'Late' },
  active:  { bg: '#dbeafe', fg: '#1d4ed8', label: 'In progress' },
  pending: { bg: '#f1f5f9', fg: '#64748b', label: 'Upcoming' },
}

export const cellState = stage => {
  if (!stage) return null
  if (isStageDone(stage)) return 'done'
  if (stage.blocked) return 'blocked'
  if (stageIsOverdue(stage)) return 'overdue'
  if (stageStatusOf(stage) === 'in_progress') return 'active'
  return 'pending'
}

// The step spine for a group of styles: the union of stage names across every
// order×assignment column, longest plan first — sibling styles in a master
// order are normally cut to the same plan, so this is usually just one list.
export const buildMatrixSpine = entries => {
  const spine = []
  const seen = new Set()
  const ordered = [...entries].sort((a, b) => (b.asgn?.stages?.length || 0) - (a.asgn?.stages?.length || 0))
  for (const { asgn } of ordered) {
    for (const s of asgn?.stages || []) {
      const key = s.name.trim().toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      spine.push(s.name.trim())
    }
  }
  return spine
}

/**
 * Every stage currently in play — NOT just the first incomplete one.
 *
 * Replaces the "active stage = first incomplete" assumption that five surfaces
 * each reimplemented. That assumption breaks the moment steps overlap, which
 * real TNA plans do (FPT/PP/GPT samples run concurrently).
 *
 * The window is bounded in BOTH directions. An earlier version only bounded it
 * forward, so any step whose start date had ever passed stayed on the list
 * forever — which turned the daily list into every open step on the book. A
 * step qualifies when it is unfinished AND any of: it is blocked, it is being
 * worked on, its planned window touches the ±windowDays band around today, or
 * (when includeOverdue) its deadline has passed and it was never closed.
 */
export const inFlightStages = (assignment, { windowDays = 3, includeOverdue = true } = {}) => {
  const today = dayNumber(getToday())
  const within = d => d != null && Math.abs(d - today) <= windowDays
  return (assignment?.stages || [])
    .map((s, i) => ({ stage: s, index: i }))
    .filter(({ stage: s }) => {
      if (isStageDone(s)) return false
      if (s.blocked) return true
      if (stageStatusOf(s) === 'in_progress') return true
      if (includeOverdue && stageIsOverdue(s)) return true
      const start = s.startDate && s.startDate !== 'NA' ? dayNumber(s.startDate) : null
      const eff = effectiveEta(s)
      const eta = eff ? dayNumber(eff) : null
      if (within(start) || within(eta)) return true
      // A long step whose window straddles today, with both ends outside the band.
      return start != null && eta != null && start <= today && eta >= today
    })
}

/**
 * Days by which the plan overruns the promised delivery date, or null when it
 * doesn't. Nothing used to compare the two, so an order could promise 25-Aug
 * while its own last step ran to 16-Sep and no screen said a word.
 */
export const deliveryOverrunDays = (order, assignment) => {
  if (!order?.delivery) return null
  const deliveryDay = dayNumber(new Date(order.delivery).toISOString())
  if (deliveryDay == null) return null
  const sources = assignment ? [assignment] : (order.assignments || [])
  const etas = sources
    .flatMap(a => a.stages || [])
    .map(s => { const e = effectiveEta(s); return e ? dayNumber(e) : null })
    .filter(d => d != null)
  if (etas.length === 0) return null
  const last = Math.max(...etas)
  return last > deliveryDay ? last - deliveryDay : null
}

// A colourway swatch shows this when nobody has picked an explicit hex yet —
// most colour names given in practice ARE plain colour words ("Red",
// "Navy", "Olive"), so resolving them through the browser's own CSS colour
// table (140+ named colours, incl. things like "cornflowerblue") gets a
// real swatch for free instead of a flat grey placeholder. A brand/fashion
// name that isn't a recognized CSS colour ("Peacot") falls through to null,
// same as before — the explicit hex picker is still there for those.
export function resolveNamedColor(name) {
  if (!name || typeof document === 'undefined') return null
  const probe = document.createElement('span')
  probe.style.color = ''
  probe.style.color = name.trim()
  if (!probe.style.color) return null // invalid CSS colour keyword
  document.body.appendChild(probe)
  const rgb = getComputedStyle(probe).color
  document.body.removeChild(probe)
  const m = rgb.match(/\d+/g)
  if (!m || m.length < 3) return null
  return '#' + m.slice(0, 3).map(n => Number(n).toString(16).padStart(2, '0')).join('')
}

// Extra FileUpload props for the two upload slots that need more than the
// component's PDF/JPG/PNG default — spread onto <FileUpload {...X}>. Kept
// here (not duplicated per call site) since the backend's own allowlist
// (documents.js) must stay in sync with whatever these actually accept.
export const PATTERN_FILE_PROPS = {
  extensions: ['.dxf', '.pdf'],
  mimeTypes: ['application/dxf', 'image/vnd.dxf', 'application/octet-stream', 'application/pdf'],
  accept: '.dxf,.pdf',
  label: 'DXF or PDF',
}
export const MEASUREMENTS_FILE_PROPS = {
  extensions: ['.xlsx', '.xls', '.csv'],
  mimeTypes: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'text/csv',
    'application/pdf',
  ],
  accept: '.xlsx,.xls,.csv,.pdf',
  label: 'Excel, CSV or PDF',
}
/** The extra upload props for a document type whose slot takes more than PDF, JPG and PNG. */
export const fileUploadPropsFor = type => type === 'pattern' ? PATTERN_FILE_PROPS : type === 'measurements' ? MEASUREMENTS_FILE_PROPS : {}

/** The single stage to show when only one fits — earliest ETA among those in flight. */
export const primaryStage = assignment => {
  const live = inFlightStages(assignment)
  if (live.length === 0) return null
  return live.slice().sort((a, b) => {
    const eaVal = effectiveEta(a.stage), ebVal = effectiveEta(b.stage)
    const ea = eaVal ? dayNumber(eaVal) : Infinity
    const eb = ebVal ? dayNumber(ebVal) : Infinity
    return ea - eb || a.index - b.index
  })[0]
}

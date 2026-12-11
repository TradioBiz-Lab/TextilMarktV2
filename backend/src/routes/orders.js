import mongoose from 'mongoose'
import { liveGateMessage } from '../lib/liveManufacturers.js'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { Order, BomImage } from '../db/index.js'
import { User }         from '../models/User.js'
import { Notification } from '../models/Notification.js'
import { AuditLog }     from '../models/AuditLog.js'
import { MasterOrder }  from '../models/MasterOrder.js'
import { Document }     from '../models/Document.js'
import { FieldUpdate }  from '../models/FieldUpdate.js'
import { DroppedRecord } from '../models/DroppedRecord.js'
import { parseDropReason, styleLabel } from '../lib/dropRecord.js'
import {
  DEFAULT_STAGE_NAMES, ORDER_STATUS_VALUES, STAGE_KINDS, STAGE_STATUS_VALUES,
  stageKindOf, deriveStageStatus, mirroredUnits, reconcileForTotal, stageEtaVarianceDays, deriveActualEnd, deliveryVarianceDays,
} from '../models/Order.js'
import { dayNumber, getToday, effectiveEta, DELIVERY_STEP_NAME, isDeliveryName, deliveryStageIndex, makeDeliveryStage, makeDevelopmentStages, statusAfterDeliveryStep } from '../lib/stageMath.js'
import { notify, notifyOrderChange, notifySplit, adminIds, masterAdminIds } from '../lib/notify.js'
import { sendEmail, emailEscalation, emailConfigured } from '../lib/email.js'
import { nextStyleId } from '../lib/ids.js'
import { splitStatus } from '../lib/splitStatus.js'
import { seasonError } from '../lib/seasons.js'
import { planSteps, stagesFromSibling, stagesFromTemplate } from '../lib/planCopy.js'
import { planTemplateFor } from '../models/PlanTemplate.js'
import { StyleRequest } from '../models/StyleRequest.js'
import { materialDetails, newMaterialDetails } from '../lib/materialFields.js'
import { normalizeLink, isHttpUrl, cleanLink } from '../lib/links.js'
import { isoDay } from '../lib/masterOrderDetails.js'
import { cleanSizeBreakup, sizeBreakupOut } from '../lib/sizeBreakup.js'
import { cleanBom, bomOut } from '../lib/bom.js'
import { openVisitOf } from './visits.js'
import { readPhoto } from './fieldUpdates.js'
import { saveFile, removeFile, fileStoreProblem } from '../lib/fileStore.js'
import { keepTrimPicture, bomPictures } from '../lib/trimPictures.js'
import { dayIST } from '../lib/geo.js'

// Categories are now free-text — no validation needed
const MAX_PRODUCT_PHOTO_SIZE = 1024 * 1024 // 1MB raw - reference thumbnail, not full-res
const MAX_STYLE_PHOTOS = 12

/** One product photo from a request: { image } ('' when empty) or { error }. An upload (JPEG/PNG/WebP, under 1MB) or an http(s) link. */
function stylePhotoImage(value, label) {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!v) return { image: '' }
  if (v.startsWith('data:')) {
    const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(v)
    if (!m) return { error: `${label} must be a JPEG, PNG or WebP image` }
    if (m[2].length * 0.75 > MAX_PRODUCT_PHOTO_SIZE) return { error: `${label} is too large (max 1MB)` }
    return { image: v }
  }
  if (v.length > 2000) return { error: `${label}: link too long` }
  try { const u = new URL(v); if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error() }
  catch { return { error: `${label} must be an uploaded image or an http(s) link` } }
  return { image: v }
}

/** A colourway name as the style spells it, or '' when the photo is for no colour (or a colour the style does not have). */
const colourwayFor = (name, colourways) => {
  const n = typeof name === 'string' ? name.trim().toLowerCase() : ''
  return (n && (colourways || []).find(c => c.name.toLowerCase() === n)?.name) || ''
}

/** A style's photo list from a request: { photos } (empty entries dropped, each tied to one of `colourways` or none), or { error }. */
export function stylePhotos(photos, colourways) {
  if (!Array.isArray(photos)) return { error: 'Photos must be a list' }
  if (photos.length > MAX_STYLE_PHOTOS) return { error: `Too many photos (max ${MAX_STYLE_PHOTOS})` }
  const next = []
  for (const [i, p] of photos.entries()) {
    const r = stylePhotoImage(p && typeof p === 'object' ? p.image : p, `Photo ${i + 1}`)
    if (r.error) return { error: r.error }
    if (r.image) next.push({ image: r.image, colourway: colourwayFor(p?.colourway, colourways) })
  }
  return { photos: next }
}

/** The style's main photo fields, following the first photo. */
const mainPhotoFields = photos => {
  const main = photos[0]?.image || null
  return { imageDataUrl: main && main.startsWith('data:') ? main : null, imageUrl: main && !main.startsWith('data:') ? main : null }
}
import { requireAuth, requireAdmin } from '../middleware/auth.js'
import { COORDINATOR_ROLE, viewerSplits } from '../lib/coordinator.js'
import { ORDER_PHASES, isPreProduction } from '../lib/phases.js'
// Email triggers for orders are intentionally suppressed — order activity is portal-notifications only

// Rate limits are real behaviour, not test behaviour — a suite that writes 200
// stages would trip updateLimiter (120/hr) and fail for a reason it isn't
// asserting. Bypass only under NODE_ENV=test.
const skipInTest = () => process.env.NODE_ENV === 'test'

// 60 order creations per admin per hour — prevents runaway scripting
const createOrderLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 60,
  keyGenerator: req => req.user?.id || req.ip,
  message: { error: 'Too many order creation requests. Please wait.' },
  standardHeaders: true, legacyHeaders: false, validate: false, skip: skipInTest,
})

// 10 bulk (CSV) order-creation requests per admin per hour — separate from the
// per-order limiter above since one bulk request creates many orders at once
const bulkOrderLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 10,
  keyGenerator: req => req.user?.id || req.ip,
  message: { error: 'Too many bulk upload requests. Please wait.' },
  standardHeaders: true, legacyHeaders: false, validate: false, skip: skipInTest,
})

// 30 materials-bulk-upload requests per admin per hour
const materialsBulkLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 30,
  keyGenerator: req => req.user?.id || req.ip,
  message: { error: 'Too many bulk materials upload requests. Please wait.' },
  standardHeaders: true, legacyHeaders: false, validate: false, skip: skipInTest,
})

// 120 stage/status patches per user per hour. Kriyaa's write tools loop back
// through these same routes carrying the admin's own session cookie (see
// assistant.js's loopbackFetch), so without a split, heavy AI-driven editing
// would exhaust the same bucket the admin's own manual UI edits draw from
// and lock them out of their own dashboard. The X-Kriyaa-Loopback header,
// set only by that internal loopback call, buckets Kriyaa's traffic
// separately per admin so the two can never contend for the same 120/hr.
const updateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 120,
  keyGenerator: req => {
    const base = req.user?.id || req.ip
    return req.headers['x-kriyaa-loopback'] ? `${base}:kriyaa` : base
  },
  message: { error: 'Too many update requests. Please wait.' },
  standardHeaders: true, legacyHeaders: false, validate: false, skip: skipInTest,
})

// Max 3 escalations per buyer per 60 min (prevents email spam to master admins)
const escalationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  keyGenerator: req => `${req.user?.id}-escalate`,
  message: { error: 'Too many escalations. Please wait before escalating again.' },
  standardHeaders: true,
  legacyHeaders: false,
  validate: false,
  skip: skipInTest,
})

const router = Router()
const MFR_FIELDS = 'name company code'
const BUYER_FIELDS = 'name company code'

// Who may be a stage's accountable owner. Buyers are included because real TNA
// plans assign the approval steps (lab dip, FPT/PP/GPT, final inspection) to the
// buyer — roughly a third of the plan. Being responsible grants a deliberately
// narrow write: the stage's own status and an update comment, nothing else.
// See buyerMayWriteStage() and the explicit denies on the materials routes.
const RESPONSIBLE_ROLES = ['admin', 'manufacturer', 'buyer']

/**
 * The one exception to "buyers can never write stage fields" (BRD §3).
 * Scoped to stages the buyer is the responsibleId of, and — at the call sites —
 * to `status`, `blocked` and update comments. Never dates, units, materials,
 * responsibility, or order status.
 */
const buyerMayWriteStage = (user, stage) =>
  user.role === 'buyer' && !!stage?.responsibleId && String(stage.responsibleId) === String(user.id)

// A step may be owned by Tradio, this order's own customer, or this split's own factory - never another factory or
// customer. A copy across styles once put Factory A's id on Factory B's splits, which then let A write there.
const ownerSplitProblem = (owner, order, asgn) => {
  if (!owner) return null
  if (owner.role === 'manufacturer' && String(owner._id) !== String(asgn?.mfrId))
    return "That person works for a different factory. Pick this style's own factory."
  if (owner.role === 'buyer' && String(owner._id) !== String(order?.buyerId))
    return "That person is not this order's customer."
  return null
}

// A customer approving her own step tells the split's factory and Tradio; her note when she sends one back goes through
// the notes route. Without this a decision reached nobody until they happened to look.
const whoLabel = u => `${u.name || 'The customer'}${u.company ? ` (${u.company})` : ''}`
async function notifyApproval(mfrId, actor, orderId, stageNames) {
  if (!stageNames.length) return
  await notifySplit(mfrId, actor, { msg: `${whoLabel(actor)} approved ${stageNames.join(', ')} on ${orderId}`, orderId })
}

// Tell people a step has just been handed to them (a customer given Lab Dip Approval would
// otherwise only find out by logging in and looking). One message per person, however many
// steps they were given in the same save. Never the person who made the change.
async function notifyNewOwners(orderId, actor, entries) {
  const byUser = new Map()
  for (const e of entries) byUser.set(String(e.userId), [...(byUser.get(String(e.userId)) || []), e.stageName || 'A step'])
  for (const [userId, names] of byUser) {
    const msg = names.length === 1
      ? `${names[0]} on ${orderId} is now assigned to you`
      : `${names.length} steps on ${orderId} are now assigned to you (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', ...' : ''})`
    await notify([userId], { type: 'order', msg, orderId }, { exceptUserId: actor?.id })
  }
}

// Planning fields (dates, targets, ownership, description) are the coordinator's
// (caps.js editPlan: admin only). A manufacturer reports progress; it does not
// reshape or reschedule the plan. The UI hides these controls, this is the real gate.
const PLAN_ONLY_STAGE_KEYS = ['kind', 'totalUnits', 'responsibleId', 'description', 'eta', 'startDate']

// What a customer is told about who makes its styles: Tradio, never the factory (its name, its people, its split's quantity).
const TRADIO_PRODUCTION = 'Tradio production'

const enrichOrder = (o, viewerMfrId = null, { forBuyer = false } = {}) => {
  const buyer = o.buyerId && typeof o.buyerId === 'object' && o.buyerId.company ? o.buyerId : null
  // Manufacturers only see their own assignment — not competitors' qty/status/notes
  const allAssignments = o.assignments || []
  // viewerMfrId is one factory (a manufacturer), a list (a coordinator's factories; an empty list shows no split), or null for all.
  const viewers = viewerMfrId == null ? null : [].concat(viewerMfrId).map(String)
  const visibleAssignments = viewers
    ? allAssignments.filter(a => viewers.includes(a.mfrId?._id?.toString() ?? a.mfrId?.toString()))
    : allAssignments
  return {
  id: o._id, masterOrderId: o.masterOrderId || null,
  buyerId: buyer ? buyer._id.toString() : (o.buyerId?.toString?.() ?? o.buyerId),
  buyerCompany: buyer?.company ?? null, buyerName: buyer?.name ?? null, buyerCode: buyer?.code ?? null,
  product: o.product, styleNumber: o.styleNumber || '', category: o.category, phase: o.phase || 'production',
  imageDataUrl: o.imageDataUrl || null, imageUrl: o.imageUrl || null,
  season: o.season, totalQty: o.totalQty, delivery: o.delivery, createdAt: o.createdAt,
  baselineDelivery: o.baselineDelivery || null,
  deliveryVarianceDays: deliveryVarianceDays(o),
  colourways: (o.colourways || []).map(c => ({ name: c.name, code: c.code || '', hex: c.hex || '', origin: c.origin || '' })),
  // Pieces per colour and size. Production information: every viewer of the style is sent it.
  sizeBreakup: sizeBreakupOut(o.sizeBreakup),
  // The bill of materials checklist: the items go to every viewer, a factory's ticks only to those who see that factory.
  bom: bomOut(o.bom, viewers, { forBuyer }),
  photos: (o.photos || []).map(p => ({ image: p.image, colourway: p.colourway || '' })),
  fabricDetails: (o.fabricDetails || []).map(f => ({ name: f.name, composition: f.composition || '', gsm: f.gsm || '', supplier: f.supplier || '' })),
  ecommerceLink: o.ecommerceLink || '',
  techPackLink: o.techPackLink || '',
  brand: o.brand || '',
  replenOf: o.replenOf || null,
  callout: o.callout || '',
  assignments: visibleAssignments.map((a, ai) => {
    const mfr = a.mfrId && typeof a.mfrId === 'object' && a.mfrId.company ? a.mfrId : null
    const lot = visibleAssignments.length > 1 ? `Production lot ${ai + 1}` : TRADIO_PRODUCTION
    return {
      id:         a._id,
      mid:        mfr ? mfr._id.toString() : (a.mfrId?.toString?.() ?? a.mfrId),
      mfrCompany: forBuyer ? lot : mfr?.company ?? null,
      mfrCode:    forBuyer ? null : mfr?.code ?? null,
      mfrName:    forBuyer ? lot : mfr?.name ?? null,
      qty:        forBuyer ? null : a.qty,
      deliveredQty: forBuyer ? null : a.deliveredQty ?? null,
      // Delayed is worked out from the plan, never stored by hand (lib/splitStatus.js).
      status:     splitStatus(o, a),
      sub:        a.sub,
      note:       a.note,
      onHoldSince: a.status === 'On Hold' ? a.onHoldSince || null : null,
      updatedAt:  a.updatedAt,
      stages:     (a.stages || []).map(s => {
        const responsible = s.responsibleId && typeof s.responsibleId === 'object' && s.responsibleId.name ? s.responsibleId : null
        const hideWho = forBuyer && responsible?.role === 'manufacturer'
        return {
          name: s.name, unitsDone: s.unitsDone,
          totalUnits: s.totalUnits, startDate: s.startDate || null, eta: s.eta, stageDate: s.stageDate || null, note: s.note,
          responsibleId: responsible ? responsible._id.toString() : (s.responsibleId?.toString?.() ?? s.responsibleId ?? null),
          responsibleName: hideWho ? TRADIO_PRODUCTION : responsible?.name ?? null,
          responsibleRole: responsible?.role ?? null,
          responsibleCompany: hideWho ? 'Tradio' : responsible?.company ?? null,
          description: s.description || '',
          // Legacy stages carry none of these — resolved here (the only
          // serialization point) rather than by migrating live documents.
          kind:   stageKindOf(s),
          status: deriveStageStatus(s),
          blocked: !!s.blocked,
          blockedReason: s.blockedReason || '',
          isDelivery: !!s.isDelivery,
          // Falls back to eta so a stage that predates the field reads as zero
          // slippage; the /eta route captures the real baseline on first revision.
          baselineEta: s.baselineEta ?? s.eta ?? null,
          etaVarianceDays: stageEtaVarianceDays({ baselineEta: s.baselineEta ?? s.eta, eta: s.eta }),
          // When the stage actually finished — null until status reaches 'done'.
          actualEnd: s.actualEnd || null,
          items: (s.items || []).map(it => ({
            name: it.name, colourway: it.colourway || '', status: it.status,
            plannedDate: it.plannedDate ?? it.dueDate ?? null,
            dueDate: it.dueDate || null, doneDate: it.doneDate || null, note: it.note || '',
          })),
          itemsDone: (s.items || []).filter(it => it.status === 'done').length,
          itemsTotal: (s.items || []).length,
          // A coordinator's note from the floor is Tradio's own until an admin releases it: a customer is not sent it.
          updates: (s.updates || []).filter(u => !(forBuyer && u.internal)).map(u => ({
            ...(u.fieldUpdateId ? { fromFloor: true, ...(forBuyer ? {} : { internal: !!u.internal }) } : {}),
            // Read by AI: the note is its plain reading. His own words go with it to Tradio and the factory, not the customer.
            ...(u.aiRead ? { aiRead: true, ...(forBuyer ? {} : { original: u.original || '' }) } : {}),
            text: u.text,
            byUser: u.byUser?._id?.toString() ?? u.byUser?.toString(),
            byUserName: forBuyer && u.byUser?.role === 'manufacturer' ? TRADIO_PRODUCTION : u.byUser?.name ?? null,
            at: u.at,
          })),
          materials: (s.materials || []).map(m => ({
            name: m.name, requiredQty: m.requiredQty, unit: m.unit, supplier: m.supplier,
            poNumber: m.poNumber, expectedDate: m.expectedDate, status: m.status,
            orderedQty: m.orderedQty, receivedQty: m.receivedQty, note: m.note,
          })),
        }
      }),
      // The plan the split had before production, as it stood. Tradio's own record: sent to admins only (a viewer
      // scoped to factories, or a customer, is not sent it).
      ...(!viewers && !forBuyer && (a.priorStages || []).length ? {
        priorStagesAt: a.priorStagesAt || null, priorStagesByName: a.priorStagesByName || '',
        priorStages: a.priorStages.map(s => ({
          name: s.name, kind: stageKindOf(s), status: deriveStageStatus(s), unitsDone: s.unitsDone, totalUnits: s.totalUnits,
          startDate: s.startDate || null, eta: effectiveEta(s) || null, actualEnd: s.actualEnd || null, note: s.note || '',
          updates: (s.updates || []).map(u => ({ text: u.text, byUserName: u.byUser?.name ?? null, at: u.at })),
        })),
      } : {}),
    }
  }),
}
}

// Every response that carries an order must be scoped to the caller: a manufacturer
// only ever sees its own assignment (same boundary as the read routes above).
const enrichFor = (order, req) =>
  enrichOrder(order, viewerSplits(req.user), { forBuyer: req.user.role === 'buyer' })

// A follow-up write that must happen once the main one has (re-pointing document links after
// a stage moves) is retried briefly, and failure is logged loudly rather than swallowed.
async function withRetry(label, fn, attempts = 3) {
  for (let i = 1; ; i++) {
    try { return await fn() } catch (err) {
      if (i >= attempts) { console.error(`[orders] CRITICAL: ${label} failed after ${attempts} attempts`, err); throw err }
    }
  }
}

// Re-points the documents filed on a split's steps after a step was inserted or moved. Each document's new position is
// worked out once from the one read here, and every write is guarded on the old position, so a retry after a write
// that did land changes nothing (a bare $inc or a parking value would move it twice).
async function repointStageDocs(label, orderId, mfrObjectId, stageIndex, to) {
  const rows = await Document.find({ orderId, mfrId: mfrObjectId, isActive: true, stageIndex }, { _id: 1, stageIndex: 1 }).lean()
  if (!rows.length) return
  const ops = rows.map(d => ({ updateOne: { filter: { _id: d._id, stageIndex: d.stageIndex }, update: { $set: { stageIndex: to(d.stageIndex) } } } }))
  await withRetry(label, () => Document.bulkWrite(ops, { ordered: false }))
}

const LINK_SCHEME_ERROR = 'E-commerce link must be a full web address starting with http:// or https://'
const BRAND_MAX = 60
/** The brand as stored: trimmed text, or { error } when it is not text or too long. */
const cleanBrand = v => {
  if (v === undefined || v === null) return { brand: '' }
  if (typeof v !== 'string') return { error: 'Brand must be text' }
  const brand = v.trim()
  return brand.length > BRAND_MAX ? { error: `Brand too long (max ${BRAND_MAX} characters)` } : { brand }
}

// Swap the plan of some of a style's splits for template steps dated from `startISO`. The steps a split had are kept
// as they stood (assignment.priorStages, added to any kept before), its Delivery step stays (or is made, on
// `deliveryISO`), and what was filed on an old step follows it into the history. Returns how many splits changed.
export async function swapPlansForTemplate(orderId, steps, { startISO, deliveryISO = 'NA', byName = '', onlyMfrId = null }) {
  // Read plain (ids, not populated people) so the steps kept as history are written back exactly as they stood.
  const plain = await Order.findById(orderId, 'buyerId assignments').lean()
  const set = {}
  const docMoves = []
  for (const [ai, a] of (plain?.assignments || []).entries()) {
    if (onlyMfrId && String(a.mfrId) !== String(onlyMfrId)) continue
    const old = a.stages || []
    const fresh = await stagesFromTemplate(steps, { order: { ...plain, _id: orderId }, asgn: a, startISO })
    const delivery = old.find(st => st.isDelivery) || makeDeliveryStage(deliveryISO)
    const kept = planSteps(old)
    const before = (a.priorStages || []).length
    set[`assignments.${ai}.stages`] = [...fresh, delivery]
    if (kept.length) {
      set[`assignments.${ai}.priorStages`] = [...(a.priorStages || []), ...kept]
      set[`assignments.${ai}.priorStagesAt`] = new Date()
      set[`assignments.${ai}.priorStagesByName`] = byName
    }
    set[`assignments.${ai}.updatedAt`] = new Date()
    docMoves.push({ mfrId: a.mfrId, old, freshCount: fresh.length, before })
  }
  if (!docMoves.length) return 0
  await Order.updateOne({ _id: orderId }, { $set: set })
  for (const m of docMoves) {
    const rows = await Document.find({ orderId, mfrId: m.mfrId, stageIndex: { $ne: null } }, { _id: 1, stageIndex: 1 }).lean()
    const ops = rows.map(d => {
      const st = m.old[d.stageIndex]
      const update = !st ? { $set: { stageIndex: null } }
        : st.isDelivery ? { $set: { stageIndex: m.freshCount } }
        : { $set: { stageIndex: null, priorStageIndex: m.before + planSteps(m.old).indexOf(st), priorStageName: st.name } }
      return { updateOne: { filter: { _id: d._id, stageIndex: d.stageIndex }, update } }
    })
    if (ops.length) await withRetry('documents to the plan kept as history', () => Document.bulkWrite(ops, { ordered: false }))
  }
  return docMoves.length
}

/** The message that stops a plan swap while updates from the floor still point at the steps about to go, or null. */
export async function waitingFloorUpdates(orderId) {
  const waiting = await FieldUpdate.countDocuments({ orderId, state: 'new' })
  return waiting ? `${waiting} update${waiting === 1 ? '' : 's'} from the floor ${waiting === 1 ? 'is' : 'are'} waiting on this style. Confirm or dismiss ${waiting === 1 ? 'it' : 'them'} in Field Updates first: the steps they point at are about to be replaced.` : null
}

const STAGES_CHANGED = { error: 'The stages changed while you were editing. Reload the order and try again.' }

// GET /api/orders
router.get('/', requireAuth, async (req, res) => {
  try {
    let query
    if (req.user.role === 'admin')        query = Order.find()
    else if (req.user.role === 'buyer')   query = Order.find({ buyerId: req.user.id })
    // A coordinator: the styles at the factories allocated to him, and only those factories' splits of them.
    else if (req.user.role === COORDINATOR_ROLE) query = Order.find({ 'assignments.mfrId': { $in: req.user.factoryIds } })
    else                                  query = Order.find({ 'assignments.mfrId': req.user.id })

    const orders = await query.populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').sort({ createdAt: -1 }).lean()
    res.json(orders.map(o => enrichFor(o, req)))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// GET /api/orders/:id
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()
    if (!order) return res.status(404).json({ error: 'Order not found' })

    const buyerIdStr = order.buyerId?._id?.toString() ?? order.buyerId?.toString()
    if (req.user.role === 'buyer' && buyerIdStr !== req.user.id)
      return res.status(403).json({ error: 'Forbidden' })

    if (req.user.role === 'manufacturer') {
      const assigned = (order.assignments || []).some(a => {
        const id = a.mfrId?._id?.toString() ?? a.mfrId?.toString()
        return id === req.user.id
      })
      if (!assigned) return res.status(403).json({ error: 'Forbidden' })
    }

    if (req.user.role === COORDINATOR_ROLE) {
      const atHisFactory = (order.assignments || []).some(a => req.user.factoryIds.includes(a.mfrId?._id?.toString() ?? a.mfrId?.toString()))
      if (!atHisFactory) return res.status(403).json({ error: 'Forbidden' })
    }

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// Shared by POST / (single order) and POST /bulk — validates a full order payload
// and creates it if valid. Centralizes rules (including the B1 required-end-date
// check) so both call sites can't drift out of sync. Returns the raw created
// Mongoose doc on success (not populated/enriched — that's caller-specific).
export async function validateAndCreateOrder({ id, buyerId, product, styleNumber, category, season, phase, totalQty, delivery, createdAt, masterOrderId, assignments: asgns, stageEtas, stageStartDates, stageNames: customStages, stageResponsibleIds, stageDescriptions, stageTotalUnits, stageKinds, colourways, fabricDetails, callout, imageDataUrl, imageUrl, ecommerceLink, techPackLink, brand, replenOf, photos }) {
  // No delivery date at creation: it is set when the style gets its manufacturer (or with a plan sent here).
  // A style in New Product Development may wait for its bulk quantity (unless a manufacturer split is made now).
  const qtyLater = isPreProduction(phase) && !(Array.isArray(asgns) && asgns.length) && (totalQty == null || totalQty === '')
  if (!id || !buyerId || !product || (!totalQty && !qtyLater))
    return { ok: false, error: 'Missing required fields' }
  if (typeof id !== 'string' || typeof product !== 'string')
    return { ok: false, error: 'Invalid input types' }
  if (id.length > 100 || product.length > 300)
    return { ok: false, error: 'Input too long' }
  // Mongoose would throw a cast or validation error for these, which surfaced as a bare 500.
  if (!qtyLater && (!Number.isInteger(Number(totalQty)) || Number(totalQty) < 1))
    return { ok: false, error: 'Total quantity must be a positive whole number' }
  if (category != null && typeof category !== 'string')
    return { ok: false, error: 'Invalid category' }
  if (phase != null && !ORDER_PHASES.includes(phase))
    return { ok: false, error: 'Invalid phase' }
  for (const [label, v] of [['stageEtas', stageEtas], ['stageStartDates', stageStartDates], ['stageNames', customStages],
    ['stageResponsibleIds', stageResponsibleIds], ['stageDescriptions', stageDescriptions], ['stageTotalUnits', stageTotalUnits], ['stageKinds', stageKinds]]) {
    if (v != null && !Array.isArray(v)) return { ok: false, error: `${label} must be a list` }
  }
  if (!/^[A-Z0-9\-]+$/i.test(id))
    return { ok: false, error: 'Order ID may only contain letters, numbers, and hyphens' }
  if (styleNumber && typeof styleNumber === 'string' && styleNumber.length > 60)
    return { ok: false, error: 'Style number too long' }
  if (category && typeof category === 'string' && category.length > 50)
    return { ok: false, error: 'Category too long' }
  if (season != null && season !== '' && typeof season !== 'string') return { ok: false, error: 'Invalid season' }
  const badSeason = await seasonError(buyerId, season)
  if (badSeason) return { ok: false, error: badSeason }
  const deliveryDate = delivery ? new Date(delivery) : null
  // 2026-02-31 must be refused, not rolled over to 3 March.
  if (typeof delivery === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(delivery) && !isoDay(delivery))
    return { ok: false, error: 'Invalid delivery date' }
  if (deliveryDate && isNaN(deliveryDate.getTime()))
    return { ok: false, error: 'Invalid delivery date' }
  // Manufacturer assignment is optional at creation — a style can be created
  // "unassigned" (see the creation wizard) and get its manufacturer + TNA
  // added later from the Style Detail page. When assignments ARE given (the
  // legacy single-order form and CSV bulk-upload path), they're validated in
  // full exactly as before.
  const hasAssignments = Array.isArray(asgns) && asgns.length > 0
  if (ecommerceLink !== undefined && ecommerceLink !== null) {
    if (typeof ecommerceLink !== 'string') return { ok: false, error: 'E-commerce link must be text' }
    if (ecommerceLink.trim().length > 2000) return { ok: false, error: 'E-commerce link too long' }
    if (normalizeLink(ecommerceLink) && !isHttpUrl(normalizeLink(ecommerceLink))) return { ok: false, error: LINK_SCHEME_ERROR }
  }
  const techPack = cleanLink(techPackLink, 'Tech pack link')
  if (techPack.error) return { ok: false, error: techPack.error }
  const brandClean = cleanBrand(brand)
  if (brandClean.error) return { ok: false, error: brandClean.error }
  if (!mongoose.Types.ObjectId.isValid(buyerId)) return { ok: false, error: 'Invalid buyer ID' }
  const buyerCheck = await User.findById(buyerId, 'role isActive').lean()
  if (!buyerCheck || buyerCheck.role !== 'buyer') return { ok: false, error: 'Buyer not found' }
  if (!buyerCheck.isActive) return { ok: false, error: 'Buyer account is inactive' }

  // Validate masterOrderId if provided: must exist and belong to the same buyer
  if (masterOrderId) {
    const mo = await MasterOrder.findById(masterOrderId, 'buyerId').lean()
    if (!mo) return { ok: false, error: `Master order "${masterOrderId}" not found` }
    if (mo.buyerId.toString() !== buyerId) return { ok: false, error: 'Master order does not belong to the selected buyer' }
  }

  // Everything below (assignment + stage validation) only applies when
  // assignments were actually submitted — a style created unassigned skips
  // all of it and gets manufacturer + TNA added later from Style Detail.
  let stages = [], etas = [], startDates = []
  let deliveryIdx = -1   // index of the mandatory Delivery step, once the stage list is resolved
  let stageResponsibleIdsResolved = [], stageDescriptionsResolved = [], stageTotalUnitsResolved = [], stageKindsResolved = []
  if (hasAssignments) {
    // Validate each assignment has valid mid and qty
    for (const a of asgns) {
      if (!a.mid) return { ok: false, error: 'Each assignment must have a manufacturer' }
      const aqty = parseInt(a.qty, 10)
      if (isNaN(aqty) || aqty < 1) return { ok: false, error: 'Each assignment quantity must be a positive number' }
      if (!mongoose.Types.ObjectId.isValid(a.mid)) return { ok: false, error: `Invalid manufacturer ID: ${a.mid}` }
    }

    // Batch-fetch all manufacturer users in one query instead of N individual lookups
    const mfrIds = asgns.map(a => a.mid)
    const mfrUsers = await User.find({ _id: { $in: mfrIds } }, 'role isActive').lean()
    const mfrMap = Object.fromEntries(mfrUsers.map(u => [u._id.toString(), u]))
    for (const a of asgns) {
      const mfrUser = mfrMap[a.mid]
      if (!mfrUser || mfrUser.role !== 'manufacturer') return { ok: false, error: `User ${a.mid} is not a manufacturer` }
      if (!mfrUser.isActive) return { ok: false, error: `Manufacturer ${a.mid} is inactive` }
    }
    const notLive = await liveGateMessage(mfrIds)
    if (notLive) return { ok: false, error: notLive }

    // Validate sum of assignment quantities equals totalQty
    const assignedTotal = asgns.reduce((sum, a) => sum + parseInt(a.qty, 10), 0)
    if (assignedTotal !== parseInt(totalQty, 10)) {
      return { ok: false, error: `Assignment quantities (${assignedTotal}) must sum to total quantity (${totalQty})` }
    }

    // Dynamic stages: admin can define custom stage names, or fall back to defaults
    stages = (Array.isArray(customStages) && customStages.length > 0)
      ? customStages.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim().slice(0, 100))
      : DEFAULT_STAGE_NAMES
    if (stages.length === 0)
      return { ok: false, error: 'At least one production stage is required' }
    if (stages.length > 50)
      return { ok: false, error: 'Too many stages (max 50)' }

    etas = stageEtas || stages.map(() => null)
    startDates = stageStartDates || stages.map(() => null)

    // The Delivery step is mandatory: it is how an order becomes Delivered. A
    // plan that already ends in one keeps it, a plan with none gets one appended,
    // and a Delivery step anywhere but last is rejected. Its dates default to the
    // order's promised delivery date, so callers never have to supply them.
    // With no delivery date yet the Delivery step is undated (NA); it takes the style's date when one is given.
    const deliveryISO = deliveryDate ? deliveryDate.toISOString().slice(0, 10) : 'NA'
    const namedDelivery = stages.findIndex(isDeliveryName)
    if (namedDelivery !== -1 && namedDelivery !== stages.length - 1)
      return { ok: false, error: 'The Delivery step must be the last step' }
    stages = [...stages]; etas = [...etas]; startDates = [...startDates]
    if (namedDelivery === -1) {
      if (stages.length >= 50) return { ok: false, error: 'Too many stages (max 50, including the mandatory Delivery step)' }
      stages.push(DELIVERY_STEP_NAME)
    }
    deliveryIdx = stages.length - 1
    if (!startDates[deliveryIdx]) startDates[deliveryIdx] = deliveryISO
    if (!etas[deliveryIdx]) etas[deliveryIdx] = deliveryISO

    // Every stage requires an explicit start date AND end date — a valid date string or
    // literal 'NA'. No more blank/null — a stage with no enforced date is exactly the gap
    // that caused a real missed-deadline incident (see docs/MIGRATION_PLAN.md context).
    // When both sides are real (non-'NA') dates, start must be on or before end.
    for (let i = 0; i < stages.length; i++) {
      // A start date is optional (NA): screens work from end dates; one given feeds the timeline and Action Items.
      const startVal = startDates[i] || 'NA'
      startDates[i] = startVal
      const endVal = etas[i]
      if (startVal !== 'NA' && isNaN(new Date(startVal).getTime()))
        return { ok: false, error: `Stage "${stages[i]}" has an invalid start date` }
      if (!endVal) return { ok: false, error: `Stage "${stages[i]}" is missing an end date` }
      if (endVal !== 'NA' && isNaN(new Date(endVal).getTime()))
        return { ok: false, error: `Stage "${stages[i]}" has an invalid end date` }
      if (startVal !== 'NA' && endVal !== 'NA' && new Date(startVal) > new Date(endVal))
        return { ok: false, error: `Stage "${stages[i]}" start date must be on or before its end date` }
    }

    // Optional per-stage responsible person (admin or manufacturer), index-aligned with
    // stages. Applied identically across every manufacturer split — one accountable
    // person per stage, not per split.
    stageResponsibleIdsResolved = stages.map(() => null)
    if (Array.isArray(stageResponsibleIds)) {
      const ids = stageResponsibleIds.filter(Boolean)
      if (ids.length > 0) {
        if (!ids.every(rid => mongoose.Types.ObjectId.isValid(rid)))
          return { ok: false, error: 'Invalid responsible person ID' }
        const respUsers = await User.find({ _id: { $in: ids } }, 'role isActive').lean()
        const respMap = Object.fromEntries(respUsers.map(u => [u._id.toString(), u]))
        for (let i = 0; i < stages.length; i++) {
          const rid = stageResponsibleIds[i]
          if (!rid) continue
          const u = respMap[rid]
          if (!u || !RESPONSIBLE_ROLES.includes(u.role))
            return { ok: false, error: `Responsible person for stage "${stages[i]}" must be an admin, manufacturer, or buyer` }
          if (!u.isActive)
            return { ok: false, error: `Responsible person for stage "${stages[i]}" is inactive` }
          stageResponsibleIdsResolved[i] = rid
        }
      }
    }

    // Optional per-stage description, index-aligned with stages.
    stageDescriptionsResolved = stages.map(() => '')
    if (Array.isArray(stageDescriptions)) {
      for (let i = 0; i < stages.length; i++) {
        const d = stageDescriptions[i]
        if (typeof d === 'string' && d.trim()) {
          if (d.trim().length > 1000) return { ok: false, error: `Description for stage "${stages[i]}" is too long (max 1000 characters)` }
          stageDescriptionsResolved[i] = d.trim()
        }
      }
    }

    // Optional per-stage target quantity — not every stage tracks the full order qty
    // (e.g. "Lab Dip Approval" might target 3 dips, not 600 pieces). Defaults to the
    // assignment's qty when not provided.
    stageTotalUnitsResolved = stages.map(() => null)
    if (Array.isArray(stageTotalUnits)) {
      for (let i = 0; i < stages.length; i++) {
        const t = stageTotalUnits[i]
        if (t === undefined || t === null || t === '') continue
        const parsed = parseInt(t, 10)
        if (isNaN(parsed) || parsed < 1) return { ok: false, error: `Target quantity for stage "${stages[i]}" must be a positive number` }
        stageTotalUnitsResolved[i] = parsed
      }
    }

    // Optional per-stage kind. Absent means 'quantity' — identical to how every
    // order behaved before this field existed. Deliberately NOT inferred from
    // whether stageTotalUnits was supplied: the single-order form sends no target
    // quantities at all, so inference would silently make every form-created order
    // all-milestone. One rule, no inference.
    stageKindsResolved = stages.map(() => 'quantity')
    if (Array.isArray(stageKinds)) {
      for (let i = 0; i < stages.length; i++) {
        const k = stageKinds[i]
        if (k === undefined || k === null || k === '') continue
        if (!STAGE_KINDS.includes(k)) return { ok: false, error: `Invalid kind "${k}" for stage "${stages[i]}" - must be one of: ${STAGE_KINDS.join(', ')}` }
        stageKindsResolved[i] = k
      }
    }
  }

  // A delivery has no garment count to track: always a milestone, whatever was sent.
  if (deliveryIdx >= 0) stageKindsResolved[deliveryIdx] = 'milestone'

  // Optional colourway list — names the per-colour stages generate their
  // checklist items from.
  const colourwaysResolved = []
  if (Array.isArray(colourways)) {
    for (const c of colourways) {
      const name = (typeof c === 'string' ? c : c?.name || '').trim()
      if (!name) continue
      if (name.length > 60) return { ok: false, error: `Colourway name too long: "${name.slice(0, 20)}…"` }
      if (colourwaysResolved.some(x => x.name.toLowerCase() === name.toLowerCase())) continue
      const hex = (typeof c === 'object' && c?.hex ? String(c.hex).trim() : '')
      if (hex && !/^#[0-9a-fA-F]{6}$/.test(hex)) return { ok: false, error: `Invalid swatch colour for "${name}" - must be a hex colour like #2C3E50` }
      colourwaysResolved.push({ name, code: (typeof c === 'object' && c?.code ? String(c.code).trim() : ''), hex })
    }
    if (colourwaysResolved.length > 40) return { ok: false, error: 'Too many colourways (max 40)' }
  }

  // Optional fabric list — a style can carry more than one (shell + trim/rib).
  const fabricDetailsResolved = []
  if (Array.isArray(fabricDetails)) {
    for (const f of fabricDetails) {
      const name = (typeof f === 'string' ? f : f?.name || '').trim()
      if (!name) continue
      if (name.length > 100) return { ok: false, error: `Fabric name too long: "${name.slice(0, 20)}…"` }
      const composition = (typeof f === 'object' && f?.composition ? String(f.composition).trim() : '')
      const gsm = (typeof f === 'object' && f?.gsm ? String(f.gsm).trim() : '')
      const supplier = (typeof f === 'object' && f?.supplier ? String(f.supplier).trim() : '')
      if (composition.length > 100) return { ok: false, error: `Fabric composition too long for "${name}"` }
      if (gsm.length > 20) return { ok: false, error: `Fabric GSM too long for "${name}"` }
      if (supplier.length > 100) return { ok: false, error: `Fabric supplier too long for "${name}"` }
      fabricDetailsResolved.push({ name, composition, gsm, supplier })
    }
    if (fabricDetailsResolved.length > 20) return { ok: false, error: 'Too many fabrics (max 20)' }
  }

  if (callout !== undefined && callout !== null) {
    if (typeof callout !== 'string') return { ok: false, error: 'Callout must be text' }
    if (callout.trim().length > 500) return { ok: false, error: 'Callout too long (max 500 characters)' }
  }

  // Optional cover photo — either an uploaded base64 image (capped small) or an
  // external link fallback, never both.
  if (imageDataUrl && imageUrl) return { ok: false, error: 'Provide either an uploaded photo or a link, not both' }
  if (imageDataUrl) {
    const m = /^data:(image\/jpeg|image\/jpg|image\/png);base64,(.+)$/.exec(imageDataUrl)
    if (!m) return { ok: false, error: 'Photo must be a JPEG or PNG image' }
    if (m[2].length * 0.75 > MAX_PRODUCT_PHOTO_SIZE) return { ok: false, error: 'Photo too large - keep it under 1MB' }
  }
  if (imageUrl) {
    if (imageUrl.trim().length > 2000) return { ok: false, error: 'Image URL too long' }
    try { const u = new URL(imageUrl.trim()); if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error() }
    catch { return { ok: false, error: 'Invalid image URL - must be a valid http(s) link' } }
  }

  // Product photos sent with the style, each tied to one of its colourways or to none; the first is the main photo.
  let photosResolved = []
  if (photos !== undefined && photos !== null) {
    if (!Array.isArray(photos)) return { ok: false, error: 'Photos must be a list' }
    if (photos.length > MAX_STYLE_PHOTOS) return { ok: false, error: `Too many photos (max ${MAX_STYLE_PHOTOS})` }
    for (const [i, p] of photos.entries()) {
      const r = stylePhotoImage(p && typeof p === 'object' ? p.image : p, `Photo ${i + 1}`)
      if (r.error) return { ok: false, error: r.error }
      if (r.image) photosResolved.push({ image: r.image, colourway: colourwayFor(p?.colourway, colourwaysResolved) })
    }
    if (photosResolved.length && (imageDataUrl || imageUrl)) return { ok: false, error: 'Send the photos or a single product photo, not both' }
  }
  const mainPhoto = photosResolved[0]?.image || null

  try {
    const created = await Order.create({
      _id: id, buyerId, product, styleNumber: styleNumber ? styleNumber.trim() : '', category, season, phase: phase || 'production', totalQty, masterOrderId: masterOrderId || null,
      imageDataUrl: mainPhoto ? (mainPhoto.startsWith('data:') ? mainPhoto : null) : (imageDataUrl || null),
      imageUrl: mainPhoto ? (mainPhoto.startsWith('data:') ? null : mainPhoto) : (imageUrl ? imageUrl.trim() : null),
      photos: photosResolved,
      delivery: deliveryDate,
      baselineDelivery: deliveryDate,
      colourways: colourwaysResolved,
      fabricDetails: fabricDetailsResolved,
      ecommerceLink: normalizeLink(ecommerceLink),
      techPackLink: techPack.link,
      brand: brandClean.brand,
      replenOf: typeof replenOf === 'string' && replenOf ? replenOf : null,
      callout: callout ? callout.trim() : '',
      createdAt: createdAt ? new Date(createdAt) : undefined,
      assignments: !hasAssignments ? [] : asgns.map((a, i) => ({
        mfrId: a.mid, qty: a.qty, status: 'Processing',
        sub: a.sub || `M${i + 1}`, note: '',
        stages: stages.map((name, si) => {
          const kind = stageKindsResolved[si]
          // A milestone or checklist stage has no meaningful garment count, so it
          // defaults to a target of 1 rather than the assignment quantity — the
          // old default is what produced "0 / 10,800 units" on a lab-dip step.
          // It must never be 0: the "first incomplete stage" predicate that five
          // frontend surfaces rely on is `unitsDone < totalUnits`, and 0 < 0 is
          // false, which would read the stage as permanently complete.
          const fallbackTotal = kind === 'quantity' ? a.qty : 1
          return {
            name, unitsDone: 0,
            totalUnits: stageTotalUnitsResolved[si] ?? fallbackTotal,
            startDate: startDates[si] || null,
            // `eta` (the "New planned date") starts unset — it's only written once
            // someone explicitly revises the schedule via /eta or /stages/bulk.
            // The one date the admin enters at creation is the PLAN, not a revision
            // of it, so it goes only into baselineEta.
            eta: null, note: '',
            baselineEta: etas[si] || null,
            kind, status: 'not_started', blocked: false, blockedReason: '',
            isDelivery: si === deliveryIdx,
            description: stageDescriptionsResolved[si] || '',
            responsibleId: stageResponsibleIdsResolved[si] || null,
          }
        }),
      })),
    })
    return { ok: true, order: created }
  } catch (err) {
    if (err.code === 11000) return { ok: false, error: 'Order ID already exists' }
    throw err
  }
}

// POST /api/orders
router.post('/', requireAuth, requireAdmin, createOrderLimiter, async (req, res) => {
  try {
    // id 'auto': the server numbers the style (Kriyaa creates this way), retrying if a number was just taken.
    let result
    if (req.body?.id === 'auto') {
      const buyer = mongoose.Types.ObjectId.isValid(req.body.buyerId) ? await User.findById(req.body.buyerId, 'code role').lean() : null
      if (!buyer || buyer.role !== 'buyer') return res.status(400).json({ error: 'Customer not found' })
      for (let attempt = 0; attempt < 4; attempt++) {
        const id = await nextStyleId(buyer.code, req.body.category, req.body.season)
        result = await validateAndCreateOrder({ ...req.body, id })
        if (result.ok || result.error !== 'Order ID already exists') break
      }
    } else {
      result = await validateAndCreateOrder(req.body)
    }
    if (!result.ok) {
      const status = result.error === 'Order ID already exists' ? 409 : 400
      return res.status(status).json({ error: result.error })
    }

    const order = await Order.findById(result.order._id).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Order Created',
      detail: `${order._id} - ${order.product}`,
    })
    await notify([order.buyerId], { type: 'order', msg: `New order created: ${order._id}`, orderId: order._id }, { exceptUserId: req.user.id })
    await notify((order.assignments || []).map(a => a.mfrId), { type: 'order', msg: `New order assigned to you: ${order._id}`, orderId: order._id }, { exceptUserId: req.user.id })

    res.status(201).json(enrichFor(order, req))
  } catch (err) {
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/bulk — CSV-driven bulk creation of many product-level orders
// under one Master Order (B2 of the TNA CSV bulk-upload feature)
router.post('/bulk', requireAuth, requireAdmin, bulkOrderLimiter, async (req, res) => {
  try {
    const { masterOrderId, rows } = req.body
    if (!masterOrderId) return res.status(400).json({ error: 'masterOrderId is required' })
    if (!Array.isArray(rows) || rows.length === 0) return res.status(400).json({ error: 'At least one row is required' })
    if (rows.length > 100) return res.status(400).json({ error: 'Too many rows (max 100 per bulk upload)' })

    const mo = await MasterOrder.findById(masterOrderId).lean()
    if (!mo) return res.status(400).json({ error: `Master order "${masterOrderId}" not found` })
    const buyerId = mo.buyerId.toString()
    const buyer = await User.findById(buyerId, 'code isActive role').lean()
    if (!buyer || buyer.role !== 'buyer') return res.status(400).json({ error: 'Buyer not found' })
    if (!buyer.isActive) return res.status(400).json({ error: 'Buyer account is inactive' })

    // Starting sequence number for auto-generated IDs — mirrors the frontend's
    // genId() convention (AdminOrders.jsx), then incremented in-memory per row
    // within this batch rather than re-queried each time. Single-instance
    // assumption (see CLAUDE.md) — safe only because AppSail runs one process.
    // Highest existing trailing number, not a document count: after a style is dropped
    // the count falls below the highest suffix and the next ID would collide with it.
    const escapedCode = String(buyer.code).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const existingIds = await Order.find({ _id: new RegExp(`^${escapedCode}-`) }, { _id: 1 }).lean()
    let seq = existingIds.reduce((max, o) => {
      const n = parseInt(String(o._id).match(/-(\d+)$/)?.[1], 10)
      return Number.isFinite(n) && n > max ? n : max
    }, 0) + 1

    const results = []
    let created = 0, failed = 0

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      try {
        let orderId = typeof row.orderId === 'string' ? row.orderId.trim() : row.orderId
        if (!orderId) {
          const firstMfr = await User.findById(row.assignments?.[0]?.mid, 'code').lean().catch(() => null)
          const cat = (row.category || 'XX').toUpperCase().slice(0, 6)
          const season = row.season || mo.season || 'XX'
          const makeId = n => `${buyer.code}-${firstMfr?.code || 'XX'}-${cat}-${season}-${String(n).padStart(3, '0')}`
          orderId = makeId(seq++)
          // Skip any number that is somehow already taken (a concurrent create).
          while (await Order.exists({ _id: orderId })) orderId = makeId(seq++)
        }

        const result = await validateAndCreateOrder({
          id: orderId, buyerId, product: row.product, category: row.category,
          season: row.season || mo.season, totalQty: row.totalQty, delivery: row.delivery,
          masterOrderId, assignments: row.assignments, stageNames: row.stageNames,
          stageStartDates: row.stageStartDates, stageEtas: row.stageEtas,
          stageResponsibleIds: row.stageResponsibleIds, stageDescriptions: row.stageDescriptions,
          stageTotalUnits: row.stageTotalUnits,
        })

        if (result.ok) {
          created++
          results.push({ row: i, success: true, orderId: result.order._id })
        } else {
          failed++
          results.push({ row: i, success: false, error: result.error })
        }
      } catch (err) {
        failed++
        results.push({ row: i, success: false, error: 'Server error creating this row' })
      }
    }

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Bulk Order Upload',
      detail: `Bulk upload: ${created} created, ${failed} failed under ${masterOrderId}`,
    })

    if (created > 0) {
      await notify([buyerId], { type: 'order', msg: `${created} new order${created !== 1 ? 's' : ''} created under Master Order ${masterOrderId}` }, { exceptUserId: req.user.id })
      const okRows = new Set(results.filter(r => r.success).map(r => r.row))
      const mfrIds = rows.flatMap((row, i) => okRows.has(i) ? (row.assignments || []).map(a => a.mid) : [])
      await notify(mfrIds, { type: 'order', msg: `You were assigned to new orders under Master Order ${masterOrderId}` }, { exceptUserId: req.user.id })
    }

    res.status(200).json({ total: rows.length, created, failed, results })
  } catch (err) {
    console.error('[orders bulk]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// PATCH /api/orders/:orderId/assignments/:mfrId  — update order-level status + note
router.post('/:orderId/assignments/:mfrId', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    const { status, note } = req.body

    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    // BRD §3: Buyers cannot update production stages or status
    if (req.user.role === 'buyer')
      return res.status(403).json({ error: 'Buyers cannot update order status' })
    if (req.user.role === 'manufacturer' && String(req.user.id) !== String(mfrId))
      return res.status(403).json({ error: 'Forbidden' })
    if (!status || !ORDER_STATUS_VALUES.includes(status))
      return res.status(400).json({ error: `Invalid status. Must be one of: ${ORDER_STATUS_VALUES.join(', ')}` })
    if (note !== undefined && note !== null && typeof note === 'string' && note.length > 1000)
      return res.status(400).json({ error: 'Note too long (max 1000 characters)' })
    // Delayed follows the plan: it shows by itself when an open step or the delivery date has passed.
    if (status === 'Delayed')
      return res.status(400).json({ error: 'Delayed is set automatically when a step or the delivery date has passed. To record a delay, move that step\'s date.' })
    if (status === 'On Hold' && !(typeof note === 'string' && note.trim()))
      return res.status(400).json({ error: 'Give the reason for putting it on hold' })

    // The Delivery step is the single source of truth for "delivered": a split is
    // Delivered exactly when its Delivery step is done. A manual status must not
    // contradict that, so closing or reopening the step is how it changes.
    const current = await Order.findOne({ _id: orderId, 'assignments.mfrId': mfrId }, { 'assignments.$': 1 }).lean()
    if (!current) return res.status(404).json({ error: 'Order or assignment not found' })
    const currentStages = current.assignments?.[0]?.stages || []
    const deliveryAt = deliveryStageIndex(currentStages)
    if (deliveryAt !== -1) {
      const stepDone = deriveStageStatus(currentStages[deliveryAt]) === 'done'
      if (status === 'Delivered' && !stepDone)
        return res.status(400).json({ error: 'Close the Delivery step to mark this split Delivered' })
      if (status !== 'Delivered' && stepDone)
        return res.status(400).json({ error: 'This split is Delivered. Reopen its Delivery step to change the status' })
    }

    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': mfrId },
      { $set: {
        'assignments.$.status':    status,
        'assignments.$.note':      note ?? '',
        'assignments.$.updatedAt': new Date(),
        // On hold since the day it was first put there: a later reason on the same hold keeps that day.
        'assignments.$.onHoldSince': status !== 'On Hold' ? null
          : current.assignments?.[0]?.status === 'On Hold' ? current.assignments[0].onHoldSince || current.assignments[0].updatedAt || new Date()
          : new Date(),
      }},
      { new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Status Updated',
      detail: `${orderId}: assignment status → ${status}${note ? ' | ' + note.slice(0, 200) : ''}`,
    })
    await notifyOrderChange(order, req.user, { msg: `Order ${orderId} status updated to: ${status}`, orderId })
    if (req.user.role === 'admin')
      await notify([mfrId], { type: 'status', msg: `Your order ${orderId} was updated to: ${status}`, orderId }, { exceptUserId: req.user.id })

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments — add a manufacturer to a style (admin
// only). The creation wizard leaves new styles unassigned; this is how the
// first (or an additional) manufacturer split gets added afterwards, from the
// Style Detail page, with an empty stage list — TNA is built separately via
// /stages/insert or /stages/bulk once the assignment exists.
router.post('/:orderId/assignments', requireAuth, requireAdmin, updateLimiter, async (req, res) => {
  try {
    const { orderId } = req.params
    const { mfrId, qty, sub, delivery } = req.body
    if (!mfrId || !mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const aqty = parseInt(qty, 10)
    if (isNaN(aqty) || aqty < 1)
      return res.status(400).json({ error: 'Quantity must be a positive number' })

    const mfrUser = await User.findById(mfrId, 'role isActive').lean()
    if (!mfrUser || mfrUser.role !== 'manufacturer') return res.status(400).json({ error: 'Manufacturer not found' })
    if (!mfrUser.isActive) return res.status(400).json({ error: 'Manufacturer account is inactive' })
    const notLive = await liveGateMessage([mfrId])
    if (notLive) return res.status(400).json({ error: notLive })

    const existing = await Order.findById(orderId).lean()
    if (!existing) return res.status(404).json({ error: 'Order not found' })
    if ((existing.assignments || []).some(a => a.mfrId?.toString() === mfrId))
      return res.status(400).json({ error: 'This manufacturer is already assigned to this style' })

    const nextSub = sub && typeof sub === 'string' && sub.trim() ? sub.trim().slice(0, 20) : `M${(existing.assignments || []).length + 1}`

    // A style in production may get its expected delivery date with its first manufacturer: the plan ends in a
    // Delivery step on it. Without one the Delivery step is undated (NA) and takes the date when it is given.
    let deliveryISO = existing.delivery ? new Date(existing.delivery).toISOString().slice(0, 10) : null
    let setDelivery = null
    if (!isPreProduction(existing.phase) && !deliveryISO && delivery !== undefined && delivery !== null && delivery !== '') {
      if (!isoDay(delivery))
        return res.status(400).json({ error: 'Invalid delivery date (YYYY-MM-DD)' })
      deliveryISO = delivery
      setDelivery = new Date(delivery)
    }

    // Only if that manufacturer is still not on the style: a double click or a retry must not add the same split twice.
    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': { $ne: mfrId } },
      // Starts with just the mandatory Delivery step; the TNA builder adds the rest in front of it. A style still
      // in New Product Development starts with the standard development plan instead, and no Delivery step yet.
      { ...(setDelivery ? { $set: { delivery: setDelivery, ...(existing.baselineDelivery ? {} : { baselineDelivery: setDelivery }) } } : {}),
        $push: { assignments: { mfrId, qty: aqty, status: 'Processing', sub: nextSub, note: '', stages: isPreProduction(existing.phase)
        // No Delivery step until the style moves to production and gets a delivery date.
        ? makeDevelopmentStages(getToday())
        : [makeDeliveryStage(deliveryISO || 'NA')] } } },
      { new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()
    if (!order) return res.status(400).json({ error: 'This manufacturer is already assigned to this style' })

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Manufacturer Assigned',
      detail: `${orderId}: added manufacturer ${mfrUser._id} (${nextSub}, qty ${aqty}) by ${req.user.name}`,
    })
    await notify([mfrUser._id], { type: 'order', msg: `New order assigned to you: ${orderId}`, orderId }, { exceptUserId: req.user.id })

    res.status(201).json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/reassign — hand one manufacturer split to a
// different manufacturer (admin only). The plan, progress, notes and updates stay exactly as they
// are; only who owns the split changes. Stages the old manufacturer was responsible for move to the
// new one, and the split's documents are re-pointed so they stay with it. The old manufacturer loses
// access to the order, the new one gains it. Body: { newMfrId, qty? } (qty defaults to the current).
router.post('/:orderId/assignments/:mfrId/reassign', requireAuth, requireAdmin, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    const { newMfrId, qty } = req.body || {}
    if (!mongoose.Types.ObjectId.isValid(mfrId)) return res.status(400).json({ error: 'Invalid manufacturer ID' })
    if (!newMfrId || !mongoose.Types.ObjectId.isValid(newMfrId)) return res.status(400).json({ error: 'Choose the new manufacturer' })
    const oldId = new mongoose.Types.ObjectId(mfrId)
    const newId = new mongoose.Types.ObjectId(String(newMfrId))
    if (oldId.equals(newId)) return res.status(400).json({ error: 'That manufacturer is already assigned to this split' })

    let newQty = null
    if (qty !== undefined && qty !== null && qty !== '') {
      newQty = Number(qty)
      if (!Number.isInteger(newQty) || newQty < 1) return res.status(400).json({ error: 'Quantity must be a positive whole number' })
    }

    const target = await User.findById(newId, 'role isActive company').lean()
    if (!target || target.role !== 'manufacturer') return res.status(400).json({ error: 'Manufacturer not found' })
    if (!target.isActive) return res.status(400).json({ error: 'Manufacturer account is inactive' })
    const notLive = await liveGateMessage([String(newId)])
    if (notLive) return res.status(400).json({ error: notLive })

    const existing = await Order.findById(orderId).lean()
    if (!existing) return res.status(404).json({ error: 'Order not found' })
    const asgn = (existing.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!asgn) return res.status(404).json({ error: 'Assignment not found' })
    if ((existing.assignments || []).some(a => a.mfrId?.toString() === String(newId)))
      return res.status(400).json({ error: 'This manufacturer is already assigned to this style' })
    if (asgn.status === 'Delivered')
      return res.status(400).json({ error: 'This split is already delivered, so its manufacturer cannot be changed' })

    // One atomic write, guarded on the split still belonging to the old manufacturer and the new
    // one still not being on the order, so two admins cannot cross over or create a duplicate.
    const set = { 'assignments.$[a].mfrId': newId, 'assignments.$[a].updatedAt': new Date(), 'assignments.$[a].stages.$[s].responsibleId': newId }
    if (newQty != null) set['assignments.$[a].qty'] = newQty
    const moved = await Order.updateOne(
      { _id: orderId, assignments: { $elemMatch: { mfrId: oldId } }, 'assignments.mfrId': { $ne: newId } },
      { $set: set },
      { arrayFilters: [{ 'a.mfrId': oldId }, { 's.responsibleId': oldId }] }
    )
    if (moved.modifiedCount === 0) return res.status(409).json({ error: 'This split changed while you were working. Refresh the page and try again.' })

    // The split's documents follow it, so the new manufacturer sees them and the old one does not.
    await withRetry('document re-point after reassignment', () => Document.updateMany(
      { orderId, mfrId: oldId }, { $set: { mfrId: newId } }
    ))

    const order = await Order.findById(orderId)
      .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS)
      .populate('assignments.stages.responsibleId', 'name company code role')
      .populate('assignments.stages.updates.byUser', 'name role').lean()

    const former = await User.findById(oldId, 'company').lean()
    await AuditLog.create({
      byUser: req.user.id,
      action: 'Manufacturer Reassigned',
      detail: `${orderId}: ${asgn.sub} moved from ${former?.company || oldId} to ${target.company || newId}${newQty != null && newQty !== asgn.qty ? `, qty ${asgn.qty} to ${newQty}` : ''} by ${req.user.name}`,
    })
    await notify([newId], { type: 'order', msg: `New order assigned to you: ${orderId}`, orderId }, { exceptUserId: req.user.id })
    await notify([oldId], { type: 'order', msg: `${orderId} has been reassigned to another manufacturer`, orderId }, { exceptUserId: req.user.id })

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/delivered-qty — record how many pieces were actually
// delivered for a split. Delivery quantities often differ from the order quantity (short or over
// shipments), so this is its own figure; it never changes `qty`. Admin, or the split's own
// manufacturer (who ships it). The customer cannot set it. Body: { deliveredQty } (a whole number
// >= 0, or null / '' to clear it). May be updated before the Delivery step closes, for part shipments.
router.post('/:orderId/assignments/:mfrId/delivered-qty', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId)) return res.status(400).json({ error: 'Invalid manufacturer ID' })
    if (req.user.role === 'buyer') return res.status(403).json({ error: 'Only Tradio or the manufacturer can record the delivered quantity' })
    if (req.user.role === 'manufacturer' && String(req.user.id) !== mfrId) return res.status(403).json({ error: 'Forbidden' })

    const raw = req.body?.deliveredQty
    let value = null
    if (raw !== null && raw !== undefined && raw !== '') {
      value = Number(raw)
      if (!Number.isInteger(value) || value < 0 || value > 1e9)
        return res.status(400).json({ error: 'Delivered quantity must be a whole number, 0 or more' })
    }

    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const existing = await Order.findById(orderId).lean()
    if (!existing) return res.status(404).json({ error: 'Order not found' })
    const asgn = (existing.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!asgn) return res.status(404).json({ error: 'Assignment not found' })

    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': mfrObjectId },
      { $set: { 'assignments.$[asgn].deliveredQty': value, 'assignments.$[asgn].updatedAt': new Date() } },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }], new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()
    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    const gap = value == null ? '' : value === asgn.qty ? ' (matches the order)' : ` (${value > asgn.qty ? `${value - asgn.qty} over` : `${asgn.qty - value} short of`} ${asgn.qty} ordered)`
    await AuditLog.create({
      byUser: req.user.id,
      action: 'Delivered Quantity Updated',
      detail: value == null
        ? `${orderId}: ${asgn.sub} delivered quantity cleared by ${req.user.name}`
        : `${orderId}: ${asgn.sub} delivered ${value}${gap} by ${req.user.name}`,
    })
    if (value != null) await notifyOrderChange(order, req.user, { msg: `Delivered quantity on ${orderId}: ${value} pcs${gap}`, orderId })

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/stages/bulk — update many stages in one write.
//
// MUST stay registered ABOVE the /:stageIndex route below: Express matches in
// declaration order, so the other route would otherwise capture this path with
// stageIndex = 'bulk' → NaN → a misleading "Invalid stage index".
//
// This is what makes the daily-update grid viable. It also fixes a reachable
// failure: the previous approach fired one request per changed stage, and
// updateLimiter allows 120/hr/user — two bulk edits on a 27-stage order plus an
// apply-to-siblings run exhausts it. Progress on quantity stages deliberately
// stays on the single-stage route, where the materials gate lives.
const BULK_STAGE_MAX = 50
router.post('/:orderId/assignments/:mfrId/stages/bulk', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)

    const { stages: rows } = req.body
    if (!Array.isArray(rows) || rows.length === 0)
      return res.status(400).json({ error: 'Provide a non-empty stages array' })
    if (rows.length > BULK_STAGE_MAX)
      return res.status(400).json({ error: `Too many stages in one request (max ${BULK_STAGE_MAX})` })

    if (req.user.role === 'manufacturer' && String(req.user.id) !== String(mfrId))
      return res.status(403).json({ error: 'Forbidden' })

    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!existingAsgn) return res.status(404).json({ error: 'Assignment not found' })
    const allStages = existingAsgn.stages || []

    const seen = new Set()
    const setFields = { 'assignments.$[asgn].updatedAt': new Date() }
    const touched = []
    const newOwners = [] // steps handed to someone new in this save, for notifications

    // Validate EVERY row before writing ANY. All-or-nothing is the point: the
    // old serial loop could fail on stage 14 and leave 13 saved.
    for (const row of rows) {
      const i = parseInt(row?.index, 10)
      if (isNaN(i) || i < 0 || i >= allStages.length)
        return res.status(400).json({ error: `Invalid stage index ${row?.index} (0–${allStages.length - 1})` })
      if (seen.has(i))
        return res.status(400).json({ error: `Duplicate entry for stage index ${i}` })
      seen.add(i)

      const stage = allStages[i]
      const kind = row.kind ?? stageKindOf(stage)
      const has = k => Object.prototype.hasOwnProperty.call(row, k)
      const p = f => `assignments.$[asgn].stages.${i}.${f}`

      if (req.user.role === 'manufacturer') {
        const planKeys = PLAN_ONLY_STAGE_KEYS.filter(k => has(k))
        if (planKeys.length)
          return res.status(403).json({ error: `Only an admin can change the plan (not: ${planKeys.join(', ')})` })
      }

      if ((has('blocked') || has('blockedReason')) && req.user.role !== 'admin')
        return res.status(403).json({ error: `Stage ${i + 1}: only Tradio can mark a step blocked or unblock it` })
      if (req.user.role === 'buyer') {
        if (!buyerMayWriteStage(req.user, stage))
          return res.status(403).json({ error: `Forbidden on stage ${i + 1} - buyers may only update stages they own` })
        if (stage.isDelivery)
          return res.status(403).json({ error: 'Only Tradio or the manufacturer can confirm delivery' })
        const attempted = Object.keys(row).filter(k => !['index', 'status', 'blocked', 'blockedReason'].includes(k))
        if (attempted.length)
          return res.status(403).json({ error: `Buyers may only set status (not: ${attempted.join(', ')})` })
      }

      if (has('kind')) {
        if (!STAGE_KINDS.includes(row.kind))
          return res.status(400).json({ error: `Invalid kind "${row.kind}" on stage ${i + 1}` })
        setFields[p('kind')] = row.kind
      }

      if (stage.isDelivery) {
        if (has('kind') && row.kind !== 'milestone')
          return res.status(400).json({ error: `Stage ${i + 1} is the Delivery step and must stay a milestone` })
        if (has('totalUnits'))
          return res.status(400).json({ error: `Stage ${i + 1} is the Delivery step; its target cannot be changed` })
      }

      if (has('totalUnits')) {
        const t = parseInt(row.totalUnits, 10)
        if (isNaN(t) || t < 1) return res.status(400).json({ error: `Target quantity on stage ${i + 1} must be a positive number` })
        if (t < (stage.unitsDone || 0)) return res.status(400).json({ error: `Target quantity on stage ${i + 1} cannot be below units already completed (${stage.unitsDone})` })
        setFields[p('totalUnits')] = t
      }

      if (has('responsibleId')) {
        if (row.responsibleId) {
          if (!mongoose.Types.ObjectId.isValid(row.responsibleId))
            return res.status(400).json({ error: `Invalid responsible person ID on stage ${i + 1}` })
          const u = await User.findById(row.responsibleId, 'role isActive').lean()
          if (!u || !RESPONSIBLE_ROLES.includes(u.role))
            return res.status(400).json({ error: `Responsible person on stage ${i + 1} must be an admin, manufacturer, or buyer` })
          if (!u.isActive) return res.status(400).json({ error: `Responsible person on stage ${i + 1} is inactive` })
          const wrongOwner = ownerSplitProblem(u, existingOrder, existingAsgn)
          if (wrongOwner) return res.status(400).json({ error: `Stage ${i + 1}: ${wrongOwner}` })
          if (u.role === 'buyer' && stage.isDelivery)
            return res.status(400).json({ error: 'The customer cannot own the Delivery step; only Tradio or the manufacturer confirms delivery' })
        }
        setFields[p('responsibleId')] = row.responsibleId || null
        if (row.responsibleId && String(row.responsibleId) !== String(stage.responsibleId || ''))
          newOwners.push({ userId: row.responsibleId, stageName: stage.name })
      }

      if (has('description')) {
        const d = String(row.description ?? '').trim()
        if (d.length > 1000) return res.status(400).json({ error: `Description on stage ${i + 1} is too long (max 1000 characters)` })
        setFields[p('description')] = d
      }

      if (has('blocked')) setFields[p('blocked')] = !!row.blocked
      if (has('blockedReason')) {
        const r = String(row.blockedReason ?? '').trim()
        if (r.length > 300) return res.status(400).json({ error: `Blocked reason on stage ${i + 1} is too long (max 300 characters)` })
        setFields[p('blockedReason')] = r
      }

      // Dates: same rules as the single-stage /eta route, including the
      // baseline capture on first revision.
      const badDate = (label, v) => {
        if (v === null || v === undefined || v === '') return `${label} on stage ${i + 1} cannot be blank - use "NA"`
        if (v !== 'NA' && isNaN(new Date(v).getTime())) return `Invalid ${label} on stage ${i + 1}`
        return null
      }
      if (has('eta')) {
        const err = badDate('end date', row.eta); if (err) return res.status(400).json({ error: err })
      }
      if (has('startDate')) {
        const err = badDate('start date', row.startDate); if (err) return res.status(400).json({ error: err })
      }
      const effStart = has('startDate') ? row.startDate : stage.startDate
      const effEnd = has('eta') ? row.eta : stage.eta
      if (effStart && effEnd && effStart !== 'NA' && effEnd !== 'NA' && new Date(effStart) > new Date(effEnd))
        return res.status(400).json({ error: `Stage ${i + 1}: start date must be on or before the end date` })
      if (has('startDate')) setFields[p('startDate')] = row.startDate
      if (has('eta')) {
        setFields[p('eta')] = row.eta
        if (row.eta !== stage.eta && !stage.baselineEta) setFields[p('baselineEta')] = stage.eta ?? row.eta
      }

      // Backdating — "it actually finished on the 3rd" — same rule as the
      // single-stage route: only meaningful alongside status: 'done' below,
      // harmless (and ignored) otherwise.
      if (has('actualEnd')) {
        if (typeof row.actualEnd !== 'string' || isNaN(new Date(row.actualEnd).getTime()))
          return res.status(400).json({ error: `Invalid actual completion date on stage ${i + 1}` })
        if (dayNumber(row.actualEnd) > dayNumber(getToday()))
          return res.status(400).json({ error: `Actual completion date on stage ${i + 1} cannot be in the future` })
      }

      if (has('status')) {
        if (!STAGE_STATUS_VALUES.includes(row.status))
          return res.status(400).json({ error: `Invalid status "${row.status}" on stage ${i + 1}` })
        if (kind === 'quantity')
          return res.status(400).json({ error: `Stage ${i + 1} tracks units - update its progress from the stage itself, not here` })
        // Checklist full-close gate: the stage can't say done while its own
        // items say otherwise. No override.
        if (kind === 'checklist' && row.status === 'done') {
          const items = stage.items || []
          const pendingItems = items.filter(it => it.status !== 'done')
          if (pendingItems.length > 0)
            return res.status(400).json({ error: `Stage ${i + 1}: cannot mark done - ${pendingItems.length} of ${items.length} checklist item(s) still pending` })
        }
        const nextUnits = mirroredUnits(row.status, has('totalUnits') ? parseInt(row.totalUnits, 10) : (stage.totalUnits ?? 0))
        // The mirror raises unitsDone, so the materials gate must apply here too.
        const isTrims = (stage.name || '').trim().toLowerCase() === 'trims order'
        const pending = (stage.materials || []).filter(m => isTrims ? m.status === 'pending' : m.status !== 'received')
        if (pending.length > 0 && nextUnits > (stage.unitsDone || 0))
          return res.status(400).json({ error: `Stage ${i + 1}: cannot advance - ${pending.length} material(s) still pending${isTrims ? '' : '/ordered'}` })
        setFields[p('status')] = row.status
        setFields[p('unitsDone')] = nextUnits
        setFields[p('actualEnd')] = deriveActualEnd(row.status, stage.actualEnd, has('actualEnd') ? row.actualEnd : undefined)
      } else if (has('kind') && row.kind !== 'quantity') {
        // Kind flipped without an explicit status — re-derive so the two can't disagree.
        const s = deriveStageStatus(stage)
        if (row.kind === 'checklist' && s === 'done') {
          const items = stage.items || []
          const pendingItems = items.filter(it => it.status !== 'done')
          if (pendingItems.length > 0)
            return res.status(400).json({ error: `Stage ${i + 1}: cannot mark done - ${pendingItems.length} of ${items.length} checklist item(s) still pending` })
        }
        setFields[p('status')] = s
        setFields[p('unitsDone')] = mirroredUnits(s, has('totalUnits') ? parseInt(row.totalUnits, 10) : (stage.totalUnits ?? 0))
        setFields[p('actualEnd')] = deriveActualEnd(s, stage.actualEnd)
      }

      // A target change with no status or kind change still has to keep the mirror.
      if (has('totalUnits') && !has('status') && !has('kind')) {
        const r = reconcileForTotal(stage, parseInt(row.totalUnits, 10))
        setFields[p('status')] = r.status
        setFields[p('unitsDone')] = r.unitsDone
        setFields[p('actualEnd')] = r.actualEnd
      }

      touched.push(i)
    }

    // Closing the Delivery step marks this split delivered; reopening it puts it back to Processing.
    const deliveryAtBulk = deliveryStageIndex(allStages)
    const deliveryStepStatus = deliveryAtBulk !== -1 ? setFields[`assignments.$[asgn].stages.${deliveryAtBulk}.status`] : undefined
    const bulkAsgnStatus = deliveryStepStatus !== undefined ? statusAfterDeliveryStep(existingAsgn.status, deliveryStepStatus) : null
    if (bulkAsgnStatus) setFields['assignments.$[asgn].status'] = bulkAsgnStatus

    // One atomic write — single-document updates are atomic in MongoDB.
    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': mfrObjectId },
      { $set: setFields },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }], new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    if (bulkAsgnStatus) await AuditLog.create({
      byUser: req.user.id,
      action: bulkAsgnStatus === 'Delivered' ? 'Order Delivered' : 'Delivery Reopened',
      detail: `${orderId}: split is now ${bulkAsgnStatus} (Delivery step ${deliveryStepStatus}) by ${req.user.name}`,
    })

    // One audit entry summarizing the batch, not one per stage.
    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stages Bulk Updated',
      detail: `${orderId}: ${touched.length} stage(s) updated by ${req.user.name} [${touched.map(i => i + 1).join(', ')}]`,
    })
    if (req.user.role === 'buyer') await notifyApproval(mfrId, req.user, orderId, touched.filter(i => rows.find(r => parseInt(r.index, 10) === i)?.status === 'done').map(i => allStages[i].name))
    else await notifyOrderChange(order, req.user, { msg: `Production update on ${orderId}: ${touched.length} stage${touched.length !== 1 ? 's' : ''} updated`, orderId })
    await notifyNewOwners(orderId, req.user, newOwners)

    res.json({ ...enrichFor(order, req), updated: touched.length })
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/stages/start-plan - fill an empty plan in one go (admin only).
// Body { from: 'style', fromOrderId, fromMfrId? } copies another style's plan in the same master order, on its dates;
// { from: 'template', startDate } uses the customer's saved template, dated from startDate. The steps go in front of
// the Delivery step, not started. Only an empty plan (nothing but Delivery) is filled, so nothing is ever doubled.
router.post('/:orderId/assignments/:mfrId/stages/start-plan', requireAuth, requireAdmin, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId)) return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const { from, fromOrderId, fromMfrId, startDate } = req.body || {}
    if (from !== 'style' && from !== 'template') return res.status(400).json({ error: "from must be 'style' or 'template'" })

    const order = await Order.findById(orderId).lean()
    if (!order) return res.status(404).json({ error: 'Order not found' })
    const asgn = (order.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!asgn) return res.status(404).json({ error: 'Assignment not found' })
    const stages = asgn.stages || []
    const { replace } = req.body || {}
    // { from: 'template', startDate, replace: true } swaps a plan that has steps for the template: the steps it had
    // are kept as they stood (shown under "Before production" / earlier plan), with what was filed on them.
    if (planSteps(stages).length && replace === true && from === 'template') {
      const tpl = await planTemplateFor(order)
      if (!tpl || !tpl.steps.length) return res.status(404).json({ error: 'This customer has no saved plan template yet' })
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startDate || ''))) return res.status(400).json({ error: 'Give the date the plan starts (YYYY-MM-DD)' })
      const blocked = await waitingFloorUpdates(orderId)
      if (blocked) return res.status(400).json({ error: blocked })
      const when = order.delivery ? new Date(order.delivery).toISOString().slice(0, 10) : 'NA'
      await swapPlansForTemplate(orderId, tpl.steps, { startISO: startDate, deliveryISO: isPreProduction(order.phase) ? 'NA' : when, byName: req.user.name || '', onlyMfrId: mfrObjectId })
      // A style still being developed has no Delivery step: the swap does not give it one.
      if (isPreProduction(order.phase)) await Order.updateOne({ _id: orderId }, { $pull: { 'assignments.$[asgn].stages': { isDelivery: true } } }, { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }] })
      await AuditLog.create({ byUser: req.user.id, action: 'Plan Replaced', detail: `${orderId}: ${planSteps(stages).length} steps replaced with the customer's plan template (${tpl.steps.length} steps from ${startDate}) by ${req.user.name}; the earlier steps are kept as history` })
      const swappedOrder = await Order.findById(orderId)
        .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS)
        .populate('assignments.stages.responsibleId', 'name company code role')
        .populate('assignments.stages.updates.byUser', 'name role').lean()
      return res.json(enrichFor(swappedOrder, req))
    }
    if (planSteps(stages).length) return res.status(400).json({ error: 'This plan already has steps. Starting from a copy fills an empty plan only.' })

    let fresh
    let source
    if (from === 'style') {
      if (typeof fromOrderId !== 'string' || fromOrderId === orderId) return res.status(400).json({ error: 'Choose the style to copy from' })
      const src = await Order.findById(fromOrderId).lean()
      if (!src || !order.masterOrderId || src.masterOrderId !== order.masterOrderId)
        return res.status(400).json({ error: 'Copy from a style in the same master order' })
      const srcAsgn = (src.assignments || []).find(a => (fromMfrId ? a.mfrId?.toString() === String(fromMfrId) : planSteps(a.stages).length))
      if (!srcAsgn || !planSteps(srcAsgn.stages).length) return res.status(400).json({ error: 'That style has no plan to copy yet' })
      fresh = await stagesFromSibling(src, srcAsgn, { order, asgn })
      source = `the plan of ${src.product} (${src._id})`
    } else {
      const tpl = await planTemplateFor(order)
      if (!tpl || !tpl.steps.length) return res.status(404).json({ error: 'This customer has no saved plan template yet' })
      try { fresh = await stagesFromTemplate(tpl.steps, { order, asgn, startISO: startDate }) }
      catch (e) { if (e.status === 400) return res.status(400).json({ error: e.message }); throw e }
      source = `the customer's plan template, from ${startDate}`
    }
    if (stages.length + fresh.length > 50) return res.status(400).json({ error: 'That would take the plan past 50 steps' })

    const deliveryAt = deliveryStageIndex(stages)
    const index = deliveryAt === -1 ? stages.length : deliveryAt
    const inserted = await Order.updateOne(
      { _id: orderId, assignments: { $elemMatch: { mfrId: mfrObjectId, stages: { $size: stages.length } } } },
      { $push: { 'assignments.$[asgn].stages': { $each: fresh, $position: index } }, $set: { 'assignments.$[asgn].updatedAt': new Date() } },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }] }
    )
    if (inserted.modifiedCount === 0) return res.status(409).json(STAGES_CHANGED)
    // Documents on the Delivery step move down with it.
    await repointStageDocs('document shift after plan start', orderId, mfrObjectId, { $gte: index }, i => i + fresh.length)

    await AuditLog.create({ byUser: req.user.id, action: 'Plan Started', detail: `${orderId}: ${fresh.length} steps from ${source} by ${req.user.name}` })
    const updated = await Order.findById(orderId)
      .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS)
      .populate('assignments.stages.responsibleId', 'name company code role')
      .populate('assignments.stages.updates.byUser', 'name role').lean()
    res.json(enrichFor(updated, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/stages/insert — insert a new stage
// into an already-created order's plan (admin only). The stage list is otherwise
// fixed at creation — this is the one way to add a step later (e.g. a TNA
// revision adds "Fit Sample" that wasn't in the original plan). Registered above
// the generic /stages/:stageIndex route, same reason /stages/bulk is: Express
// would otherwise match "insert" as a stageIndex and 400 on the parseInt.
router.post('/:orderId/assignments/:mfrId/stages/insert', requireAuth, requireAdmin, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)

    const { name, kind, totalUnits, eta, description, responsibleId, status, actualEnd } = req.body
    if (!name?.trim()) return res.status(400).json({ error: 'Stage name is required' })
    if (kind !== undefined && kind !== null && !STAGE_KINDS.includes(kind))
      return res.status(400).json({ error: `Invalid kind - must be one of: ${STAGE_KINDS.join(', ')}` })
    const resolvedKind = kind || 'quantity'
    if (status !== undefined && status !== null && !STAGE_STATUS_VALUES.includes(status))
      return res.status(400).json({ error: `Invalid status - must be one of: ${STAGE_STATUS_VALUES.join(', ')}` })

    // Same date rules as creation and /eta: a real date or literal "NA", never blank.
    const invalidDateMsg = (label, val) => {
      if (val === null || val === undefined || val === '') return `${label} cannot be blank - use "NA" if it doesn't apply`
      if (val !== 'NA' && isNaN(new Date(val).getTime())) return `Invalid ${label} - must be a date or "NA"`
      return null
    }
    // No start date means NA (screens work from end dates); the end date is still required.
    const startDate = req.body.startDate === undefined || req.body.startDate === null || req.body.startDate === '' ? 'NA' : req.body.startDate
    let dateErr = invalidDateMsg('start date', startDate)
    if (dateErr) return res.status(400).json({ error: dateErr })
    dateErr = invalidDateMsg('end date', eta)
    if (dateErr) return res.status(400).json({ error: dateErr })
    if (startDate !== 'NA' && eta !== 'NA' && new Date(startDate) > new Date(eta))
      return res.status(400).json({ error: 'Start date must be on or before the end date' })

    let resolvedResponsibleId = null
    let insertOwner = null
    if (responsibleId) {
      if (!mongoose.Types.ObjectId.isValid(responsibleId))
        return res.status(400).json({ error: 'Invalid responsible person ID' })
      const u = await User.findById(responsibleId, 'role isActive').lean()
      if (!u || !RESPONSIBLE_ROLES.includes(u.role))
        return res.status(400).json({ error: 'Responsible person must be an admin, manufacturer, or buyer' })
      if (!u.isActive) return res.status(400).json({ error: 'Responsible person is inactive' })
      resolvedResponsibleId = responsibleId
      insertOwner = u
    }

    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!existingAsgn) return res.status(404).json({ error: 'Assignment not found' })
    const insertOwnerProblem = ownerSplitProblem(insertOwner, existingOrder, existingAsgn)
    if (insertOwnerProblem) return res.status(400).json({ error: insertOwnerProblem })
    const stages = existingAsgn.stages || []
    if (stages.length >= 50)
      return res.status(400).json({ error: 'This order already has the maximum of 50 stages' })

    let index = req.body.index === undefined || req.body.index === null ? stages.length : parseInt(req.body.index, 10)
    if (isNaN(index) || index < 0 || index > stages.length)
      return res.status(400).json({ error: `Invalid insert position (0–${stages.length})` })
    // The Delivery step always stays last: anything aimed at or after it lands just before it.
    const deliveryAt = deliveryStageIndex(stages)
    if (isDeliveryName(name) && deliveryAt !== -1)
      return res.status(400).json({ error: 'This plan already has a Delivery step' })
    if (deliveryAt !== -1 && index > deliveryAt) index = deliveryAt

    const resolvedTotalUnits = totalUnits != null
      ? parseInt(totalUnits, 10)
      : (resolvedKind === 'quantity' ? (existingAsgn.qty || 1) : 1)
    if (isNaN(resolvedTotalUnits) || resolvedTotalUnits < 1)
      return res.status(400).json({ error: 'Target quantity must be a positive number' })

    // A new stage can be inserted already-closed (e.g. a TNA revision adds a step
    // that, per the buyer's own tracker, already happened). If status isn't
    // 'done', actualEnd is never taken from the request — it's always derived.
    const resolvedStatus = status || 'not_started'
    const resolvedActualEnd = resolvedStatus === 'done' ? (actualEnd || new Date().toISOString().slice(0, 10)) : null
    const resolvedUnitsDone = mirroredUnits(resolvedStatus, resolvedTotalUnits)

    const newStage = {
      name: name.trim(), unitsDone: resolvedUnitsDone, totalUnits: resolvedTotalUnits,
      startDate,
      // Same convention as order creation: the one date the admin gives here is
      // the plan (baselineEta), not a revision — eta stays unset.
      eta: null, baselineEta: eta,
      stageDate: null, note: '',
      description: (description || '').trim(), responsibleId: resolvedResponsibleId,
      kind: resolvedKind, status: resolvedStatus, blocked: false, blockedReason: '', isDelivery: false,
      updates: [], materials: [], items: [], actualEnd: resolvedActualEnd,
    }

    // Atomic: push the one new stage at its position instead of rewriting the whole array from
    // the read above, so a manufacturer's concurrent progress update or note on another stage
    // is not overwritten. The $size guard makes it fail cleanly if another insert or delete
    // changed the plan in between (the position was computed from the old one).
    const inserted = await Order.updateOne(
      { _id: orderId, assignments: { $elemMatch: { mfrId: mfrObjectId, stages: { $size: stages.length } } } },
      { $push: { 'assignments.$[asgn].stages': { $each: [newStage], $position: index } }, $set: { 'assignments.$[asgn].updatedAt': new Date() } },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }] }
    )
    if (inserted.modifiedCount === 0) return res.status(409).json(STAGES_CHANGED)

    // Documents linked to a stage at/after the insertion point shift up to match.
    await repointStageDocs('document shift after stage insert', orderId, mfrObjectId, { $gte: index }, i => i + 1)

    const order = await Order.findById(orderId)
      .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS)
      .populate('assignments.stages.responsibleId', 'name company code role')
      .populate('assignments.stages.updates.byUser', 'name role').lean()

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Inserted',
      detail: `${orderId}: added stage "${newStage.name}" at position ${index + 1} by ${req.user.name}`,
    })

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// PATCH /api/orders/:orderId/assignments/:mfrId/stages/:stageIndex — update one stage
router.post('/:orderId/assignments/:mfrId/stages/:stageIndex', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const stageIndex = parseInt(req.params.stageIndex, 10)
    const { unitsDone, note, eta, startDate, stageDate, status, blocked, blockedReason, override, actualEnd } = req.body
    // Only Tradio marks a step blocked or clears it (the reason is what everyone else reads on the plan).
    if ((blocked !== undefined || blockedReason !== undefined) && req.user.role !== 'admin')
      return res.status(403).json({ error: 'Only Tradio can mark a step blocked or unblock it' })
    const has = k => Object.prototype.hasOwnProperty.call(req.body, k)
    const hasEta = has('eta')
    const hasStartDate = has('startDate')
    const hasActualEnd = has('actualEnd')
    const isMasterOverride = override === true

    if (req.user.role === 'manufacturer' && String(req.user.id) !== String(mfrId))
      return res.status(403).json({ error: 'Forbidden' })
    if (req.user.role === 'manufacturer' && (hasEta || hasStartDate))
      return res.status(403).json({ error: 'Only an admin can change planned dates' })
    if (isMasterOverride && !(req.user.role === 'admin' && req.user.adminType === 'master'))
      return res.status(403).json({ error: 'Only master admin can override a stage' })
    if (note !== undefined && note !== null && typeof note === 'string' && note.length > 1000)
      return res.status(400).json({ error: 'Note too long (max 1000 characters)' })
    // Backdating a completion date — "mark it done, it actually finished on
    // the 3rd." Only meaningful alongside a done-transition; if the stage
    // isn't ending up 'done' in this request, resolvedActualEnd below is null
    // regardless, same as if this were never sent.
    if (hasActualEnd) {
      if (typeof actualEnd !== 'string' || isNaN(new Date(actualEnd).getTime()))
        return res.status(400).json({ error: 'Invalid actual completion date' })
      if (dayNumber(actualEnd) > dayNumber(getToday()))
        return res.status(400).json({ error: 'Actual completion date cannot be in the future' })
    }

    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!existingAsgn) return res.status(404).json({ error: 'Assignment not found' })

    const stageCount = existingAsgn.stages?.length || 0
    if (isNaN(stageIndex) || stageIndex < 0 || stageIndex >= stageCount)
      return res.status(400).json({ error: `Invalid stage index (0–${stageCount - 1})` })

    const stage = existingAsgn.stages[stageIndex]
    const kind = stageKindOf(stage)
    const totalUnits = stage.totalUnits ?? 0
    const currentUnits = stage.unitsDone || 0

    // BRD §3 carve-out: buyers own the approval steps in a real TNA, so a buyer
    // who is this stage's responsibleId may set its status and blocked flag —
    // and nothing else. Every other buyer write stays forbidden.
    if (req.user.role === 'buyer') {
      if (!buyerMayWriteStage(req.user, stage))
        return res.status(403).json({ error: 'Buyers cannot update production stages' })
      // Closing or reopening Delivery is what marks the split Delivered, which is a status the buyer
      // may not set. Delivery is confirmed by Tradio or the manufacturer, never from the buyer side.
      if (stage.isDelivery)
        return res.status(403).json({ error: 'Only Tradio or the manufacturer can confirm delivery' })
      const BUYER_WRITABLE = new Set(['status'])
      const attempted = Object.keys(req.body).filter(k => !BUYER_WRITABLE.has(k))
      if (attempted.length)
        return res.status(403).json({ error: `Buyers may only set status on a stage they own (not: ${attempted.join(', ')})` })
      // The BRD §3 carve-out exists for approval-type milestone stages a
      // buyer owns, not for closing a quantity-tracked production stage —
      // status was previously ignored for quantity kind, so this was a
      // non-issue until status:'done' started doing something there below.
      if (kind === 'quantity' && status === 'done')
        return res.status(403).json({ error: 'Buyers cannot update production stages' })
    }

    if (has('status') && !STAGE_STATUS_VALUES.includes(status))
      return res.status(400).json({ error: `Invalid status - must be one of: ${STAGE_STATUS_VALUES.join(', ')}` })
    if (blockedReason !== undefined && blockedReason !== null && String(blockedReason).length > 300)
      return res.status(400).json({ error: 'Blocked reason too long (max 300 characters)' })

    // Resolve status and unitsDone together, so they can never disagree.
    //   quantity  → units are authoritative, status is derived from them
    //   otherwise → status is authoritative, units mirror it
    // The mirror is what lets the five frontend "first incomplete stage"
    // derivations (`unitsDone < totalUnits`) keep working unchanged.
    let nextStatus
    let nextUnits
    if (kind === 'quantity') {
      // Explicit close — "mark stage done" without going through the units
      // math at all. Ignores any unitsDone also present in the body.
      if (has('status') && status === 'done') {
        nextUnits = totalUnits
        nextStatus = 'done'
      // A write that doesn't mention units (flagging blocked, adding a note)
      // holds the current progress rather than being rejected for omitting it.
      } else if (!has('unitsDone')) {
        nextUnits = currentUnits
        nextStatus = deriveStageStatus({ unitsDone: currentUnits, totalUnits })
      } else {
        const parsedUnits = parseInt(unitsDone, 10)
        if (isNaN(parsedUnits) || parsedUnits < 0)
          return res.status(400).json({ error: 'unitsDone must be a non-negative number' })
        if (parsedUnits > totalUnits)
          return res.status(400).json({ error: `unitsDone (${parsedUnits}) cannot exceed totalUnits (${totalUnits})` })
        nextUnits = parsedUnits
        nextStatus = deriveStageStatus({ unitsDone: parsedUnits, totalUnits })
      }
    } else {
      if (has('unitsDone') && !has('status')) {
        // A quantity-shaped write against a milestone — accept it by translating.
        const parsedUnits = parseInt(unitsDone, 10)
        if (isNaN(parsedUnits) || parsedUnits < 0)
          return res.status(400).json({ error: 'unitsDone must be a non-negative number' })
        if (parsedUnits > totalUnits)
          return res.status(400).json({ error: `unitsDone (${parsedUnits}) cannot exceed totalUnits (${totalUnits})` })
        nextStatus = deriveStageStatus({ unitsDone: parsedUnits, totalUnits })
      } else {
        nextStatus = has('status') ? status : deriveStageStatus(stage)
      }
      nextUnits = mirroredUnits(nextStatus, totalUnits)
    }

    // Checklist full-close gate: a checklist stage's own status can't say 'done'
    // while its own items say otherwise. No override (unlike the materials gate
    // below) — this is the stage agreeing with itself, not an external PO.
    if (kind === 'checklist' && nextStatus === 'done') {
      const items = stage.items || []
      const pendingItems = items.filter(it => it.status !== 'done')
      if (pendingItems.length > 0)
        return res.status(400).json({ error: `Cannot mark done - ${pendingItems.length} of ${items.length} checklist item(s) still pending` })
    }

    // Materials gate: a stage with 1+ material lines cannot advance past its current
    // unitsDone while any line isn't cleared — applies uniformly to manufacturer
    // updates and admin Stage Override alike (both share this route). The "Trims
    // Order" stage itself is about placing the order, not having it in hand, so
    // 'ordered' already satisfies it there; every other stage still requires the
    // material to actually be 'received'. Milestones reach this via the mirror:
    // flipping one to `done` raises unitsDone, so it trips the same check.
    const gateStageName = (stage.name || '').trim().toLowerCase()
    const isTrimsOrderStage = gateStageName === 'trims order'
    const stageMaterials = stage.materials || []
    const pendingMaterials = stageMaterials.filter(m => isTrimsOrderStage ? m.status === 'pending' : m.status !== 'received')
    if (!isMasterOverride && pendingMaterials.length > 0 && nextUnits > currentUnits)
      return res.status(400).json({ error: `Cannot advance this stage - ${pendingMaterials.length} material(s) still pending${isTrimsOrderStage ? '' : '/ordered'}` })

    // Closing the Delivery step marks this split delivered; reopening it puts it back to Processing.
    const nextAsgnStatus = stage.isDelivery ? statusAfterDeliveryStep(existingAsgn.status, nextStatus) : null

    // Only fields actually present in the request are written. eta/startDate were
    // already conditional; note/stageDate now are too, because a status-only
    // update (the daily-update grid) must not silently blank a note someone typed.
    const setFields = {
      [`assignments.$[asgn].stages.${stageIndex}.unitsDone`]: nextUnits,
      [`assignments.$[asgn].stages.${stageIndex}.status`]:    nextStatus,
      [`assignments.$[asgn].stages.${stageIndex}.actualEnd`]: deriveActualEnd(nextStatus, stage.actualEnd, hasActualEnd ? actualEnd : undefined),
      'assignments.$[asgn].updatedAt': new Date(),
    }
    if (has('note'))      setFields[`assignments.$[asgn].stages.${stageIndex}.note`] = note ?? ''
    if (has('stageDate')) setFields[`assignments.$[asgn].stages.${stageIndex}.stageDate`] = stageDate ?? null
    if (has('blocked'))   setFields[`assignments.$[asgn].stages.${stageIndex}.blocked`] = !!blocked
    if (nextAsgnStatus) setFields['assignments.$[asgn].status'] = nextAsgnStatus
    if (has('blockedReason')) setFields[`assignments.$[asgn].stages.${stageIndex}.blockedReason`] = String(blockedReason ?? '').trim()
    if (hasEta) setFields[`assignments.$[asgn].stages.${stageIndex}.eta`] = eta
    if (hasStartDate) setFields[`assignments.$[asgn].stages.${stageIndex}.startDate`] = startDate

    // NO sequential reset. Stages are tracked independently: real TNA plans run
    // steps in parallel (FPT/PP/GPT samples overlap; approvals start before the
    // prior approval closes), and the old rule zeroed unitsDone AND note on every
    // later stage on every write — including note-only saves — destroying work to
    // maintain a property nothing read. Out-of-order progress is now reported as a
    // warning below instead of silently erased.

    // NOTE: arrayFilters do NOT auto-cast strings → ObjectId, so we must pass the ObjectId
    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': mfrObjectId },
      { $set: setFields },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }], new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    const updatedAsgn = (order.assignments || []).find(a => {
      const id = a.mfrId?._id?.toString() ?? a.mfrId?.toString()
      return id === mfrId
    })
    const stageName = updatedAsgn?.stages?.[stageIndex]?.name || `Stage ${stageIndex + 1}`

    await AuditLog.create({
      byUser: req.user.id,
      action: isMasterOverride ? 'Stage Override' : 'Stage Updated',
      detail: `${orderId}: ${stageName} - ${nextStatus}${kind === 'quantity' ? ` (${nextUnits}/${totalUnits} units)` : ''} by ${req.user.name}${isMasterOverride ? ' [MASTER OVERRIDE]' : ''}`,
    })
    if (nextAsgnStatus) await AuditLog.create({
      byUser: req.user.id,
      action: nextAsgnStatus === 'Delivered' ? 'Order Delivered' : 'Delivery Reopened',
      detail: `${orderId}: split is now ${nextAsgnStatus} (Delivery step ${nextStatus}) by ${req.user.name}`,
    })
    if (req.user.role === 'buyer') await notifyApproval(mfrId, req.user, orderId, nextStatus === 'done' ? [stageName] : [])
    else await notifyOrderChange(order, req.user, { msg: `Production update on ${orderId}: ${stageName} progress updated`, orderId })

    // Real TNA plans aren't strictly sequential — FPT/PP/GPT approvals
    // legitimately overlap, and only some stages are actual hard gates
    // (e.g. production can't start before PP/GPT/FPT approval). That real
    // dependency graph isn't modeled yet, so there's no reliable way to
    // tell a genuine out-of-order close from a normal parallel one — an
    // "earlier stage still open" warning here was just noise/false
    // positives until that graph exists. `warnings` stays in the response
    // shape (frontend callers already check it) for whenever it's worth
    // populating again.
    res.json({ ...enrichFor(order, req), warnings: [] })
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// PATCH /api/orders/:orderId/assignments/:mfrId/stages/:stageIndex/eta — adjust a stage's
// planned start date and/or end date after creation (admin only). Accepts either or both
// of `eta`/`startDate` in the body — only the fields actually present get updated, so a
// partial update never silently nulls out the other date (both are required, never blank,
// once an order is created).
// A factory may move only the revised end date of a step on its own split (Ankit, 11 Dec 2026); everything else here is
// Tradio's. Tradio's admins are told when it does.
const etaRouteAccess = (req, res, next) => {
  if (req.user.role === 'admin') return next()
  if (req.user.role !== 'manufacturer') return res.status(403).json({ error: 'Admin only' })
  if (String(req.user.id) !== String(req.params.mfrId)) return res.status(403).json({ error: 'Forbidden' })
  const keys = Object.keys(req.body || {})
  if (keys.length !== 1 || keys[0] !== 'eta') return res.status(403).json({ error: 'A factory can change only the end date of a step' })
  if (typeof req.body.eta !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(req.body.eta)) return res.status(400).json({ error: 'Give the end date as a date' })
  next()
}

router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/eta', requireAuth, etaRouteAccess, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const stageIndex = parseInt(req.params.stageIndex, 10)
    const hasEta = Object.prototype.hasOwnProperty.call(req.body, 'eta')
    const hasStartDate = Object.prototype.hasOwnProperty.call(req.body, 'startDate')
    const hasResponsibleId = Object.prototype.hasOwnProperty.call(req.body, 'responsibleId')
    const hasTotalUnits = Object.prototype.hasOwnProperty.call(req.body, 'totalUnits')
    const hasDescription = Object.prototype.hasOwnProperty.call(req.body, 'description')
    const hasKind = Object.prototype.hasOwnProperty.call(req.body, 'kind')
    // Direct override of the normally system-managed baseline/actual dates —
    // master admin only (see the gate below). A short-term data-entry escape
    // hatch for getting real historical dates into the system; everywhere
    // else, baselineEta is captured automatically on first eta revision and
    // actualEnd is auto-stamped/cleared alongside status.
    const hasBaselineEta = Object.prototype.hasOwnProperty.call(req.body, 'baselineEta')
    const hasActualEnd = Object.prototype.hasOwnProperty.call(req.body, 'actualEnd')
    const hasName = Object.prototype.hasOwnProperty.call(req.body, 'name')
    const { eta, startDate, responsibleId, totalUnits, description, kind, baselineEta, actualEnd, name } = req.body

    if (!hasEta && !hasStartDate && !hasResponsibleId && !hasTotalUnits && !hasDescription && !hasKind && !hasBaselineEta && !hasActualEnd && !hasName)
      return res.status(400).json({ error: 'Provide eta, startDate, responsibleId, totalUnits, description, kind, name, baselineEta, and/or actualEnd to update' })

    let trimmedName
    if (hasName) {
      if (typeof name !== 'string' || !name.trim())
        return res.status(400).json({ error: 'Stage name cannot be blank' })
      trimmedName = name.trim()
      if (trimmedName.length > 200)
        return res.status(400).json({ error: 'Stage name too long (max 200 characters)' })
    }

    // The actual date is the master admin's to correct. The planned date any admin may correct until the step has
    // started (an import typo should not stand as slippage for good); after that only the master admin, since a
    // change to the plan is what the revised date is for. The started check needs the stage, below.
    const isMasterAdmin = req.user.role === 'admin' && req.user.adminType === 'master'
    if (hasActualEnd && !isMasterAdmin)
      return res.status(403).json({ error: 'Only the master admin can set the actual date directly' })

    if (hasKind && !STAGE_KINDS.includes(kind))
      return res.status(400).json({ error: `Invalid kind - must be one of: ${STAGE_KINDS.join(', ')}` })

    let assigneeRole = null
    let updateOwner = null
    if (hasResponsibleId && responsibleId) {
      if (!mongoose.Types.ObjectId.isValid(responsibleId))
        return res.status(400).json({ error: 'Invalid responsible person ID' })
      const responsibleUser = await User.findById(responsibleId, 'role isActive').lean()
      if (!responsibleUser || !RESPONSIBLE_ROLES.includes(responsibleUser.role))
        return res.status(400).json({ error: 'Responsible person must be an admin, manufacturer, or buyer' })
      if (!responsibleUser.isActive)
        return res.status(400).json({ error: 'Responsible person is inactive' })
      assigneeRole = responsibleUser.role
      updateOwner = responsibleUser
    }

    // Validate stageIndex against actual stage count
    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!existingAsgn) return res.status(404).json({ error: 'Assignment not found' })
    const updateOwnerProblem = ownerSplitProblem(updateOwner, existingOrder, existingAsgn)
    if (updateOwnerProblem) return res.status(400).json({ error: updateOwnerProblem })
    const stageCount = existingAsgn.stages?.length || 0
    if (isNaN(stageIndex) || stageIndex < 0 || stageIndex >= stageCount)
      return res.status(400).json({ error: `Invalid stage index (0–${stageCount - 1})` })

    const currentStage = existingAsgn.stages[stageIndex]
    if (hasBaselineEta && !isMasterAdmin && (deriveStageStatus(currentStage) !== 'not_started' || (currentStage.unitsDone || 0) > 0))
      return res.status(403).json({ error: 'This step has started, so its planned date stays as it was. Change its revised date instead.' })

    // The Delivery step is a plain milestone with a target of one. Reshaping it
    // would let it stop meaning "delivered".
    if (currentStage.isDelivery) {
      if (assigneeRole === 'buyer')
        return res.status(400).json({ error: 'The customer cannot own the Delivery step; only Tradio or the manufacturer confirms delivery' })
      if (hasKind && kind !== 'milestone')
        return res.status(400).json({ error: 'The Delivery step must stay a milestone' })
      if (hasTotalUnits)
        return res.status(400).json({ error: "The Delivery step's target cannot be changed" })
    }

    // Target quantity for this stage — not every stage tracks progress against the full
    // order qty (e.g. "Lab Dip Approval" might target 3 dips, not 600 pieces).
    let parsedTotalUnits
    if (hasTotalUnits) {
      parsedTotalUnits = parseInt(totalUnits, 10)
      if (isNaN(parsedTotalUnits) || parsedTotalUnits < 1)
        return res.status(400).json({ error: 'Target quantity must be a positive number' })
      if (parsedTotalUnits < (currentStage.unitsDone || 0))
        return res.status(400).json({ error: `Target quantity cannot be less than units already completed (${currentStage.unitsDone})` })
    }

    // Static description of what this stage involves — separate from `note` (the
    // transient last-progress-update note).
    let trimmedDescription
    if (hasDescription) {
      if (description !== null && typeof description !== 'string')
        return res.status(400).json({ error: 'Description must be text' })
      trimmedDescription = (description || '').trim()
      if (trimmedDescription.length > 1000)
        return res.status(400).json({ error: 'Description too long (max 1000 characters)' })
    }

    // A date field must be a real date or literal 'NA' — never blank (matches the
    // required-at-creation rule; a PATCH shouldn't be able to null one out).
    const invalidDateMsg = (label, val) => {
      if (val === null || val === undefined || val === '')
        return `${label} cannot be blank - use "NA" if it doesn't apply`
      if (val !== 'NA' && isNaN(new Date(val).getTime()))
        return `Invalid ${label} - must be a date or "NA"`
      return null
    }
    if (hasEta) {
      const err = invalidDateMsg('end date', eta)
      if (err) return res.status(400).json({ error: err })
    }
    if (hasStartDate) {
      const err = invalidDateMsg('start date', startDate)
      if (err) return res.status(400).json({ error: err })
    }
    if (hasBaselineEta) {
      const err = invalidDateMsg('planned date', baselineEta)
      if (err) return res.status(400).json({ error: err })
    }
    // actualEnd is stricter than the other date fields: a real completion date
    // (or nothing), never 'NA', never in the future.
    if (hasActualEnd) {
      if (typeof actualEnd !== 'string' || isNaN(new Date(actualEnd).getTime()))
        return res.status(400).json({ error: 'Invalid actual completion date' })
      if (dayNumber(actualEnd) > dayNumber(getToday()))
        return res.status(400).json({ error: 'Actual completion date cannot be in the future' })
    }

    // Ordering check against whichever side isn't being changed in this request
    const effectiveStart = hasStartDate ? startDate : currentStage.startDate
    const effectiveEnd = hasEta ? eta : effectiveEta(currentStage)
    if (effectiveStart && effectiveEnd && effectiveStart !== 'NA' && effectiveEnd !== 'NA'
        && new Date(effectiveStart) > new Date(effectiveEnd)) {
      return res.status(400).json({ error: 'Start date must be on or before the end date' })
    }

    const setFields = { 'assignments.$[asgn].updatedAt': new Date() }
    if (hasName) setFields[`assignments.$[asgn].stages.${stageIndex}.name`] = trimmedName
    if (hasEta) setFields[`assignments.$[asgn].stages.${stageIndex}.eta`] = eta
    if (hasStartDate) setFields[`assignments.$[asgn].stages.${stageIndex}.startDate`] = startDate
    if (hasResponsibleId) setFields[`assignments.$[asgn].stages.${stageIndex}.responsibleId`] = responsibleId || null
    if (hasTotalUnits) {
      setFields[`assignments.$[asgn].stages.${stageIndex}.totalUnits`] = parsedTotalUnits
      // A target change alone must keep status and units in step. When actualEnd or
      // kind is also being set, those branches below own the status.
      if (!hasActualEnd && !hasKind) {
        const r = reconcileForTotal(currentStage, parsedTotalUnits)
        setFields[`assignments.$[asgn].stages.${stageIndex}.status`] = r.status
        setFields[`assignments.$[asgn].stages.${stageIndex}.unitsDone`] = r.unitsDone
        setFields[`assignments.$[asgn].stages.${stageIndex}.actualEnd`] = r.actualEnd
      }
    }
    if (hasDescription) setFields[`assignments.$[asgn].stages.${stageIndex}.description`] = trimmedDescription

    // Capture the baseline at the exact moment it would otherwise be lost.
    // A read-time `baselineEta ?? eta` fallback is not enough on its own: once
    // eta is revised the fallback moves with it and variance is pinned at zero
    // forever. Stages predating this field therefore report 0 days of slippage
    // until their first revision, then measure correctly from there — the
    // original baseline is genuinely gone and is not invented here.
    if (hasEta && eta !== currentStage.eta && !currentStage.baselineEta)
      setFields[`assignments.$[asgn].stages.${stageIndex}.baselineEta`] = currentStage.eta ?? eta

    // Master-only direct overrides (gated above). An explicit baselineEta wins
    // over the auto-capture just above, since it's a deliberate correction.
    if (hasBaselineEta) setFields[`assignments.$[asgn].stages.${stageIndex}.baselineEta`] = baselineEta

    // Setting actualEnd directly means "this is done" — mirror status/units the
    // same way every other actualEnd-setting path in this app does, so a stage
    // never ends up with a completion date while still reading not_started.
    // The checklist gate still applies (a stage can't contradict its own
    // items); the materials gate does not — this route is specifically for
    // entering real historical data the master admin already knows is true.
    if (hasActualEnd) {
      const kind = stageKindOf(currentStage)
      if (kind === 'checklist') {
        const items = currentStage.items || []
        const pendingItems = items.filter(it => it.status !== 'done')
        if (pendingItems.length > 0)
          return res.status(400).json({ error: `Cannot mark done - ${pendingItems.length} of ${items.length} checklist item(s) still pending` })
      }
      const effectiveTotal = hasTotalUnits ? parsedTotalUnits : (currentStage.totalUnits ?? 0)
      setFields[`assignments.$[asgn].stages.${stageIndex}.status`] = 'done'
      setFields[`assignments.$[asgn].stages.${stageIndex}.unitsDone`] = mirroredUnits('done', effectiveTotal)
      setFields[`assignments.$[asgn].stages.${stageIndex}.actualEnd`] = actualEnd
    }

    // Changing kind re-derives status and re-mirrors units, or a stage could end
    // up 40% complete and simultaneously 'not_started'.
    if (hasKind) {
      setFields[`assignments.$[asgn].stages.${stageIndex}.kind`] = kind
      const effectiveTotal = hasTotalUnits ? parsedTotalUnits : (currentStage.totalUnits ?? 0)
      const nextStatus = deriveStageStatus(currentStage)
      if (kind === 'checklist' && nextStatus === 'done') {
        const items = currentStage.items || []
        const pendingItems = items.filter(it => it.status !== 'done')
        if (pendingItems.length > 0)
          return res.status(400).json({ error: `Cannot mark done - ${pendingItems.length} of ${items.length} checklist item(s) still pending` })
      }
      setFields[`assignments.$[asgn].stages.${stageIndex}.status`] = nextStatus
      if (kind !== 'quantity')
        setFields[`assignments.$[asgn].stages.${stageIndex}.unitsDone`] = mirroredUnits(nextStatus, effectiveTotal)
      setFields[`assignments.$[asgn].stages.${stageIndex}.actualEnd`] = deriveActualEnd(nextStatus, currentStage.actualEnd)
    }

    // Backdating the Delivery step closes it, which marks the split Delivered.
    const etaAsgnStatus = currentStage.isDelivery && hasActualEnd
      ? statusAfterDeliveryStep(existingAsgn.status, 'done') : null
    if (etaAsgnStatus) setFields['assignments.$[asgn].status'] = etaAsgnStatus

    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': mfrObjectId },
      { $set: setFields },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }], new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    if (etaAsgnStatus) await AuditLog.create({
      byUser: req.user.id,
      action: 'Order Delivered',
      detail: `${orderId}: split is now ${etaAsgnStatus} (Delivery step done, actual end set) by ${req.user.name}`,
    })

    const stageName = currentStage.name || `Stage ${stageIndex + 1}`
    const changes = []
    if (hasName) changes.push(`name → "${trimmedName}"`)
    if (hasEta) changes.push(`end date → ${eta}`)
    if (hasStartDate) changes.push(`start date → ${startDate}`)
    if (hasResponsibleId) changes.push(`responsible → ${responsibleId || 'unassigned'}`)
    if (hasTotalUnits) changes.push(`target qty → ${parsedTotalUnits}`)
    if (hasDescription) changes.push('description updated')
    if (hasKind) changes.push(`kind → ${kind}`)
    if (hasBaselineEta) changes.push(`planned date → ${baselineEta} [MASTER OVERRIDE]`)
    if (hasActualEnd) changes.push(`actual end → ${actualEnd} [MASTER OVERRIDE]`)
    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Dates Adjusted',
      detail: `${orderId}: Stage ${stageIndex + 1} (${stageName}) ${changes.join(', ')}`,
    })
    if (hasResponsibleId && responsibleId && String(responsibleId) !== String(currentStage.responsibleId || ''))
      await notifyNewOwners(orderId, req.user, [{ userId: responsibleId, stageName }])
    if (req.user.role === 'manufacturer' && hasEta && eta !== currentStage.eta) {
      const factory = (await User.findById(req.user.id, 'company').lean())?.company || req.user.name
      await notify(await adminIds(), { type: 'status', msg: `${factory} moved the end date of ${stageName} on ${orderId} to ${eta}`, orderId }, { exceptUserId: req.user.id })
    }

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/stages/:stageIndex/move — move one step up or down the plan
// (admin only). Body { direction: 'up' | 'down' }. The Delivery step always stays last, so it never moves and
// nothing moves below it. Documents filed on the two steps swap with them, so evidence stays with its step.
router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/move', requireAuth, requireAdmin, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId)) return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const from = parseInt(req.params.stageIndex, 10)
    const dir = req.body?.direction
    if (dir !== 'up' && dir !== 'down') return res.status(400).json({ error: "direction must be 'up' or 'down'" })
    const to = dir === 'up' ? from - 1 : from + 1

    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const asgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!asgn) return res.status(404).json({ error: 'Assignment not found' })
    const stages = asgn.stages || []
    const n = stages.length
    if (isNaN(from) || from < 0 || from >= n || to < 0 || to >= n) return res.status(400).json({ error: 'That step cannot move further' })
    if (stages[from].isDelivery || stages[to].isDelivery) return res.status(400).json({ error: 'The Delivery step stays last' })

    // Atomic swap, guarded on the plan's size and on both steps still being where they were read.
    const lo = Math.min(from, to), hi = Math.max(from, to)
    const swapped = await Order.updateOne(
      { _id: orderId, assignments: { $elemMatch: { mfrId: mfrObjectId, stages: { $size: n }, [`stages.${lo}.name`]: stages[lo].name, [`stages.${hi}.name`]: stages[hi].name } } },
      [{ $set: { assignments: { $map: { input: '$assignments', as: 'a', in: { $cond: [
        { $eq: ['$$a.mfrId', mfrObjectId] },
        { $mergeObjects: ['$$a', {
          stages: { $concatArrays: [
            { $slice: ['$$a.stages', lo] },
            [{ $arrayElemAt: ['$$a.stages', hi] }, { $arrayElemAt: ['$$a.stages', lo] }],
            { $slice: ['$$a.stages', hi + 1, n] },
          ] },
          updatedAt: '$$NOW',
        }] },
        '$$a',
      ] } } } } }]
    )
    if (swapped.modifiedCount === 0) return res.status(409).json(STAGES_CHANGED)

    // The two steps' documents swap with them.
    await repointStageDocs('document swap after stage move', orderId, mfrObjectId, { $in: [lo, hi] }, i => (i === lo ? hi : lo))

    const order = await Order.findById(orderId)
      .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS)
      .populate('assignments.stages.responsibleId', 'name company code role')
      .populate('assignments.stages.updates.byUser', 'name role').lean()
    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Moved',
      detail: `${orderId}: moved "${stages[from].name}" ${dir} (step ${from + 1} to ${to + 1}) by ${req.user.name}`,
    })
    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/stages/:stageIndex/delete — remove one
// stage from an assignment's stage list (admin only). Shifts subsequent stage indices
// down by one, and re-points any evidence/PO documents that referenced a later stage.
// Refuses if the target stage itself has linked documents, to avoid silently orphaning
// evidence — remove those first.
router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/delete', requireAuth, requireAdmin, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const stageIndex = parseInt(req.params.stageIndex, 10)

    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!existingAsgn) return res.status(404).json({ error: 'Assignment not found' })
    const stageCount = existingAsgn.stages?.length || 0
    if (isNaN(stageIndex) || stageIndex < 0 || stageIndex >= stageCount)
      return res.status(400).json({ error: `Invalid stage index (0–${stageCount - 1})` })
    if (stageCount <= 1)
      return res.status(400).json({ error: 'Cannot delete the only remaining stage' })

    const removedStage = existingAsgn.stages[stageIndex]
    if (removedStage.isDelivery)
      return res.status(400).json({ error: 'The Delivery step is mandatory and cannot be removed' })

    const linkedDocs = await Document.countDocuments({ orderId, mfrId: mfrObjectId, stageIndex, isActive: true })
    if (linkedDocs > 0)
      return res.status(400).json({ error: `Cannot delete - ${linkedDocs} document(s) are linked to this stage. Remove those first.` })

    // Atomic removal by index with an update pipeline, guarded on the stage count and on the
    // stage still sitting at that index. Nothing else in the array is rewritten, so there is no
    // lost update and no legacy-default stamping of untouched stages (the old whole-array $set
    // from a .lean() read needed explicit normalisation to avoid that).
    const removed = await Order.updateOne(
      { _id: orderId, assignments: { $elemMatch: { mfrId: mfrObjectId, stages: { $size: stageCount }, [`stages.${stageIndex}.name`]: removedStage.name } } },
      [{ $set: { assignments: { $map: { input: '$assignments', as: 'a', in: { $cond: [
        { $eq: ['$$a.mfrId', mfrObjectId] },
        { $mergeObjects: ['$$a', {
          stages: { $concatArrays: [{ $slice: ['$$a.stages', stageIndex] }, { $slice: ['$$a.stages', stageIndex + 1, stageCount] }] },
          updatedAt: '$$NOW',
        }] },
        '$$a',
      ] } } } } }]
    )
    if (removed.modifiedCount === 0) return res.status(409).json(STAGES_CHANGED)

    // Documents linked to a later stage need their stageIndex shifted down to match.
    await withRetry('document shift after stage delete', () => Document.updateMany(
      { orderId, mfrId: mfrObjectId, isActive: true, stageIndex: { $gt: stageIndex } },
      { $inc: { stageIndex: -1 } }
    ))

    const order = await Order.findById(orderId)
      .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS)
      .populate('assignments.stages.responsibleId', 'name company code role')
      .populate('assignments.stages.updates.byUser', 'name role').lean()

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Deleted',
      detail: `${orderId}: removed stage "${removedStage.name}" (was stage ${stageIndex + 1})`,
    })

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/stages/:stageIndex/updates — post a
// ticket-style progress note on a stage. Same permission boundary as the general
// stage-update route: admin always, or the manufacturer of this exact assignment.
router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/updates', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const stageIndex = parseInt(req.params.stageIndex, 10)
    const { text } = req.body

    if (req.user.role === 'manufacturer' && String(req.user.id) !== String(mfrId))
      return res.status(403).json({ error: 'Forbidden' })
    if (!text?.trim()) return res.status(400).json({ error: 'Update text is required' })
    if (text.trim().length > 1000) return res.status(400).json({ error: 'Update too long (max 1000 characters)' })

    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!existingAsgn) return res.status(404).json({ error: 'Assignment not found' })
    const stageCount = existingAsgn.stages?.length || 0
    if (isNaN(stageIndex) || stageIndex < 0 || stageIndex >= stageCount)
      return res.status(400).json({ error: `Invalid stage index (0–${stageCount - 1})` })

    // Part of the buyer carve-out: a buyer who owns this stage may comment on it,
    // since they own the approval steps and their reply IS the update. They still
    // cannot write any other stage field. Checked after the stage is loaded,
    // because ownership is per-stage.
    if (req.user.role === 'buyer' && !buyerMayWriteStage(req.user, existingAsgn.stages[stageIndex]))
      return res.status(403).json({ error: 'Buyers cannot update production stages' })

    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': mfrObjectId },
      { $push: { [`assignments.$[asgn].stages.${stageIndex}.updates`]: { text: text.trim(), byUser: req.user.id, at: new Date() } } },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }], new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    const stageName = existingAsgn.stages[stageIndex]?.name || `Stage ${stageIndex + 1}`
    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Update Added',
      detail: `${orderId}: ${stageName} - ${text.trim().slice(0, 100)}`,
    })

        // A note reaches the split's factory and Tradio. A customer's "Rejected: ..." is how she sends a step back.
    const noteText = text.trim()
    const sentBack = req.user.role === 'buyer' && /^rejected:/i.test(noteText)
    await notifySplit(mfrId, req.user, {
      msg: sentBack
        ? `${whoLabel(req.user)} sent back ${stageName} on ${orderId}: ${noteText.replace(/^rejected:\s*/i, '').slice(0, 120)}`
        : `New note on ${stageName}, ${orderId}: ${noteText.slice(0, 80)}`,
      orderId,
    })

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// ── Stage checklist items ───────────────────────────────────────────────────
// A `checklist` stage holds the actual deliverables it produces — "Lab Dip —
// Red", "— Peacot", "— Olivine" — because a real step is often several things
// finishing on different days ("we had to submit 3 and it was not together").
// Distinct from materials, which are procurement and gate production; these are
// the step's own output. Same permission shape as materials: any admin, or the
// stage's responsible person. Buyers are denied — their carve-out is stage
// status only.
async function loadStageForItems(req, res) {
  const { orderId, mfrId } = req.params
  if (!mongoose.Types.ObjectId.isValid(mfrId)) {
    res.status(400).json({ error: 'Invalid manufacturer ID' })
    return null
  }
  const stageIndex = parseInt(req.params.stageIndex, 10)
  const existingOrder = await Order.findById(orderId).lean()
  if (!existingOrder) { res.status(404).json({ error: 'Order not found' }); return null }
  const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
  if (!existingAsgn) { res.status(404).json({ error: 'Assignment not found' }); return null }
  const stageCount = existingAsgn.stages?.length || 0
  if (isNaN(stageIndex) || stageIndex < 0 || stageIndex >= stageCount) {
    res.status(400).json({ error: `Invalid stage index (0–${stageCount - 1})` })
    return null
  }
  const stage = existingAsgn.stages[stageIndex]
  if (req.user.role === 'buyer') {
    res.status(403).json({ error: 'Buyers cannot manage checklist items' })
    return null
  }
  const isResponsible = stage.responsibleId && String(stage.responsibleId) === String(req.user.id)
  if (req.user.role !== 'admin' && !isResponsible) {
    res.status(403).json({ error: "Only an admin or this stage's responsible person can manage checklist items" })
    return null
  }
  return { orderId, mfrObjectId: new mongoose.Types.ObjectId(mfrId), stageIndex, stage, order: existingOrder }
}

const ITEMS_POPULATE = q => q
  .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS)
  .populate('assignments.stages.responsibleId', 'name company code role')
  .populate('assignments.stages.updates.byUser', 'name role')

// Add one item, or — with fromColourways — one per colourway on the order, so
// the same three colour names aren't retyped on every per-colour step.
router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/items', requireAuth, updateLimiter, async (req, res) => {
  try {
    const ctx = await loadStageForItems(req, res)
    if (!ctx) return
    const { name, colourway, dueDate, note, fromColourways } = req.body

    let lines = []
    if (fromColourways) {
      const colours = ctx.order.colourways || []
      if (colours.length === 0)
        return res.status(400).json({ error: 'This order has no colourways yet - add them to the order first' })
      const prefix = (name || ctx.stage.name || 'Item').trim().slice(0, 150)
      lines = colours.map(c => ({
        name: `${prefix} - ${c.name}`, colourway: c.name,
        status: 'pending', dueDate: dueDate || null, doneDate: null, note: '',
      }))
    } else {
      if (!name?.trim()) return res.status(400).json({ error: 'Item name is required' })
      lines = [{
        name: name.trim().slice(0, 200), colourway: (colourway || '').trim(),
        status: 'pending', dueDate: dueDate || null, doneDate: null, note: (note || '').trim(),
      }]
    }

    const existingCount = (ctx.stage.items || []).length
    if (existingCount + lines.length > 60)
      return res.status(400).json({ error: 'Too many checklist items on this stage (max 60)' })

    const order = await ITEMS_POPULATE(Order.findOneAndUpdate(
      { _id: ctx.orderId, 'assignments.mfrId': ctx.mfrObjectId },
      { $push: { [`assignments.$[asgn].stages.${ctx.stageIndex}.items`]: { $each: lines } } },
      { arrayFilters: [{ 'asgn.mfrId': ctx.mfrObjectId }], new: true }
    )).lean()
    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Item Added',
      detail: `${ctx.orderId}: ${ctx.stage.name || `Stage ${ctx.stageIndex + 1}`} - added ${lines.length} item(s)`,
    })
    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/items/:lineIndex', requireAuth, updateLimiter, async (req, res) => {
  try {
    const ctx = await loadStageForItems(req, res)
    if (!ctx) return
    const lineIndex = parseInt(req.params.lineIndex, 10)
    const items = ctx.stage.items || []
    if (isNaN(lineIndex) || lineIndex < 0 || lineIndex >= items.length)
      return res.status(400).json({ error: `Invalid item index (0–${items.length - 1})` })

    const has = k => Object.prototype.hasOwnProperty.call(req.body, k)
    const { status, name, colourway, dueDate, doneDate, note } = req.body
    const base = `assignments.$[asgn].stages.${ctx.stageIndex}.items.${lineIndex}`
    const setFields = {}

    if (has('status')) {
      if (!['pending', 'done'].includes(status))
        return res.status(400).json({ error: 'Item status must be pending or done' })
      setFields[`${base}.status`] = status
      // Stamp the completion date automatically unless one was given.
      if (status === 'done' && !has('doneDate'))
        setFields[`${base}.doneDate`] = new Date().toISOString().slice(0, 10)
      if (status === 'pending') setFields[`${base}.doneDate`] = null
    }
    if (has('name')) {
      if (!name?.trim()) return res.status(400).json({ error: 'Item name cannot be blank' })
      setFields[`${base}.name`] = name.trim().slice(0, 200)
    }
    if (has('colourway')) setFields[`${base}.colourway`] = String(colourway || '').trim()
    if (has('dueDate')) {
      setFields[`${base}.dueDate`] = dueDate || null
      // Capture the planned date at the exact moment it would otherwise be lost —
      // same pattern as stage.baselineEta vs stage.eta on the /eta route.
      const item = items[lineIndex]
      if (dueDate !== item.dueDate && !item.plannedDate)
        setFields[`${base}.plannedDate`] = item.dueDate ?? dueDate
    }
    if (has('doneDate')) setFields[`${base}.doneDate`] = doneDate || null
    if (has('note')) setFields[`${base}.note`] = String(note || '').trim().slice(0, 500)

    if (Object.keys(setFields).length === 0)
      return res.status(400).json({ error: 'Nothing to update' })
    setFields['assignments.$[asgn].updatedAt'] = new Date()

    const order = await ITEMS_POPULATE(Order.findOneAndUpdate(
      { _id: ctx.orderId, 'assignments.mfrId': ctx.mfrObjectId },
      { $set: setFields },
      { arrayFilters: [{ 'asgn.mfrId': ctx.mfrObjectId }], new: true }
    )).lean()
    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Item Updated',
      detail: `${ctx.orderId}: ${ctx.stage.name || `Stage ${ctx.stageIndex + 1}`} - "${items[lineIndex].name}"${has('status') ? ` → ${status}` : ''}`,
    })
    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/items/:lineIndex/delete', requireAuth, updateLimiter, async (req, res) => {
  try {
    const ctx = await loadStageForItems(req, res)
    if (!ctx) return
    const lineIndex = parseInt(req.params.lineIndex, 10)
    const items = ctx.stage.items || []
    if (isNaN(lineIndex) || lineIndex < 0 || lineIndex >= items.length)
      return res.status(400).json({ error: `Invalid item index (0–${items.length - 1})` })

    // Items carry no external references (unlike materials, which Document rows
    // point at by index), so a straightforward rewrite is safe here.
    const next = items.filter((_, i) => i !== lineIndex)
    const order = await ITEMS_POPULATE(Order.findOneAndUpdate(
      { _id: ctx.orderId, 'assignments.mfrId': ctx.mfrObjectId },
      { $set: {
        [`assignments.$[asgn].stages.${ctx.stageIndex}.items`]: next,
        'assignments.$[asgn].updatedAt': new Date(),
      } },
      { arrayFilters: [{ 'asgn.mfrId': ctx.mfrObjectId }], new: true }
    )).lean()
    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Item Removed',
      detail: `${ctx.orderId}: ${ctx.stage.name || `Stage ${ctx.stageIndex + 1}`} - removed "${items[lineIndex].name}"`,
    })
    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/stages/:stageIndex/materials — add a
// materials/PO checklist line. Managed by any admin, or the stage's own responsible person.
router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/materials', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const stageIndex = parseInt(req.params.stageIndex, 10)
    const { name, requiredQty, unit, supplier, poNumber, expectedDate } = req.body

    if (!name?.trim()) return res.status(400).json({ error: 'Material name is required' })
    const reqQty = parseFloat(requiredQty)
    if (isNaN(reqQty) || reqQty < 0) return res.status(400).json({ error: 'Required quantity must be a non-negative number' })
    const details = materialDetails({ unit, supplier, poNumber, expectedDate })
    if (details.error) return res.status(400).json({ error: details.error })

    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!existingAsgn) return res.status(404).json({ error: 'Assignment not found' })
    const stageCount = existingAsgn.stages?.length || 0
    if (isNaN(stageIndex) || stageIndex < 0 || stageIndex >= stageCount)
      return res.status(400).json({ error: `Invalid stage index (0–${stageCount - 1})` })

    const stage = existingAsgn.stages[stageIndex]
    // Explicit deny, load-bearing: the isResponsible check below used to exclude
    // buyers only as a side effect of their never being assignable as a stage
    // owner. They now are, so procurement needs its own guard (BRD §3).
    if (req.user.role === 'buyer')
      return res.status(403).json({ error: 'Buyers cannot manage materials' })
    const isResponsible = stage.responsibleId && String(stage.responsibleId) === String(req.user.id)
    if (req.user.role !== 'admin' && !isResponsible)
      return res.status(403).json({ error: "Only an admin or this stage's responsible person can manage materials" })

    const line = {
      name: name.trim().slice(0, 200), requiredQty: reqQty, ...newMaterialDetails(details.set),
      status: 'pending', orderedQty: 0, receivedQty: 0, note: '',
    }

    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': mfrObjectId },
      { $push: { [`assignments.$[asgn].stages.${stageIndex}.materials`]: line } },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }], new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Material Added',
      detail: `${orderId}: ${stage.name || `Stage ${stageIndex + 1}`} - added "${line.name}" (${line.requiredQty} ${line.unit})`,
    })

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/stages/:stageIndex/materials/:lineIndex —
// update one materials line (status transitions, ordered/received qty, corrections).
router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/materials/:lineIndex', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const stageIndex = parseInt(req.params.stageIndex, 10)
    const lineIndex = parseInt(req.params.lineIndex, 10)
    const { name, requiredQty, unit, supplier, poNumber, expectedDate, status, orderedQty, receivedQty, note } = req.body

    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!existingAsgn) return res.status(404).json({ error: 'Assignment not found' })
    const stageCount = existingAsgn.stages?.length || 0
    if (isNaN(stageIndex) || stageIndex < 0 || stageIndex >= stageCount)
      return res.status(400).json({ error: `Invalid stage index (0–${stageCount - 1})` })

    const stage = existingAsgn.stages[stageIndex]
    // Explicit deny, load-bearing: the isResponsible check below used to exclude
    // buyers only as a side effect of their never being assignable as a stage
    // owner. They now are, so procurement needs its own guard (BRD §3).
    if (req.user.role === 'buyer')
      return res.status(403).json({ error: 'Buyers cannot manage materials' })
    const isResponsible = stage.responsibleId && String(stage.responsibleId) === String(req.user.id)
    if (req.user.role !== 'admin' && !isResponsible)
      return res.status(403).json({ error: "Only an admin or this stage's responsible person can manage materials" })

    const lineCount = stage.materials?.length || 0
    if (isNaN(lineIndex) || lineIndex < 0 || lineIndex >= lineCount)
      return res.status(400).json({ error: `Invalid material line index (0–${lineCount - 1})` })

    if (status !== undefined && !['pending', 'ordered', 'received'].includes(status))
      return res.status(400).json({ error: 'Invalid status' })

    const prefix = `assignments.$[asgn].stages.${stageIndex}.materials.${lineIndex}`
    const setFields = {}
    if (name !== undefined) {
      if (!name.trim()) return res.status(400).json({ error: 'Material name is required' })
      setFields[`${prefix}.name`] = name.trim().slice(0, 200)
    }
    if (requiredQty !== undefined) {
      const q = parseFloat(requiredQty)
      if (isNaN(q) || q < 0) return res.status(400).json({ error: 'Required quantity must be a non-negative number' })
      setFields[`${prefix}.requiredQty`] = q
    }
    const details = materialDetails({ unit, supplier, poNumber, expectedDate })
    if (details.error) return res.status(400).json({ error: details.error })
    for (const [k, v] of Object.entries(details.set)) setFields[`${prefix}.${k}`] = v
    if (status !== undefined) setFields[`${prefix}.status`] = status
    if (orderedQty !== undefined) {
      const q = parseFloat(orderedQty)
      if (isNaN(q) || q < 0) return res.status(400).json({ error: 'Ordered quantity must be a non-negative number' })
      setFields[`${prefix}.orderedQty`] = q
    }
    if (receivedQty !== undefined) {
      const q = parseFloat(receivedQty)
      if (isNaN(q) || q < 0) return res.status(400).json({ error: 'Received quantity must be a non-negative number' })
      setFields[`${prefix}.receivedQty`] = q
    }
    if (note !== undefined) setFields[`${prefix}.note`] = note

    if (Object.keys(setFields).length === 0) return res.status(400).json({ error: 'No fields to update' })

    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': mfrObjectId },
      { $set: setFields },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }], new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Material Updated',
      detail: `${orderId}: ${stage.name || `Stage ${stageIndex + 1}`} - "${stage.materials[lineIndex].name}"${status ? ` → ${status}` : ''}`,
    })

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:orderId/assignments/:mfrId/stages/:stageIndex/materials/:lineIndex/delete
router.post('/:orderId/assignments/:mfrId/stages/:stageIndex/materials/:lineIndex/delete', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { orderId, mfrId } = req.params
    if (!mongoose.Types.ObjectId.isValid(mfrId))
      return res.status(400).json({ error: 'Invalid manufacturer ID' })
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const stageIndex = parseInt(req.params.stageIndex, 10)
    const lineIndex = parseInt(req.params.lineIndex, 10)

    const existingOrder = await Order.findById(orderId).lean()
    if (!existingOrder) return res.status(404).json({ error: 'Order not found' })
    const existingAsgn = (existingOrder.assignments || []).find(a => a.mfrId?.toString() === mfrId)
    if (!existingAsgn) return res.status(404).json({ error: 'Assignment not found' })
    const stageCount = existingAsgn.stages?.length || 0
    if (isNaN(stageIndex) || stageIndex < 0 || stageIndex >= stageCount)
      return res.status(400).json({ error: `Invalid stage index (0–${stageCount - 1})` })

    const stage = existingAsgn.stages[stageIndex]
    // Explicit deny, load-bearing: the isResponsible check below used to exclude
    // buyers only as a side effect of their never being assignable as a stage
    // owner. They now are, so procurement needs its own guard (BRD §3).
    if (req.user.role === 'buyer')
      return res.status(403).json({ error: 'Buyers cannot manage materials' })
    const isResponsible = stage.responsibleId && String(stage.responsibleId) === String(req.user.id)
    if (req.user.role !== 'admin' && !isResponsible)
      return res.status(403).json({ error: "Only an admin or this stage's responsible person can manage materials" })

    const lineCount = stage.materials?.length || 0
    if (isNaN(lineIndex) || lineIndex < 0 || lineIndex >= lineCount)
      return res.status(400).json({ error: `Invalid material line index (0–${lineCount - 1})` })

    const removedName = stage.materials[lineIndex].name

    // Remove-by-index: $unset leaves a null hole in the array, then $pull removes it —
    // the standard two-step Mongo pattern for deleting a specific array element by index.
    const unsetField = `assignments.$[asgn].stages.${stageIndex}.materials.${lineIndex}`
    // Guarded on the line still being the one the caller saw: if another edit shifted the list
    // in between, refuse instead of removing a different material.
    const unset = await Order.updateOne(
      { _id: orderId, assignments: { $elemMatch: { mfrId: mfrObjectId, [`stages.${stageIndex}.materials.${lineIndex}.name`]: removedName } } },
      { $unset: { [unsetField]: 1 } },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }] }
    )
    if (unset.modifiedCount === 0) return res.status(409).json({ error: 'The material list changed while you were editing. Reload and try again.' })
    const pullField = `assignments.$[asgn].stages.${stageIndex}.materials`
    const order = await Order.findOneAndUpdate(
      { _id: orderId, 'assignments.mfrId': mfrObjectId },
      { $pull: { [pullField]: null } },
      { arrayFilters: [{ 'asgn.mfrId': mfrObjectId }], new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    if (!order) return res.status(404).json({ error: 'Order or assignment not found' })

    // PO attachments point at a material line by index. Documents on the removed line stay as
    // plain stage evidence (nothing is deleted); those on later lines move down with the list.
    const docScope = { orderId, mfrId: mfrObjectId, stageIndex, isActive: true }
    await withRetry('document detach after material delete', () => Document.updateMany(
      { ...docScope, materialLineIndex: lineIndex }, { $set: { materialLineIndex: null } }))
    await withRetry('document shift after material delete', () => Document.updateMany(
      { ...docScope, materialLineIndex: { $gt: lineIndex } }, { $inc: { materialLineIndex: -1 } }))

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Stage Material Deleted',
      detail: `${orderId}: ${stage.name || `Stage ${stageIndex + 1}`} - removed "${removedName}"`,
    })

    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/materials/bulk — CSV-driven bulk import of materials/PO lines onto
// existing orders' stages, keyed by orderId + manufacturer code + stage name. Decoupled
// from order creation — usable against any existing order at any time.
router.post('/materials/bulk', requireAuth, requireAdmin, materialsBulkLimiter, async (req, res) => {
  try {
    const { rows } = req.body
    if (!Array.isArray(rows) || rows.length === 0) return res.status(400).json({ error: 'At least one row is required' })
    if (rows.length > 200) return res.status(400).json({ error: 'Too many rows (max 200 per bulk upload)' })

    const results = []
    let created = 0, failed = 0

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      try {
        const { orderId, mfrCode, stageName, name, requiredQty, unit, supplier, poNumber, expectedDate } = row
        if (!orderId || !mfrCode || !stageName || !name) {
          failed++; results.push({ row: i, success: false, error: 'orderId, mfrCode, stageName, and name are required' }); continue
        }
        const reqQty = parseFloat(requiredQty)
        if (isNaN(reqQty) || reqQty < 0) {
          failed++; results.push({ row: i, success: false, error: 'Required quantity must be a non-negative number' }); continue
        }

        const order = await Order.findById(orderId).lean()
        if (!order) { failed++; results.push({ row: i, success: false, error: `Order "${orderId}" not found` }); continue }

        const mfrUser = await User.findOne({ code: mfrCode, role: 'manufacturer' }, '_id').lean()
        if (!mfrUser) { failed++; results.push({ row: i, success: false, error: `Unknown manufacturer code "${mfrCode}"` }); continue }

        const asgn = (order.assignments || []).find(a => a.mfrId?.toString() === mfrUser._id.toString())
        if (!asgn) { failed++; results.push({ row: i, success: false, error: `Manufacturer "${mfrCode}" is not assigned to order "${orderId}"` }); continue }

        const stageIndex = (asgn.stages || []).findIndex(s => s.name?.toLowerCase() === String(stageName).toLowerCase())
        if (stageIndex === -1) { failed++; results.push({ row: i, success: false, error: `Stage "${stageName}" not found on this order/manufacturer` }); continue }

        const details = materialDetails({ unit, supplier, poNumber, expectedDate })
        if (details.error) { failed++; results.push({ row: i, success: false, error: details.error }); continue }
        const line = {
          name: String(name).trim().slice(0, 200), requiredQty: reqQty, ...newMaterialDetails(details.set),
          status: 'pending', orderedQty: 0, receivedQty: 0, note: '',
        }
        await Order.updateOne(
          { _id: orderId, 'assignments.mfrId': mfrUser._id },
          { $push: { [`assignments.$[asgn].stages.${stageIndex}.materials`]: line } },
          { arrayFilters: [{ 'asgn.mfrId': mfrUser._id }] }
        )
        created++
        results.push({ row: i, success: true })
      } catch (err) {
        failed++
        results.push({ row: i, success: false, error: 'Server error creating this row' })
      }
    }

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Bulk Materials Upload',
      detail: `Bulk materials upload: ${created} created, ${failed} failed`,
    })

    res.status(200).json({ total: rows.length, created, failed, results })
  } catch (err) {
    console.error('[orders materials bulk]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:id/photos - the customer's own style: set its product photos (the whole list, main photo first, each
// tied to a colourway or none). Tradio edits photos with the rest of the style through POST /:id.
router.post('/:id/photos', requireAuth, updateLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'buyer') return res.status(403).json({ error: 'Tradio edits photos from Edit Style' })
    const existing = await Order.findById(req.params.id, 'buyerId colourways').lean()
    if (!existing || String(existing.buyerId) !== String(req.user.id)) return res.status(404).json({ error: 'Order not found' })
    const r = stylePhotos(req.body?.photos, existing.colourways || [])
    if (r.error) return res.status(400).json({ error: r.error })
    const order = await Order.findByIdAndUpdate(existing._id, { $set: { photos: r.photos, ...mainPhotoFields(r.photos) } }, { new: true })
      .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()
    await AuditLog.create({ byUser: req.user.id, action: 'Style Photos Updated', detail: `${existing._id}: ${r.photos.length} photo${r.photos.length === 1 ? '' : 's'}, by the customer` })
    await notify(await adminIds(), { type: 'order', msg: `${req.user.company || 'The customer'} updated the photos of ${existing._id}`, orderId: existing._id }, { exceptUserId: req.user.id })
    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:id/product-link  { ecommerceLink }  - the customer gives (or changes, or clears) its own style's product
// page, e.g. its Amazon listing, straight from the style page. Shortened and checked like every other link.
router.post('/:id/product-link', requireAuth, updateLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'buyer') return res.status(403).json({ error: 'Tradio edits the product link from Edit Style' })
    const existing = await Order.findById(req.params.id, 'buyerId product ecommerceLink').lean()
    if (!existing || String(existing.buyerId) !== String(req.user.id)) return res.status(404).json({ error: 'Order not found' })
    const r = cleanLink(req.body?.ecommerceLink, 'Product link')
    if (r.error) return res.status(400).json({ error: r.error })
    const link = r.link || ''
    const order = await Order.findByIdAndUpdate(existing._id, { $set: { ecommerceLink: link } }, { new: true })
      .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()
    if (link !== (existing.ecommerceLink || '')) {
      await AuditLog.create({ byUser: req.user.id, action: 'Product Link Updated', detail: `${existing._id}: ${link || 'cleared'}, by the customer` })
      await notify(await adminIds(), { type: 'order', msg: `${req.user.company || 'The customer'} ${link ? 'added the product link of' : 'removed the product link of'} ${existing.product}`, orderId: existing._id }, { exceptUserId: req.user.id })
    }
    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

/** The quantity and note of a replen request, checked: { quantity, note } or { error }. */
export function replenInput(body) {
  const quantity = Number(body?.quantity)
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10_000_000) return { error: 'Enter how many pieces to reorder (a whole number).' }
  const note = typeof body?.note === 'string' ? body.note.trim() : ''
  if (note.length > 500) return { error: 'The note is too long (500 characters at most).' }
  return { quantity, note }
}

/**
 * Make the Replen style that reorders `src` (a lean order in production): a copy of the product (name, style ID, brand,
 * photos, fabric, colourways, links) in the Replen stage with the quantity asked, in the same master order, with no
 * factory. Returns { ok: true, order } or { ok: false, error }. Writes no audit entry and sends no notification: the
 * caller does, because who is told depends on who asked and who approved.
 */
/** A style that can be reordered: in production and delivered by every factory on it (frontend `replenEligible` mirrors this). */
export function replenEligible(o) {
  const splits = o?.assignments || []
  if ((o?.phase || 'production') !== 'production' || !splits.length) return false
  return splits.every(a => {
    if (a.status === 'Delivered') return true
    const stages = a.stages || []
    const step = stages.find(s => s.isDelivery)
    return step ? deriveStageStatus(step) === 'done' : stages.length > 0 && stages.every(s => deriveStageStatus(s) === 'done')
  })
}
export const REPLEN_NOT_ELIGIBLE = 'Only a delivered style can be reordered.'

export async function createReplenFrom(src, { quantity, note = '', colourways, ecommerceLink, techPackLink, delivery, masterOrderId } = {}) {
  if (!replenEligible(src)) return { ok: false, error: REPLEN_NOT_ELIGIBLE }
  const buyer = await User.findById(src.buyerId, 'code company').lean()
  if (!buyer) return { ok: false, error: 'Customer not found' }
  // A replen put under another master order takes that master order's season (and its style ID says so).
  const mo = masterOrderId && masterOrderId !== src.masterOrderId ? await MasterOrder.findById(masterOrderId, 'season').lean() : null
  const season = mo?.season || src.season
  const photos = (src.photos || []).map(p => ({ image: p.image, colourway: p.colourway || '' }))
  let result
  for (let attempt = 0; attempt < 4; attempt++) {
    const id = await nextStyleId(buyer.code, src.category, season)
    result = await validateAndCreateOrder({
      id, buyerId: String(src.buyerId), product: src.product, styleNumber: src.styleNumber, category: src.category, season,
      phase: 'replen', totalQty: quantity || undefined, masterOrderId: masterOrderId || src.masterOrderId || undefined, replenOf: src._id,
      brand: src.brand, callout: note, delivery: delivery || undefined,
      // What the customer asked for this time wins; anything left blank comes from the style being reordered.
      techPackLink: techPackLink || src.techPackLink, ecommerceLink: ecommerceLink || src.ecommerceLink,
      colourways: (colourways?.length ? colourways.map(name => ({ name })) : (src.colourways || []).map(c => ({ name: c.name, code: c.code || '', hex: c.hex || '' }))),
      fabricDetails: (src.fabricDetails || []).map(f => ({ name: f.name, composition: f.composition || '', gsm: f.gsm || '', supplier: f.supplier || '' })),
      ...(photos.length ? { photos } : src.imageDataUrl ? { imageDataUrl: src.imageDataUrl } : src.imageUrl ? { imageUrl: src.imageUrl } : {}),
    })
    if (result.ok || result.error !== 'Order ID already exists') break
  }
  return result.ok ? { ok: true, order: result.order, buyer } : { ok: false, error: result.error }
}

// POST /api/orders/:id/replen  { quantity, note? } - order a replen (a reorder) of a style that is in production.
// Tradio creates it at once. A customer's request goes to the review queue (POST /api/style-requests/... decides it): the
// master admin approves it, and only then does the Replen style exist.
router.post('/:id/replen', requireAuth, createOrderLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'buyer' && req.user.role !== 'admin') return res.status(403).json({ error: 'Only the customer or Tradio can order a replen' })
    const src = await Order.findById(req.params.id).lean()
    if (!src || (req.user.role === 'buyer' && String(src.buyerId) !== String(req.user.id))) return res.status(404).json({ error: 'Order not found' })
    if (!replenEligible(src)) return res.status(400).json({ error: REPLEN_NOT_ELIGIBLE })
    const input = replenInput(req.body)
    if (input.error) return res.status(400).json({ error: input.error })
    const { quantity, note } = input
    const what = `${src.product}${src.styleNumber ? ` (${src.styleNumber})` : ''}, ${quantity.toLocaleString('en-IN')} pcs`

    if (req.user.role === 'buyer') {
      // A double click must not send it twice.
      if (await StyleRequest.exists({ kind: 'replen', sourceOrderId: src._id, requestedBy: req.user.id, status: 'pending', quantity, createdAt: { $gt: new Date(Date.now() - 30_000) } }))
        return res.status(409).json({ error: 'This replen request was just sent.' })
      const request = await StyleRequest.create({ kind: 'replen', buyerId: src.buyerId, requestedBy: req.user.id, sourceOrderId: src._id, product: src.product, styleNumber: src.styleNumber || '', quantity, note,
        items: [{ sourceOrderId: src._id, product: src.product, styleNumber: src.styleNumber || '', quantity, note, colours: [], docIds: [] }] })
      await AuditLog.create({ byUser: req.user.id, action: 'Style Request Sent', detail: `Replen of ${src._id}, ${quantity.toLocaleString('en-IN')} pcs, by the customer, waiting for review` })
      await notify(await masterAdminIds(), { type: 'order', msg: `${req.user.company || 'A customer'} asked for a replen of ${what}. It is waiting for your review.`, orderId: src._id })
      return res.status(202).json({ pending: true, requestId: request._id, product: src.product, quantity })
    }

    // A double click must not order it twice.
    if (await Order.exists({ replenOf: src._id, createdAt: { $gt: new Date(Date.now() - 30_000) } })) return res.status(409).json({ error: 'A replen of this style was just ordered.' })
    const made = await createReplenFrom(src, { quantity, note })
    if (!made.ok) return res.status(400).json({ error: made.error })
    const order = await Order.findById(made.order._id).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()
    await AuditLog.create({ byUser: req.user.id, action: 'Replen Ordered', detail: `${order._id} - replen of ${src._id}, ${quantity.toLocaleString('en-IN')} pcs` })
    await notify([src.buyerId], { type: 'order', msg: `A replen of ${what} was ordered for you: ${order._id}`, orderId: order._id }, { exceptUserId: req.user.id })
    res.status(201).json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders replen]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// PATCH /api/orders/:id — edit order top-level fields (admin only)
router.post('/:id', requireAuth, requireAdmin, updateLimiter, async (req, res) => {
  try {
    const { product, styleNumber, category, season, phase, totalQty, delivery, imageDataUrl, imageUrl, colourways, photos, fabricDetails, callout, ecommerceLink, techPackLink, brand, masterOrderId } = req.body
    const orderId = req.params.id

    const existing = await Order.findById(orderId).lean()
    if (!existing) return res.status(404).json({ error: 'Order not found' })

    const updates = {}

    if (product !== undefined) {
      if (typeof product !== 'string' || !product.trim()) return res.status(400).json({ error: 'Product name is required' })
      if (product.length > 300) return res.status(400).json({ error: 'Product name too long' })
      updates.product = product.trim()
    }

    if (styleNumber !== undefined) {
      if (typeof styleNumber === 'string' && styleNumber.length > 60) return res.status(400).json({ error: 'Style number too long' })
      updates.styleNumber = (styleNumber || '').trim()
    }

    if (ecommerceLink !== undefined) {
      if (ecommerceLink !== null && typeof ecommerceLink !== 'string') return res.status(400).json({ error: 'E-commerce link must be text' })
      const link = normalizeLink(ecommerceLink)
      if (link.length > 2000) return res.status(400).json({ error: 'E-commerce link too long' })
      if (link && !isHttpUrl(link)) return res.status(400).json({ error: LINK_SCHEME_ERROR })
      updates.ecommerceLink = link
    }

    if (techPackLink !== undefined) {
      const r = cleanLink(techPackLink, 'Tech pack link')
      if (r.error) return res.status(400).json({ error: r.error })
      updates.techPackLink = r.link
    }

    if (brand !== undefined) {
      const r = cleanBrand(brand)
      if (r.error) return res.status(400).json({ error: r.error })
      updates.brand = r.brand
    }

    if (category !== undefined) {
      if (typeof category === 'string' && category.length > 50) return res.status(400).json({ error: 'Category too long' })
      updates.category = category
    }

    // Moving a style to another master order: only one of the same customer's.
    if (masterOrderId !== undefined) {
      if (typeof masterOrderId !== 'string' || !masterOrderId.trim()) return res.status(400).json({ error: 'Pick the master order to move the style to' })
      const target = await MasterOrder.findById(masterOrderId.trim(), 'buyerId').lean()
      if (!target) return res.status(404).json({ error: 'Master order not found' })
      if (String(target.buyerId) !== String(existing.buyerId)) return res.status(400).json({ error: "A style can only move to another of the same customer's master orders" })
      if (String(target._id) !== String(existing.masterOrderId || '')) updates.masterOrderId = target._id
    }

    if (phase !== undefined) {
      if (req.user.role === 'manufacturer') return res.status(403).json({ error: 'Only the customer or Tradio can move a style between sampling and production' })
      if (!ORDER_PHASES.includes(phase)) return res.status(400).json({ error: `Invalid phase. Must be one of: ${ORDER_PHASES.join(', ')}` })
      updates.phase = phase
    }

    if (season !== undefined) {
      const badSeason = typeof season !== 'string' ? 'Invalid season' : await seasonError(existing.buyerId, season, existing.season)
      if (badSeason) return res.status(400).json({ error: badSeason })
      updates.season = season
    }

    // A style in New Product Development may have its quantity cleared (not known yet); one in production may not.
    if ((totalQty === null || totalQty === '') && isPreProduction(updates.phase || existing.phase) && !(existing.assignments || []).length) {
      updates.totalQty = null
    } else if (totalQty !== undefined) {
      const qty = parseInt(totalQty, 10)
      if (isNaN(qty) || qty < 1) return res.status(400).json({ error: 'Total quantity must be a positive number' })
      updates.totalQty = qty

      // Creation enforces `Σ assignment.qty === totalQty`, but editing used to
      // change only the order total — leaving the splits stale. Since every
      // screen shows the assignment qty, the edit looked like it hadn't saved at
      // all, and the order silently violated its own invariant.
      const asgns = existing.assignments || []
      const currentSum = asgns.reduce((n, a) => n + (a.qty || 0), 0)
      // Only a real change of the style quantity touches the splits: saving Edit Style with the quantity as it was must
      // not overwrite a split that was deliberately set to a different quantity.
      if (qty !== existing.totalQty && qty !== currentSum && asgns.length > 0) {
        if (asgns.length === 1) {
          updates['assignments.0.qty'] = qty
          // Stage targets that were defaulted to the assignment qty follow it, so the
          // new quantity shows everywhere. Only quantity-kind stages, never a
          // milestone/checklist target.
          //  - A stage that was already DONE stays done, at the new quantity (units
          //    and target both move, the completion date is kept): correcting the
          //    order quantity must not reopen steps that really finished.
          //  - A stage still in progress keeps the units done so far, and never has
          //    a target below them.
          ;(asgns[0].stages || []).forEach((s, i) => {
            if (stageKindOf(s) !== 'quantity') return
            if ((s.totalUnits ?? 0) !== currentSum) return  // deliberately overridden - leave it
            if (deriveStageStatus(s) === 'done') {
              updates[`assignments.0.stages.${i}.totalUnits`] = qty
              updates[`assignments.0.stages.${i}.unitsDone`] = qty
              updates[`assignments.0.stages.${i}.status`] = 'done'
              return
            }
            const nextTotal = Math.max(qty, s.unitsDone || 0)
            updates[`assignments.0.stages.${i}.totalUnits`] = nextTotal
            const r = reconcileForTotal(s, nextTotal)
            updates[`assignments.0.stages.${i}.status`] = r.status
            updates[`assignments.0.stages.${i}.unitsDone`] = r.unitsDone
            updates[`assignments.0.stages.${i}.actualEnd`] = r.actualEnd
          })
        } else {
          // Reallocating between manufacturers is a commercial decision, not
          // something to infer. Say exactly what the splits are today.
          const detail = asgns.map(a => `${a.sub}: ${a.qty}`).join(', ')
          return res.status(400).json({
            error: `Total quantity must match the manufacturer splits (currently ${detail} = ${currentSum}). Adjust the splits first.`,
          })
        }
      }
    }

    if (delivery === null || delivery === '') {
      // A style with a manufacturer in production needs its date (its Delivery step stands on it); new Date(null) would be 1 Jan 1970.
      if (!isPreProduction(updates.phase || existing.phase) && (existing.assignments || []).length) return res.status(400).json({ error: 'A style with a manufacturer in production needs a delivery date' })
      updates.delivery = null
    } else if (delivery !== undefined) {
      const d = new Date(delivery)
      if (isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid delivery date' })
      // Same baselineEta/eta convention as stages: capture the OLD delivery as
      // the frozen baseline the first time it's ever revised, so a later
      // correction (e.g. realigning it to the TNA plan's last stage) can't
      // erase how far the promise itself has moved from what was first
      // committed. Only fires once — a legacy order with no baseline yet, or
      // a genuinely new one, gets it backfilled here; after that it's frozen.
      if (!existing.baselineDelivery && existing.delivery && d.getTime() !== new Date(existing.delivery).getTime()) {
        updates.baselineDelivery = existing.delivery
      } else if (!existing.baselineDelivery && !existing.delivery) {
        updates.baselineDelivery = d   // the first date a style in New Product Development is given is its original promise
      }
      updates.delivery = d
    }

    // Moving a style out of New Product Development needs a delivery date, and its plans then end in the mandatory
    // Delivery step they did not have while it was being developed.
    let promoteDeliveryISO = null
    const promoting = isPreProduction(existing.phase) && updates.phase === 'production'
    if (promoting && !(updates.totalQty ?? existing.totalQty))
      return res.status(400).json({ error: 'Give the style its quantity before moving it to production' })
    // Moving to production also swaps each split's plan for the customer's standard plan, when the customer has one
    // saved: the steps it had are kept as they stood (priorStages) and the standard steps are dated from the
    // production start day given with the move. A customer with no standard plan moves on the steps it has.
    let standardSteps = null
    let productionStartISO = null
    if (promoting) {
      const when = updates.delivery || existing.delivery
      // Its manufacturers' plans gain a Delivery step on that date, or an undated one when there is no date yet.
      promoteDeliveryISO = when ? new Date(when).toISOString().slice(0, 10) : 'NA'
      if ((existing.assignments || []).length) {
        const tpl = await planTemplateFor(existing)
        if (tpl?.steps?.length) {
          const given = req.body.productionStart
          if (given !== undefined && given !== null && given !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(String(given)))
            return res.status(400).json({ error: 'Production start must be a date (YYYY-MM-DD)' })
          productionStartISO = given ? String(given) : new Date().toISOString().slice(0, 10)
          const blocked = await waitingFloorUpdates(orderId)
          if (blocked) return res.status(400).json({ error: blocked })
          standardSteps = tpl.steps
        }
      }
    }
    // Moving a style back to New Product Development: its plans lose the Delivery step and the style its delivery date
    // (unless this same edit sets one), as for any style being developed. A style with a delivered split stays in
    // production, since that delivery really happened.
    let demote = false
    if ((existing.phase || 'production') === 'production' && isPreProduction(updates.phase)) {
      const delivered = (existing.assignments || []).some(a => a.status === 'Delivered'
        || (a.stages || []).some(st => st.isDelivery && deriveStageStatus(st) === 'done'))
      if (delivered) return res.status(400).json({ error: 'A style with a delivered split stays in production' })
      demote = true
      if (delivery === undefined) updates.delivery = null
    }

    if (colourways !== undefined) {
      if (!Array.isArray(colourways)) return res.status(400).json({ error: 'Colourways must be a list' })
      const next = []
      for (const c of colourways) {
        const name = (typeof c === 'string' ? c : c?.name || '').trim()
        if (!name) continue
        if (name.length > 60) return res.status(400).json({ error: `Colourway name too long: "${name.slice(0, 20)}…"` })
        if (next.some(x => x.name.toLowerCase() === name.toLowerCase())) continue
        const hex = (typeof c === 'object' && c?.hex ? String(c.hex).trim() : '')
        if (hex && !/^#[0-9a-fA-F]{6}$/.test(hex)) return res.status(400).json({ error: `Invalid swatch colour for "${name}" - must be a hex colour like #2C3E50` })
        const code = (typeof c === 'object' && c?.code ? String(c.code).trim() : '')
        if (code.length > 40) return res.status(400).json({ error: `Pantone reference too long for "${name}" (max 40 characters)` })
        // What was said about a colour on a replen (renamed, or new) stays with it when the style is edited.
        const before = (existing.colourways || []).find(x => x.name.toLowerCase() === name.toLowerCase())
        next.push({ name, code, hex, origin: before?.origin || '' })
      }
      if (next.length > 40) return res.status(400).json({ error: 'Too many colourways (max 40)' })
      updates.colourways = next
    }

    // Product photos, each tied to a colourway or to none. The first is the main photo, so every list's thumbnail
    // follows it. A colourway that was renamed or removed leaves its photos untied rather than pointing at nothing.
    const colourwaysAfter = updates.colourways || existing.colourways || []
    if (photos !== undefined) {
      const r = stylePhotos(photos, colourwaysAfter)
      if (r.error) return res.status(400).json({ error: r.error })
      updates.photos = r.photos
      if (imageDataUrl === undefined && imageUrl === undefined) Object.assign(updates, mainPhotoFields(r.photos))
    } else if (updates.colourways && (existing.photos || []).some(p => p.colourway)) {
      updates.photos = existing.photos.map(p => ({ image: p.image, colourway: colourwayFor(p.colourway, colourwaysAfter) }))
    }

    if (fabricDetails !== undefined) {
      if (!Array.isArray(fabricDetails)) return res.status(400).json({ error: 'Fabric details must be a list' })
      const next = []
      for (const f of fabricDetails) {
        const name = (typeof f === 'string' ? f : f?.name || '').trim()
        if (!name) continue
        if (name.length > 100) return res.status(400).json({ error: `Fabric name too long: "${name.slice(0, 20)}…"` })
        const composition = (typeof f === 'object' && f?.composition ? String(f.composition).trim() : '')
        const gsm = (typeof f === 'object' && f?.gsm ? String(f.gsm).trim() : '')
        const supplier = (typeof f === 'object' && f?.supplier ? String(f.supplier).trim() : '')
        if (composition.length > 100) return res.status(400).json({ error: `Fabric composition too long for "${name}"` })
        if (gsm.length > 20) return res.status(400).json({ error: `Fabric GSM too long for "${name}"` })
        if (supplier.length > 100) return res.status(400).json({ error: `Fabric supplier too long for "${name}"` })
        next.push({ name, composition, gsm, supplier })
      }
      if (next.length > 20) return res.status(400).json({ error: 'Too many fabrics (max 20)' })
      updates.fabricDetails = next
    }

    if (callout !== undefined) {
      if (callout !== null && typeof callout !== 'string') return res.status(400).json({ error: 'Callout must be text' })
      const c = (callout || '').trim()
      if (c.length > 500) return res.status(400).json({ error: 'Callout too long (max 500 characters)' })
      updates.callout = c
    }

    // Photo: null/'' clears it, a value validates same as at creation. Only one of
    // imageDataUrl/imageUrl at a time.
    if (imageDataUrl !== undefined || imageUrl !== undefined) {
      const nextDataUrl = imageDataUrl !== undefined ? (imageDataUrl || null) : (existing.imageDataUrl || null)
      const nextUrl     = imageUrl !== undefined ? (imageUrl || null) : (existing.imageUrl || null)
      if (nextDataUrl && nextUrl) return res.status(400).json({ error: 'Provide either an uploaded photo or a link, not both' })
      if (nextDataUrl) {
        const m = /^data:(image\/jpeg|image\/jpg|image\/png);base64,(.+)$/.exec(nextDataUrl)
        if (!m) return res.status(400).json({ error: 'Photo must be a JPEG or PNG image' })
        if (m[2].length * 0.75 > MAX_PRODUCT_PHOTO_SIZE) return res.status(400).json({ error: 'Photo too large - keep it under 1MB' })
      }
      if (nextUrl) {
        if (nextUrl.trim().length > 2000) return res.status(400).json({ error: 'Image URL too long' })
        try { const u = new URL(nextUrl.trim()); if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error() }
        catch { return res.status(400).json({ error: 'Invalid image URL - must be a valid http(s) link' } )}
      }
      if (imageDataUrl !== undefined) updates.imageDataUrl = imageDataUrl || null
      if (imageUrl !== undefined) updates.imageUrl = imageUrl ? imageUrl.trim() : null
    }

    if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'No fields to update' })

    const order = await Order.findByIdAndUpdate(
      orderId,
      { $set: updates },
      { new: true }
    ).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()

    if (!order) return res.status(404).json({ error: 'Order not found' })

    let reshaped = false
    // A Delivery step made without a date (none was known yet) takes the style's date once it is given.
    if (updates.delivery && !promoting) {
      const iso = updates.delivery.toISOString().slice(0, 10)
      const set = {}
      ;(order.assignments || []).forEach((a, ai) => (a.stages || []).forEach((st, si) => {
        if (!st.isDelivery || effectiveEta(st) || deriveStageStatus(st) === 'done') return
        set[`assignments.${ai}.stages.${si}.baselineEta`] = iso
        if (st.eta === 'NA') set[`assignments.${ai}.stages.${si}.eta`] = iso
        if (!st.startDate || st.startDate === 'NA') set[`assignments.${ai}.stages.${si}.startDate`] = iso
      }))
      if (Object.keys(set).length) { await Order.updateOne({ _id: orderId }, { $set: set }); reshaped = true }
    }
    let planNote = null
    if (promoting && standardSteps) {
      const swapped = await swapPlansForTemplate(orderId, standardSteps, { startISO: productionStartISO, deliveryISO: promoteDeliveryISO, byName: req.user.name || '' })
      if (swapped) {
        reshaped = true
        planNote = `plan replaced with the customer's standard plan (${standardSteps.length} steps from ${productionStartISO}); the earlier steps are kept as history`
      }
    } else if (promoting) {
      const push = {}
      ;(order.assignments || []).forEach((a, ai) => {
        if (!(a.stages || []).some(st => st.isDelivery)) push[`assignments.${ai}.stages`] = makeDeliveryStage(promoteDeliveryISO)
      })
      if (Object.keys(push).length) { await Order.updateOne({ _id: orderId }, { $push: push }); reshaped = true }
      if ((order.assignments || []).length) planNote = 'the customer has no standard plan saved, so the style keeps the steps it had'
    }
    if (demote && (order.assignments || []).some(a => (a.stages || []).some(st => st.isDelivery))) {
      await Order.updateOne({ _id: orderId }, { $pull: { 'assignments.$[].stages': { isDelivery: true } } })
      reshaped = true
    }
    if (reshaped) {
      const fresh = await Order.findById(orderId).populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()
      if (fresh) Object.assign(order, fresh)
    }

    const changedFields = Object.keys(updates).join(', ')
    await AuditLog.create({
      byUser: req.user.id,
      action: 'Order Edited',
      detail: `${orderId}: updated ${changedFields} by ${req.user.name}${planNote ? `; ${planNote}` : ''}`,
    })

    // `plan` tells the page what the move did to the plan, so it can say so: 'standard' or 'kept' (no standard plan saved).
    res.json(promoting && planNote ? { ...enrichFor(order, req), promotedPlan: standardSteps ? 'standard' : 'kept' } : enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// DELETE /api/orders/:id — delete order (admin only)
router.post('/:id/delete', requireAuth, requireAdmin, async (req, res) => {
  try {
    const orderId = req.params.id
    const { reason, error: reasonErr } = parseDropReason(req.body?.reason)
    if (reasonErr) return res.status(400).json({ error: reasonErr })
    const order = await Order.findById(orderId).lean()
    if (!order) return res.status(404).json({ error: 'Order not found' })

    // Keep a permanent record BEFORE removing anything: the full document as it
    // was, who dropped it, when and why. If this write fails, nothing is deleted.
    // The order's documents stay where they are (still in the Documents tab); the
    // record notes which ones there were.
    const buyer = await User.findById(order.buyerId, 'company').lean()
    const docIds = (await Document.find({ orderId, isActive: true }, '_id').lean()).map(d => d._id)
    const record = await DroppedRecord.create({
      kind: 'style', refId: orderId, label: styleLabel(order),
      masterOrderId: order.masterOrderId || null, buyerId: order.buyerId || null, buyerCompany: buyer?.company || '',
      snapshot: order, documentIds: docIds, reason,
      droppedBy: req.user.id, droppedByName: req.user.name,
    })

    await Order.findByIdAndDelete(orderId)

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Order Deleted',
      detail: `${orderId} (${order.product}) dropped by ${req.user.name}${reason ? ` | ${reason.slice(0, 200)}` : ''} [record ${record._id}]`,
    })

    res.json({ ok: true, recordId: String(record._id) })
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:id/size-breakup { sizes: [..], rows: [{ colour, qty: [..] }] } - the pieces of each colour in each size.
// Tradio sets it on any style; a customer on its own. An empty grid clears it. A factory reads it, never writes it.
router.post('/:id/size-breakup', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { role } = req.user
    if (role !== 'admin' && role !== 'buyer') return res.status(403).json({ error: 'Only Tradio or the customer sets the size breakup' })
    const existing = await Order.findById(req.params.id, 'buyerId product totalQty sizeBreakup assignments.mfrId').lean()
    // A customer is not told whether a style that is not its own exists.
    if (!existing || (role === 'buyer' && String(existing.buyerId) !== String(req.user.id))) return res.status(404).json({ error: 'Order not found' })
    const cleaned = cleanSizeBreakup(req.body)
    if (cleaned.error) return res.status(400).json({ error: cleaned.error })
    const value = cleaned.value ? { ...cleaned.value, updatedBy: req.user.id, updatedAt: new Date() } : null
    const order = await Order.findByIdAndUpdate(existing._id, { $set: { sizeBreakup: value } }, { new: true })
      .populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role').lean()
    const before = sizeBreakupOut(existing.sizeBreakup); const after = sizeBreakupOut(value)
    if (JSON.stringify(before && { sizes: before.sizes, rows: before.rows }) !== JSON.stringify(after && { sizes: after.sizes, rows: after.rows })) {
      const who = role === 'buyer' ? 'the customer' : req.user.name
      const what = after ? `${after.total} pieces in ${after.sizes.length} size${after.sizes.length === 1 ? '' : 's'} and ${after.rows.length} colour${after.rows.length === 1 ? '' : 's'}` : 'cleared'
      await AuditLog.create({ byUser: req.user.id, action: 'Size Breakup Updated', detail: `${existing._id}: ${what}${before ? ` (was ${before.total} pieces)` : ''}, by ${who}` })
      // The other side hears of it, and so does each factory making the style. Never the person who did it.
      const msg = `${role === 'buyer' ? (req.user.company || 'The customer') : 'Tradio'} ${after ? (before ? 'changed' : 'added') : 'removed'} the size breakup of ${existing.product}`
      const factories = (existing.assignments || []).map(a => a.mfrId).filter(Boolean)
      await notify([...(role === 'buyer' ? await adminIds() : [existing.buyerId]), ...factories], { type: 'order', msg, orderId: existing._id }, { exceptUserId: req.user.id })
    }
    res.json(enrichFor(order, req))
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/orders/:id/escalate — buyer escalates an order to master admins
router.post('/:id/escalate', requireAuth, escalationLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'buyer')
      return res.status(403).json({ error: 'Only buyers can escalate orders' })

    const order = await Order.findById(req.params.id).lean()
    if (!order) return res.status(404).json({ error: 'Order not found' })
    if (String(order.buyerId) !== req.user.id)
      return res.status(403).json({ error: 'Forbidden' })

    const { reason } = req.body
    if (!reason?.trim()) return res.status(400).json({ error: 'Escalation reason is required' })
    if (reason.length > 1000) return res.status(400).json({ error: 'Escalation reason too long (max 1000 characters)' })

    const masters = await User.find({ role: 'admin', adminType: 'master', isActive: true }, '_id email name')
    if (masters.length === 0) return res.status(500).json({ error: 'No master admins available' })

    const msg = `Escalation from ${req.user.name} (${req.user.company}): Order ${req.params.id} - ${reason.trim()}`

    await Notification.insertMany(
      masters.map(m => ({ toUser: m._id, type: 'alert', msg, orderId: req.params.id, isRead: false }))
    )

    await AuditLog.create({
      byUser: req.user.id,
      action: 'Order Escalated',
      detail: `${req.user.name} escalated order ${req.params.id}: ${reason.trim()}`,
    })
    // And by email, the one email a customer's action sends (escalations only, to the master admins).
    sendEmail(emailEscalation({ to: masters.map(m => m.email), orderId: req.params.id, product: order.product, reason: reason.trim(), escalatedBy: req.user.name, buyerCompany: req.user.company }))

    res.json({ ok: true, notified: masters.length, emailed: emailConfigured() })
  } catch (err) {
    console.error('[orders]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// ── The bill of materials as a checklist (lib/bom.js) ──
const POPULATED = q => q.populate('buyerId', BUYER_FIELDS).populate('assignments.mfrId', MFR_FIELDS).populate('assignments.stages.responsibleId', 'name company code role').populate('assignments.stages.updates.byUser', 'name role')
const splitIds = o => (o.assignments || []).map(a => String(a.mfrId?._id ?? a.mfrId))
// May this user read this style at all? The same rule as GET /:id.
const maySeeStyle = (user, o) => (user.role === 'admin' ? true
  : user.role === 'buyer' ? String(o.buyerId?._id ?? o.buyerId) === String(user.id)
  : user.role === 'manufacturer' ? splitIds(o).includes(String(user.id))
  : user.role === COORDINATOR_ROLE ? splitIds(o).some(id => user.factoryIds.includes(id)) : false)

// POST /api/orders/:id/bom { items: [{ id?, section, name, description, perPiece, forOrder, image? }] } - Tradio sets the
// list. An item that keeps its id keeps its ticks and its picture; an empty list removes the bill of materials.
router.post('/:id/bom', requireAuth, requireAdmin, updateLimiter, async (req, res) => {
  try {
    const existing = await Order.findById(req.params.id, 'bom product').lean()
    if (!existing) return res.status(404).json({ error: 'Order not found' })
    const cleaned = cleanBom(req.body, existing.bom)
    if (cleaned.error) return res.status(400).json({ error: cleaned.error })
    const value = cleaned.items.length ? { items: cleaned.items, updatedBy: req.user.id, updatedAt: new Date() } : null
    if (cleaned.dropImages.length) await BomImage.deleteMany({ orderId: existing._id, itemId: { $in: cleaned.dropImages } })
    // A picture is kept once and shared (lib/trimPictures.js): the same label on ten styles is one file.
    if (cleaned.setImages.length) {
      const problem = fileStoreProblem()
      if (problem) return res.status(503).json({ error: `Pictures cannot be saved right now: ${problem}` })
      for (const im of cleaned.setImages) {
        const pic = await keepTrimPicture(im.dataUrl, { req })
        cleaned.items.find(i => i.id === im.itemId).pictureId = pic._id
      }
      await BomImage.deleteMany({ orderId: existing._id, itemId: { $in: cleaned.setImages.map(im => im.itemId) } })
    }
    const order = await POPULATED(Order.findByIdAndUpdate(existing._id, { $set: { bom: value } }, { new: true })).lean()
    await AuditLog.create({ byUser: req.user.id, action: 'BOM Updated', detail: `${existing._id}: ${value ? `${value.items.length} item${value.items.length === 1 ? '' : 's'}` : 'removed'}, by ${req.user.name}` })
    res.json(enrichFor(order, req))
  } catch (err) { console.error('[orders]', err); res.status(500).json({ error: 'Server error' }) }
})

// POST /api/orders/:id/colours/resolve { colour, sameAs } | { colour, isNew: true } - a replen came with a colour name the
// style did not have. Tradio says once which it is. The same colour under a new name: the style takes the newest name,
// so `sameAs` is renamed to `colour` on every other run of the style (its colours, size breakup, photos and step items),
// and what was approved for it stays with it. A new colour: the run's plans gain its two lab dip steps at the top.
router.post('/:id/colours/resolve', requireAuth, requireAdmin, updateLimiter, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).lean()
    if (!order) return res.status(404).json({ error: 'Order not found' })
    const { colour, sameAs, isNew } = req.body || {}
    const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase()
    const at = (order.colourways || []).findIndex(c => same(c.name, colour))
    if (typeof colour !== 'string' || at === -1) return res.status(400).json({ error: 'That colour is not on this run' })
    // Only a replen is asked: the first order of a style has no earlier name to compare with.
    if (!order.replenOf) return res.status(400).json({ error: 'This is the first order of the style, so its colours are not in question' })
    const name = order.colourways[at].name
    const others = (await styleRunIds(order)).filter(id => id !== String(order._id))
    if (isNew === true) {
      // The lab dip steps go on a plan, so there must be one: answering before a factory is given would add nothing
      // and still close the question.
      if (!(order.assignments || []).length) return res.status(400).json({ error: 'Give this run its factory and plan first, then say the colour is new: its lab dip steps go on that plan' })
      const blocked = await waitingFloorUpdates(order._id)
      if (blocked) return res.status(400).json({ error: blocked })
      for (const a of order.assignments || []) {
        if ((a.stages || []).some(s => same(s.name, `Lab Dip Approval - ${name}`))) continue
        const today = getToday()
        const step = (label, days, responsibleId) => ({
          name: `${label} - ${name}`, unitsDone: 0, totalUnits: 1, startDate: today, eta: null, baselineEta: addDaysISO(today, days), stageDate: null, note: '',
          description: `${name} is a new colour on this style, so it needs its own lab dip.`, responsibleId, kind: 'milestone', status: 'not_started',
          blocked: false, blockedReason: '', isDelivery: false, updates: [], materials: [], items: [], actualEnd: null,
        })
        const fresh = [step('Lab Dip Shared', 4, a.mfrId), step('Lab Dip Approval', 8, order.buyerId)]
        const done = await Order.updateOne({ _id: order._id, assignments: { $elemMatch: { mfrId: a.mfrId, stages: { $size: (a.stages || []).length } } } },
          { $push: { 'assignments.$[asgn].stages': { $each: fresh, $position: 0 } }, $set: { 'assignments.$[asgn].updatedAt': new Date() } }, { arrayFilters: [{ 'asgn.mfrId': a.mfrId }] })
        if (done.modifiedCount === 0) return res.status(409).json(STAGES_CHANGED)
        await repointStageDocs('document shift after lab dip steps', order._id, a.mfrId, { $gte: 0 }, i => i + 2)
      }
      await Order.updateOne({ _id: order._id }, { $set: { [`colourways.${at}.origin`]: 'new' } })
      await AuditLog.create({ byUser: req.user.id, action: 'Colour Resolved', detail: `${order._id}: ${name} is a new colour on the style; lab dip steps added, by ${req.user.name}` })
    } else {
      if (typeof sameAs !== 'string' || !sameAs.trim() || same(sameAs, name)) return res.status(400).json({ error: 'Choose the colour it was called before' })
      const runs = await Order.find({ _id: { $in: others } }, 'colourways sizeBreakup photos assignments.stages.items').lean()
      if (!runs.some(r => (r.colourways || []).some(c => same(c.name, sameAs)))) return res.status(400).json({ error: `No other run of this style has a colour called ${sameAs}` })
      for (const r of runs) {
        const set = {}
        ;(r.colourways || []).forEach((c, i) => { if (same(c.name, sameAs)) set[`colourways.${i}.name`] = name })
        ;(r.sizeBreakup?.rows || []).forEach((row, i) => { if (same(row.colour, sameAs)) set[`sizeBreakup.rows.${i}.colour`] = name })
        ;(r.photos || []).forEach((ph, i) => { if (same(ph.colourway, sameAs)) set[`photos.${i}.colourway`] = name })
        ;(r.assignments || []).forEach((a, ai) => (a.stages || []).forEach((st, si) => (st.items || []).forEach((it, ii) => { if (same(it.colourway, sameAs)) set[`assignments.${ai}.stages.${si}.items.${ii}.colourway`] = name })))
        if (Object.keys(set).length) await Order.updateOne({ _id: r._id }, { $set: set }, { runValidators: false })
      }
      await Order.updateOne({ _id: order._id }, { $set: { [`colourways.${at}.origin`]: 'carried' } })
      await AuditLog.create({ byUser: req.user.id, action: 'Colour Resolved', detail: `${order._id}: ${sameAs} is now called ${name} on every run of the style (${others.join(', ') || 'no other run'}), by ${req.user.name}` })
    }
    res.json(enrichFor(await POPULATED(Order.findById(order._id)).lean(), req))
  } catch (err) { console.error('[orders]', err); res.status(500).json({ error: 'Server error' }) }
})

// Every run of the style an order belongs to (the first order of it and each replen, at any depth), as ids.
async function styleRunIds(order) {
  let root = order; const seen = new Set()
  // Never outside the customer: a chain that pointed at another customer's order stops there.
  while (root?.replenOf && !seen.has(String(root._id))) { seen.add(String(root._id)); const up = await Order.findOne({ _id: root.replenOf, buyerId: order.buyerId }, 'replenOf buyerId').lean(); if (!up) break; root = up }
  const ids = [String(root._id)]; let frontier = ids
  for (let depth = 0; depth < 30 && frontier.length; depth++) {
    const next = (await Order.find({ replenOf: { $in: frontier }, buyerId: order.buyerId }, '_id').lean()).map(o => String(o._id)).filter(id => !ids.includes(id))
    ids.push(...next); frontier = next
  }
  return ids
}
const addDaysISO = (iso, n) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10)

// GET /api/orders/:id/bom/images - the pictures of the items, by item id. Anyone who may read the style.
router.get('/:id/bom/images', requireAuth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id, 'buyerId assignments.mfrId bom').lean()
    if (!order) return res.status(404).json({ error: 'Order not found' })
    if (!maySeeStyle(req.user, order)) return res.status(403).json({ error: 'Forbidden' })
    res.json(await bomPictures(order, { req }))
  } catch (err) { console.error('[orders]', err); res.status(500).json({ error: 'Server error' }) }
})

// POST /api/orders/:id/bom/:itemId/check { mfrId, checked } - tick an item as seen at a factory, or take the tick back.
// A coordinator at one of his factories, while he is checked in there; Tradio at any factory making the style.
router.post('/:id/bom/:itemId/check', requireAuth, updateLimiter, async (req, res) => {
  try {
    const { role } = req.user
    if (role !== 'admin' && role !== COORDINATOR_ROLE) return res.status(403).json({ error: 'Only Tradio ticks the bill of materials' })
    const { mfrId, checked } = req.body || {}
    if (typeof mfrId !== 'string' || !mongoose.Types.ObjectId.isValid(mfrId) || typeof checked !== 'boolean') return res.status(400).json({ error: 'Send the factory and whether the item is there' })
    const existing = await Order.findById(req.params.id, 'bom assignments.mfrId').lean()
    if (!existing) return res.status(404).json({ error: 'Order not found' })
    if (!splitIds(existing).includes(mfrId) || (role === COORDINATOR_ROLE && !req.user.factoryIds.includes(mfrId))) return res.status(403).json({ error: 'That factory is not yours for this style' })
    if (!(existing.bom?.items || []).some(i => i.id === req.params.itemId)) return res.status(404).json({ error: 'That item is not on the bill of materials' })
    if (role === COORDINATOR_ROLE) {
      const visit = await openVisitOf(req.user.id)
      if (!visit || String(visit.factoryId) !== mfrId) return res.status(409).json({ error: 'Check in at the factory first', code: 'CHECK_IN_FIRST' })
    }
    const mfrObjectId = new mongoose.Types.ObjectId(mfrId)
    const item = { arrayFilters: [{ 'item.id': req.params.itemId }] }
    // The old tick for this factory goes either way; a new one is then written with who and when.
    await Order.updateOne({ _id: existing._id }, { $pull: { 'bom.items.$[item].checks': { mfrId: mfrObjectId } } }, item)
    if (checked) await Order.updateOne({ _id: existing._id }, { $push: { 'bom.items.$[item].checks': { mfrId: mfrObjectId, by: req.user.id, byName: req.user.name, at: new Date() } } }, item)
    res.json(enrichFor(await POPULATED(Order.findById(existing._id)).lean(), req))
  } catch (err) { console.error('[orders]', err); res.status(500).json({ error: 'Server error' }) }
})

// Who may tick or photograph an item at a factory: a coordinator at one of his factories while checked in there, or Tradio.
// Returns the style (bom and splits) or sends the refusal itself and returns null.
async function bomFloorAccess(req, res) {
  const { role } = req.user
  if (role !== 'admin' && role !== COORDINATOR_ROLE) { res.status(403).json({ error: 'Only Tradio ticks the bill of materials' }); return null }
  const mfrId = req.body?.mfrId
  if (typeof mfrId !== 'string' || !mongoose.Types.ObjectId.isValid(mfrId)) { res.status(400).json({ error: 'Send the factory' }); return null }
  const existing = await Order.findById(req.params.id, 'bom assignments.mfrId').lean()
  if (!existing) { res.status(404).json({ error: 'Order not found' }); return null }
  if (!splitIds(existing).includes(mfrId) || (role === COORDINATOR_ROLE && !req.user.factoryIds.includes(mfrId))) { res.status(403).json({ error: 'That factory is not yours for this style' }); return null }
  const item = (existing.bom?.items || []).find(i => i.id === req.params.itemId)
  if (!item) { res.status(404).json({ error: 'That item is not on the bill of materials' }); return null }
  if (role === COORDINATOR_ROLE) {
    const visit = await openVisitOf(req.user.id)
    if (!visit || String(visit.factoryId) !== mfrId) { res.status(409).json({ error: 'Check in at the factory first', code: 'CHECK_IN_FIRST' }); return null }
  }
  return { existing, item, mfrId, mfrObjectId: new mongoose.Types.ObjectId(mfrId) }
}

// POST /api/orders/:id/bom/:itemId/evidence { mfrId, photo } - a photo of the item as seen at the factory (a data URL), or
// photo: null to take it away. Optional: an item whose own picture says enough needs none. One photo per item per
// factory; a new one replaces the old. Adding a photo also ticks the item. Kept like his other floor photos (the file
// store), and not shown to the customer.
router.post('/:id/bom/:itemId/evidence', requireAuth, updateLimiter, async (req, res) => {
  try {
    const ok = await bomFloorAccess(req, res); if (!ok) return
    const { existing, item, mfrId, mfrObjectId } = ok
    const photo = req.body.photo
    let file = null
    if (photo !== null) {
      file = readPhoto(photo); if (file.error) return res.status(400).json({ error: file.error })
      const problem = fileStoreProblem()
      if (problem) { console.error('[orders]', problem); return res.status(503).json({ error: 'Photos cannot be saved right now. Tell Tradio.' }) }
    }
    const sel = { arrayFilters: [{ 'item.id': item.id }] }
    const old = (item.evidence || []).filter(e => String(e.mfrId) === mfrId)
    const now = new Date()
    if (file) {
      const _id = new mongoose.Types.ObjectId()
      const name = `${item.name} - BOM photo`
      const kept = await saveFile(`bom-evidence/${dayIST(now).slice(0, 4)}/${dayIST(now).slice(5, 7)}/${existing._id}/${_id}.${file.ext}`, file.buffer, file.mimeType, { req })
      await Document.create({
        _id, type: 'bom_evidence', name, mfrId, orderId: existing._id, bomItemId: item.id, uploadedBy: req.user.id, issuer: 'Bill of materials check at the factory',
        issueDate: now, internal: true, isActive: true, ...kept, fileName: `${name}.${file.ext}`, fileSize: file.buffer.length, mimeType: file.mimeType,
      })
      await Order.updateOne({ _id: existing._id }, { $pull: { 'bom.items.$[item].evidence': { mfrId: mfrObjectId } } }, sel)
      await Order.updateOne({ _id: existing._id }, { $push: { 'bom.items.$[item].evidence': { mfrId: mfrObjectId, docId: _id, by: req.user.id, byName: req.user.name, at: now } } }, sel)
      // A photo of it is as good as a tick: the item is marked seen if it was not already.
      if (!(item.checks || []).some(c => String(c.mfrId) === mfrId)) {
        await Order.updateOne({ _id: existing._id }, { $push: { 'bom.items.$[item].checks': { mfrId: mfrObjectId, by: req.user.id, byName: req.user.name, at: now } } }, sel)
      }
    } else {
      await Order.updateOne({ _id: existing._id }, { $pull: { 'bom.items.$[item].evidence': { mfrId: mfrObjectId } } }, sel)
    }
    // The photo it replaces (or the one taken away) goes, file and all.
    for (const e of old) {
      const doc = await Document.findById(e.docId)
      if (doc) { await removeFile(doc, { req }); await Document.deleteOne({ _id: doc._id }) }
    }
    res.json(enrichFor(await POPULATED(Order.findById(existing._id)).lean(), req))
  } catch (err) { console.error('[orders]', err); res.status(500).json({ error: 'Server error' }) }
})

export default router

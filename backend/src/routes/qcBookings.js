import { Router } from 'express'
import mongoose from 'mongoose'
import { Order, User, Document, MasterOrder, AuditLog } from '../db/index.js'
import { Manufacturer } from '../models/Manufacturer.js'
import { QcBooking, QcBookingContacts } from '../models/QcBooking.js'
import { requireAuth, requireAdmin } from '../middleware/auth.js'
import {
  approvalFromPlan, bkStatusFromPlan, reportKind, composeDraft, buildForm, buildEml, formFileName,
  cleanEmails, validDate, validTime,
} from '../lib/qcBooking.js'

// QC booking (Ankit, 21 Dec 2026): Tradio's admins book a final inspection with the customer's QA team. Pick styles, see
// what the inspector will ask for (the Locked Measurement, size breakup, Final QC measurements, FPT and GPT reports), choose
// a date and time; submitting saves the booking and gives the customer's Inspection Request form and an .eml draft with
// the form attached. Nothing is emailed from here. Admins only, end to end (a coordinator is refused by requireAuth).
const router = Router()
router.use(requireAuth, requireAdmin)

const MAX_STYLES = 20
const isId = v => typeof v === 'string' && mongoose.Types.ObjectId.isValid(v)
const serverError = (res, err) => { console.error('[qcBookings]', err); res.status(500).json({ error: 'Server error' }) }
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const qty = v => (v === '' || v == null ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : undefined)

// The styles' facts the form needs, one line per factory split, and what the inspector will ask to see.
async function linesFor(orderIds) {
  const orders = await Order.find({ _id: { $in: orderIds } }).lean()
  if (orders.length !== orderIds.length) return { error: 'Style not found', status: 404 }
  const buyers = [...new Set(orders.map(o => String(o.buyerId)))]
  if (buyers.length > 1) return { error: 'One customer per booking: these styles belong to different customers', status: 400 }
  const byId = new Map(orders.map(o => [o._id, o]))
  const ordered = orderIds.map(id => byId.get(id))

  const mfrIds = [...new Set(ordered.flatMap(o => (o.assignments || []).map(a => String(a.mfrId))))]
  const moIds = [...new Set(ordered.map(o => o.masterOrderId).filter(Boolean))]
  // A replen's papers may sit on the style it reorders (the style page shows them as "From the style").
  const docOrderIds = [...new Set(ordered.flatMap(o => [o._id, o.replenOf].filter(Boolean)))]
  const [mfrs, partners, mos, docs, customer] = await Promise.all([
    User.find({ _id: { $in: mfrIds } }, 'company email phone').lean(),
    Manufacturer.find({ linkedUserId: { $in: mfrIds } }, 'linkedUserId name address city contacts').lean(),
    MasterOrder.find({ _id: { $in: moIds } }, 'poNumber orderName').lean(),
    Document.find({ orderId: { $in: docOrderIds }, isActive: true, type: { $in: ['measurements', 'test_report'] } },
      'type name orderId stageIndex mfrId measurementLabel locked createdAt issueDate').lean(),
    User.findById(buyers[0], 'company').lean(),
  ])
  const mfrBy = new Map(mfrs.map(m => [String(m._id), m]))
  const partnerBy = new Map(partners.map(p => [String(p.linkedUserId), p]))
  const moBy = new Map(mos.map(m => [m._id, m]))

  const lines = [], styles = []
  for (const o of ordered) {
    const own = docs.filter(d => d.orderId === o._id || d.orderId === o.replenOf)
    const stageName = d => {
      if (d.stageIndex == null) return ''
      const a = (o.assignments || []).find(x => !d.mfrId || String(x.mfrId) === String(d.mfrId)) || o.assignments?.[0]
      return a?.stages?.[d.stageIndex]?.name || ''
    }
    const reports = own.filter(d => d.type === 'test_report').map(d => ({ id: String(d._id), name: d.name, kind: reportKind(d, stageName(d)) }))
    const sheets = own.filter(d => d.type === 'measurements')
    const locked = sheets.find(d => d.locked)
    const finalQc = sheets.filter(d => d.measurementLabel === 'final_qc')
    styles.push({
      orderId: o._id, product: o.product, styleNumber: o.styleNumber || '', masterOrderId: o.masterOrderId || null,
      ready: {
        lockedMeasurement: locked ? { id: String(locked._id), name: locked.name } : null,
        sizeBreakup: !!(o.sizeBreakup?.rows || []).some(r => (r.qty || []).some(n => n > 0)),
        finalQc: finalQc.length,
        fpt: reports.filter(r => r.kind === 'fpt').length,
        gpt: reports.filter(r => r.kind === 'gpt').length,
        otherReports: reports.filter(r => !r.kind).length,
      },
    })
    const splits = (o.assignments || []).length ? o.assignments : [null]
    for (const a of splits) {
      const mid = a ? String(a.mfrId) : null
      const m = mid ? mfrBy.get(mid) : null
      const p = mid ? partnerBy.get(mid) : null
      const stages = a?.stages || []
      const n = kind => reports.filter(r => r.kind === kind).length
      lines.push({
        orderId: o._id, mfrId: mid,
        factoryName: p?.name || m?.company || '',
        factoryAddress: [p?.address, p?.address && p?.city && !p.address.toLowerCase().includes(p.city.toLowerCase()) ? p.city : ''].filter(Boolean).join(', '),
        factoryPhone: m?.phone || p?.contacts?.find(c => c.phone)?.phone || '',
        factoryEmail: m?.email || '',
        poNumber: moBy.get(o.masterOrderId)?.poNumber || '',
        styleNumber: o.styleNumber || '',
        description: o.product || '',
        orderQty: a?.qty ?? o.totalQty ?? null,
        offeredQty: a?.deliveredQty ?? a?.qty ?? o.totalQty ?? null,
        ppSample: approvalFromPlan(stages, 'ppSample'),
        fpt: approvalFromPlan(stages, 'fpt', n('fpt')),
        gpt: approvalFromPlan(stages, 'gpt', n('gpt')),
        trimCard: approvalFromPlan(stages, 'trimCard'),
        bkStatus: a ? bkStatusFromPlan(stages) : 'No factory yet',
        remarks: '',
      })
    }
  }
  return { buyerId: buyers[0], customer: customer?.company || '', lines, styles }
}

const parseIds = v => [...new Set((Array.isArray(v) ? v : String(v || '').split(',')).map(x => String(x).trim()).filter(Boolean))]

// GET /api/qc-bookings/prefill?orderIds=A,B - the form's lines for these styles, what is on file for each, and the
// customer's saved To and CC. The factories' own addresses come separately, to add to CC.
router.get('/prefill', async (req, res) => {
  try {
    const ids = parseIds(req.query.orderIds)
    if (!ids.length) return res.status(400).json({ error: 'Pick at least one style' })
    if (ids.length > MAX_STYLES) return res.status(400).json({ error: `At most ${MAX_STYLES} styles in one booking` })
    const r = await linesFor(ids)
    if (r.error) return res.status(r.status).json({ error: r.error })
    const contacts = await QcBookingContacts.findOne({ buyerId: r.buyerId }).lean()
    res.json({
      buyerId: r.buyerId, customer: r.customer, styles: r.styles,
      lines: r.lines.map(({ factoryEmail, ...l }) => l),
      to: contacts?.to || [], cc: contacts?.cc || [],
      factoryCc: [...new Set(r.lines.map(l => l.factoryEmail).filter(Boolean))],
    })
  } catch (err) { serverError(res, err) }
})

const out = b => ({
  id: String(b._id), buyerId: String(b.buyerId), customer: b.customer || '', slotDate: b.slotDate, slotTime: b.slotTime,
  lines: b.lines, to: b.to, cc: b.cc, subject: b.subject, body: b.body, status: b.status,
  createdByName: b.createdByName, createdAt: b.createdAt, cancelledAt: b.cancelledAt, cancelledByName: b.cancelledByName || '',
})

// GET /api/qc-bookings - every booking, newest first (the last 200).
router.get('/', async (req, res) => {
  try {
    const filter = isId(req.query.buyerId) ? { buyerId: req.query.buyerId } : {}
    const list = await QcBooking.find(filter).sort({ createdAt: -1 }).limit(200).lean()
    const customers = await User.find({ _id: { $in: [...new Set(list.map(b => String(b.buyerId)))] } }, 'company').lean()
    const name = new Map(customers.map(c => [String(c._id), c.company]))
    res.json({ bookings: list.map(b => out({ ...b, customer: name.get(String(b.buyerId)) })) })
  } catch (err) { serverError(res, err) }
})

// POST /api/qc-bookings { lines: [{ orderId, mfrId, offeredQty, ppSample, fpt, gpt, trimCard, bkStatus, remarks, poNumber,
// description }], slotDate, slotTime, to, cc, note } - saves the booking. The style and factory facts are read again here;
// only what the team types on the form is taken from the request.
router.post('/', async (req, res) => {
  try {
    const { lines: sent, slotDate, slotTime, note } = req.body || {}
    if (!Array.isArray(sent) || !sent.length) return res.status(400).json({ error: 'Pick at least one style' })
    if (!validDate(slotDate)) return res.status(400).json({ error: 'Choose the inspection date' })
    if (!validTime(slotTime)) return res.status(400).json({ error: 'Choose the inspection time' })
    const to = cleanEmails(req.body.to), cc = cleanEmails(req.body.cc)
    if (!to || !cc) return res.status(400).json({ error: 'One of the email addresses is not valid' })
    if (!to.length) return res.status(400).json({ error: 'Add at least one To address' })

    const ids = parseIds(sent.map(l => l?.orderId))
    if (ids.length > MAX_STYLES) return res.status(400).json({ error: `At most ${MAX_STYLES} styles in one booking` })
    const r = await linesFor(ids)
    if (r.error) return res.status(r.status).json({ error: r.error })

    const lines = []
    for (const s of sent) {
      const base = r.lines.find(l => l.orderId === s?.orderId && String(l.mfrId) === String(s?.mfrId ?? null))
      if (!base) return res.status(400).json({ error: 'A line does not match its style and factory. Reload and try again.' })
      if (lines.some(l => l.orderId === base.orderId && String(l.mfrId) === String(base.mfrId))) continue
      const offered = qty(s.offeredQty)
      if (offered === undefined) return res.status(400).json({ error: 'Offered quantity must be a number' })
      const { factoryEmail, ...facts } = base
      lines.push({
        ...facts,
        offeredQty: offered,
        poNumber: typeof s.poNumber === 'string' ? str(s.poNumber, 60) : base.poNumber,
        description: typeof s.description === 'string' && s.description.trim() ? str(s.description, 200) : base.description,
        ppSample: str(s.ppSample, 40), fpt: str(s.fpt, 40), gpt: str(s.gpt, 40), trimCard: str(s.trimCard, 40),
        bkStatus: str(s.bkStatus, 80), remarks: str(s.remarks, 500),
      })
    }
    const { subject, body } = composeDraft({ lines, slotDate, slotTime, senderName: req.user.name, note: str(note, 1000) })
    const b = await QcBooking.create({
      buyerId: r.buyerId, slotDate, slotTime, lines, to, cc, subject, body,
      createdBy: req.user.id, createdByName: req.user.name || '',
    })
    // The customer's list for next time: this booking's To and CC, without the factories' own addresses.
    const factoryEmails = new Set(r.lines.map(l => (l.factoryEmail || '').toLowerCase()).filter(Boolean))
    await QcBookingContacts.findOneAndUpdate({ buyerId: r.buyerId },
      { to, cc: cc.filter(e => !factoryEmails.has(e)), updatedBy: req.user.id }, { upsert: true })
    const styleList = [...new Set(lines.map(l => l.styleNumber || l.orderId))].join(', ')
    await AuditLog.create({ byUser: req.user.id, action: 'QC Booking Made', detail: `${r.customer}: final inspection booked for ${styleList} on ${slotDate} at ${slotTime} by ${req.user.name}` })
    res.status(201).json(out({ ...b.toObject(), customer: r.customer }))
  } catch (err) { serverError(res, err) }
})

// GET /api/qc-bookings/:id/files - the filled form and the email draft (.eml, form attached), as data URLs to download.
router.get('/:id/files', async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid booking ID' })
    const b = await QcBooking.findById(req.params.id).lean()
    if (!b) return res.status(404).json({ error: 'Booking not found' })
    const customer = (await User.findById(b.buyerId, 'company').lean())?.company || ''
    const xlsx = await buildForm({ customer, lines: b.lines, slotDate: b.slotDate })
    const formName = formFileName(customer, b.lines, b.slotDate)
    const from = req.user.email ? `${(req.user.name || '').replace(/["<>]/g, '')} <${req.user.email}>` : ''
    const eml = buildEml({ from, to: b.to, cc: b.cc, subject: b.subject, body: b.body, attachment: { name: formName, buffer: xlsx } })
    res.json({
      form: { name: formName, dataUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${xlsx.toString('base64')}` },
      draft: { name: `${b.subject.replace(/\//g, '-').replace(/[\\:*?"<>|]/g, '')}.eml`, dataUrl: `data:message/rfc822;base64,${Buffer.from(eml, 'utf8').toString('base64')}` },
    })
  } catch (err) { serverError(res, err) }
})

// POST /api/qc-bookings/:id/cancel - marks a booking cancelled (kept, never deleted).
router.post('/:id/cancel', async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid booking ID' })
    const b = await QcBooking.findOneAndUpdate({ _id: req.params.id, status: 'booked' },
      { status: 'cancelled', cancelledAt: new Date(), cancelledByName: req.user.name || '' }, { new: true }).lean()
    if (!b) return res.status(404).json({ error: 'Booking not found or already cancelled' })
    const customer = (await User.findById(b.buyerId, 'company').lean())?.company || ''
    await AuditLog.create({ byUser: req.user.id, action: 'QC Booking Cancelled', detail: `${customer}: final inspection on ${b.slotDate} at ${b.slotTime} cancelled by ${req.user.name}` })
    res.json(out({ ...b, customer }))
  } catch (err) { serverError(res, err) }
})

export default router

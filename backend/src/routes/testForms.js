import { Router } from 'express'
import mongoose from 'mongoose'
import crypto from 'node:crypto'
import { TestForm } from '../models/TestForm.js'
import { Order } from '../models/Order.js'
import { User } from '../models/User.js'
import { AuditLog } from '../models/AuditLog.js'
import { requireAuth, requireAdmin } from '../middleware/auth.js'
import { maySee } from './sops.js'
import { saveFile, loadFile, removeFile } from '../lib/fileStore.js'

// A customer's blank test forms (models/TestForm.js), listed in the Test Reports folder of its styles for download.
// Seen by whoever may see the customer's SOP: Tradio, the factories making its styles, their coordinators, the customer.
const router = Router()
const MAX_BYTES = 8 * 1024 * 1024
const isId = v => typeof v === 'string' && mongoose.Types.ObjectId.isValid(v)
const serverError = (res, err) => { console.error('[testForms]', err); res.status(500).json({ error: 'Server error' }) }
// Forms are workbooks, documents or PDFs. The type is taken from the file's own name, never from what the browser says.
const TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  pdf: 'application/pdf',
}
const extOf = name => (/\.([a-z0-9]+)$/i.exec(name || '')?.[1] || '').toLowerCase()
const out = f => ({ id: String(f._id), name: f.name, fileName: f.fileName, mimeType: f.mimeType, fileSize: f.fileSize, updatedAt: f.updatedAt, uploadedByName: f.uploadedByName || '' })

// The customer a request is about: ?buyerId=, or the customer of ?orderId=.
async function buyerOf(q) {
  if (isId(q.buyerId)) return q.buyerId
  if (typeof q.orderId === 'string' && q.orderId) {
    const o = await Order.findById(q.orderId, 'buyerId').lean()
    return o ? String(o.buyerId) : null
  }
  return null
}

// GET /api/test-forms?orderId= | ?buyerId= - the customer's blank forms, newest first, without their files.
router.get('/', requireAuth, async (req, res) => {
  try {
    const buyerId = await buyerOf(req.query)
    if (!buyerId) return res.status(404).json({ error: 'Customer not found' })
    if (!(await maySee(req.user, buyerId))) return res.status(403).json({ error: 'Forbidden' })
    const forms = await TestForm.find({ buyerId }, '-dataUrl -storage').sort({ createdAt: -1 }).lean()
    res.json({ buyerId, forms: forms.map(out) })
  } catch (err) { serverError(res, err) }
})

// GET /api/test-forms/:id/file - one form's file, to download.
router.get('/:id/file', requireAuth, async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid form ID' })
    const f = await TestForm.findById(req.params.id).lean()
    if (!f) return res.status(404).json({ error: 'Form not found' })
    if (!(await maySee(req.user, String(f.buyerId)))) return res.status(403).json({ error: 'Forbidden' })
    let dataUrl
    try { dataUrl = await loadFile(f, { req }) }
    catch (err) { console.error('[testForms] could not read the file', err.message); return res.status(502).json({ error: 'The form could not be fetched just now. Try again.' }) }
    if (!dataUrl) return res.status(404).json({ error: 'The file is missing' })
    res.json({ ...out(f), dataUrl })
  } catch (err) { serverError(res, err) }
})

// POST /api/test-forms { buyerId, name?, fileName, dataUrl } - Tradio adds a blank form for a customer.
router.post('/', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { buyerId, name, fileName, dataUrl } = req.body || {}
    if (!isId(buyerId)) return res.status(400).json({ error: 'Invalid customer ID' })
    const customer = await User.findOne({ _id: buyerId, role: 'buyer' }, 'company').lean()
    if (!customer) return res.status(404).json({ error: 'Customer not found' })
    const ext = extOf(fileName)
    if (typeof fileName !== 'string' || !TYPES[ext]) return res.status(400).json({ error: 'A form must be an Excel, Word or PDF file' })
    const m = /^data:[^;,]*;base64,([A-Za-z0-9+/=]+)$/.exec(typeof dataUrl === 'string' ? dataUrl : '')
    if (!m) return res.status(400).json({ error: 'The file could not be read' })
    const buffer = Buffer.from(m[1], 'base64')
    if (!buffer.length) return res.status(400).json({ error: 'The file is empty' })
    if (buffer.length > MAX_BYTES) return res.status(400).json({ error: 'That file is too large (8 MB at most)' })
    const mimeType = TYPES[ext]
    const key = `test-forms/${buyerId}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`
    const kept = await saveFile(key, buffer, mimeType, { req })
    const cleanFile = fileName.trim().slice(0, 300)
    const f = await TestForm.create({
      buyerId, name: (typeof name === 'string' && name.trim() ? name : cleanFile.replace(/\.[^.]+$/, '')).trim().slice(0, 200),
      fileName: cleanFile, mimeType, fileSize: buffer.length, dataUrl: kept.dataUrl || null, storage: kept.storage || null,
      uploadedBy: req.user.id, uploadedByName: req.user.name || '',
    })
    await AuditLog.create({ byUser: req.user.id, action: 'Test Form Added', detail: `${customer.company}: blank test form "${f.name}" (${cleanFile}) added by ${req.user.name}` })
    res.json(out(f.toObject()))
  } catch (err) { serverError(res, err) }
})

// POST /api/test-forms/:id/delete - Tradio removes a form.
router.post('/:id/delete', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid form ID' })
    const f = await TestForm.findByIdAndDelete(req.params.id).lean()
    if (!f) return res.status(404).json({ error: 'Form not found' })
    await removeFile(f, { req })
    const customer = await User.findById(f.buyerId, 'company').lean()
    await AuditLog.create({ byUser: req.user.id, action: 'Test Form Removed', detail: `${customer?.company || 'A customer'}: blank test form "${f.name}" removed by ${req.user.name}` })
    res.json({ ok: true })
  } catch (err) { serverError(res, err) }
})

export default router

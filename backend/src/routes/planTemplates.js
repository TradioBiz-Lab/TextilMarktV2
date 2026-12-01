import { Router } from 'express'
import mongoose from 'mongoose'
import { Order } from '../models/Order.js'
import { User } from '../models/User.js'
import { AuditLog } from '../models/AuditLog.js'
import { PlanTemplate, PLAN_KINDS, planKindOf, planTemplateQuery, planTemplateFor } from '../models/PlanTemplate.js'
import { requireAuth, requireAdmin } from '../middleware/auth.js'
import { planSteps, templateStepsFrom } from '../lib/planCopy.js'

// A customer's saved production plan (models/PlanTemplate.js). Tradio saves it from a style's plan and starts new
// plans from it (POST /api/orders/:id/assignments/:mfrId/stages/start-plan with from: 'template').
const router = Router()

const out = (t, wanted = null) => (t ? {
  exists: true, kind: t.kind || 'production', wanted: wanted || t.kind || 'production', stepCount: t.steps.length, sourceOrderId: t.sourceOrderId, updatedAt: t.updatedAt, savedByName: t.savedByName || '',
  steps: t.steps.map(s => ({ name: s.name, kind: s.kind, startOffset: s.startOffset, endOffset: s.endOffset, owner: s.owner, description: s.description })),
} : { exists: false, kind: null, wanted: wanted || 'production', stepCount: 0, steps: [] })

// GET /api/plan-templates/:buyerId - the customer's template, or { exists: false }. `?orderId=` asks for the plan that
// style takes (a replen takes the replen plan, or the production plan when no replen plan is saved: `kind` says which
// came back and `wanted` which was asked for); `?kind=` asks for one of the two by name. With neither, the production plan.
router.get('/:buyerId', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.buyerId)) return res.status(400).json({ error: 'Invalid customer ID' })
    const { orderId, kind } = req.query
    if (typeof orderId === 'string' && orderId) {
      const order = await Order.findById(orderId, 'buyerId replenOf').lean()
      if (!order || String(order.buyerId) !== String(req.params.buyerId)) return res.status(400).json({ error: "That style is not this customer's" })
      return res.json(out(await planTemplateFor(order), planKindOf(order)))
    }
    const k = PLAN_KINDS.includes(kind) ? kind : 'production'
    res.json(out(await PlanTemplate.findOne(planTemplateQuery(req.params.buyerId, k)).lean(), k))
  } catch (err) {
    console.error('[plan-templates]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/plan-templates/:buyerId - save one of the customer's style plans as its template (replaces the old one of
// the same kind). The plan of a replen is saved as the replen plan, any other as the production plan.
// Body { fromOrderId, fromMfrId }.
router.post('/:buyerId', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { buyerId } = req.params
    const { fromOrderId, fromMfrId } = req.body || {}
    if (!mongoose.Types.ObjectId.isValid(buyerId)) return res.status(400).json({ error: 'Invalid customer ID' })
    if (typeof fromOrderId !== 'string' || !mongoose.Types.ObjectId.isValid(String(fromMfrId))) return res.status(400).json({ error: 'Choose the plan to save' })
    const buyer = await User.findById(buyerId, 'role company').lean()
    if (!buyer || buyer.role !== 'buyer') return res.status(404).json({ error: 'Customer not found' })
    const order = await Order.findById(fromOrderId).lean()
    if (!order || String(order.buyerId) !== String(buyerId)) return res.status(400).json({ error: "That style is not this customer's" })
    const asgn = (order.assignments || []).find(a => a.mfrId?.toString() === String(fromMfrId))
    if (!asgn || !planSteps(asgn.stages).length) return res.status(400).json({ error: 'That plan has no steps to save' })

    const steps = await templateStepsFrom(order, asgn)
    const kind = planKindOf(order)
    const saved = await PlanTemplate.findOneAndUpdate(
      planTemplateQuery(buyerId, kind),
      { $set: { buyerId, kind, steps, sourceOrderId: order._id, savedBy: req.user.id, savedByName: req.user.name || '' } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean()
    await AuditLog.create({ byUser: req.user.id, action: 'Plan Template Saved', detail: `${buyer.company}: ${kind} plan, ${steps.length} steps from ${order._id} by ${req.user.name}` })
    res.json(out(saved, kind))
  } catch (err) {
    // A database that still enforces "one plan per customer" (the index from before there were two kinds).
    if (err?.code === 11000) return res.status(409).json({ error: 'This customer already has a saved plan and the database still allows only one. Ask Tradio tech to lift that rule, then save again.' })
    console.error('[plan-templates]', err)
    res.status(500).json({ error: 'Server error' })
  }
})

export default router

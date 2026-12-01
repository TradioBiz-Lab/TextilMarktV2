import mongoose from 'mongoose'

// A customer's standard production plan (the Cocoblu plan, say), saved from a real style's plan so the next style
// for that customer starts from it instead of being typed in again. Two per customer at most: its production plan, and
// its replen plan for a style that is ordered again (shorter: no fit sample or lab dips to wait for). Dates are kept as day offsets
// from the plan's first day, so a template fits any start date; owners are kept by who they are on the plan (the
// customer, the split's factory, or a named Tradio admin), so they map onto the new style's own customer and factory.
const templateStepSchema = new mongoose.Schema({
  name:        { type: String, required: true, trim: true, maxlength: 100 },
  kind:        { type: String, enum: ['quantity', 'milestone', 'checklist'], default: 'quantity' },
  startOffset: { type: Number, default: null },   // days from the plan's first day; null = NA
  endOffset:   { type: Number, default: null },
  owner:       { type: String, enum: ['buyer', 'manufacturer', 'admin', null], default: null },
  adminId:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  description: { type: String, default: '', maxlength: 500 },
  fixedUnits:  { type: Number, default: null },   // a target that is not the split quantity (3 lab dips, say)
}, { _id: false })

const planTemplateSchema = new mongoose.Schema({
  buyerId:       { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // Which plan this is. A record from before the field has none and is the production plan.
  kind:          { type: String, enum: ['production', 'replen'], default: 'production' },
  steps:         { type: [templateStepSchema], default: [] },
  sourceOrderId: { type: String, default: null },
  savedBy:       { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  savedByName:   { type: String, default: '' },
}, { timestamps: true })

planTemplateSchema.index({ buyerId: 1, kind: 1 }, { unique: true })

export const PlanTemplate = mongoose.model('PlanTemplate', planTemplateSchema)

export const PLAN_KINDS = ['production', 'replen']
/** The plan a style takes: a run that reorders a style (a replen) takes the replen plan, every other the production plan. */
export const planKindOf = order => (order?.replenOf ? 'replen' : 'production')
/** The filter for one of a customer's plans; the production plan also matches a record from before `kind`. */
export const planTemplateQuery = (buyerId, kind) => (kind === 'replen' ? { buyerId, kind: 'replen' }
  : { buyerId, $or: [{ kind: 'production' }, { kind: null }, { kind: { $exists: false } }] })
/**
 * The saved plan a style starts from. A replen takes the customer's replen plan; with none saved yet it falls back to
 * the production plan, so nothing that worked before stops working. null when the customer has saved neither.
 */
export async function planTemplateFor(order) {
  const kind = planKindOf(order)
  const own = await PlanTemplate.findOne(planTemplateQuery(order.buyerId, kind)).lean()
  if (own || kind === 'production') return own
  return PlanTemplate.findOne(planTemplateQuery(order.buyerId, 'production')).lean()
}

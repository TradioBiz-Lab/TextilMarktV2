// One-off: move a style from New Product Development or Replen to production with its delivery date, the way Move to
// production on the style page does (routes/orders.js): the style gets the date, and each factory's plan is swapped
// for the customer's standard plan dated from the production start day, the steps it had kept as history. A customer
// with no standard plan keeps its steps and gains the Delivery step.
//
//   node --env-file=.env.sandbox scripts/moveToProduction.mjs --id=STYLE --delivery=2027-01-31                dry run
//   node --env-file=.env.sandbox scripts/moveToProduction.mjs --id=STYLE --delivery=2027-01-31 --apply        write it
//   --start=YYYY-MM-DD   the production start day (default today)
//
// Production needs CONFIRM_DB=<its exact name> as well (see partners-shared.mjs), and nobody should do that without asking.
import { Order } from '../src/models/Order.js'
import { PlanTemplate } from '../src/models/PlanTemplate.js'
import { AuditLog } from '../src/models/AuditLog.js'
import { swapPlansForTemplate, waitingFloorUpdates } from '../src/routes/orders.js'
import { connectGuarded, disconnect, apply, flag, fail } from './partners-shared.mjs'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const id = flag('id'), delivery = flag('delivery'), start = flag('start') || new Date().toISOString().slice(0, 10)
if (!id || !DAY.test(delivery || '') || !DAY.test(start)) fail('Give --id=STYLE and --delivery=YYYY-MM-DD (and, if not today, --start=YYYY-MM-DD).')
if (delivery < start) fail('The delivery date is before the production start.')
const WHO = "script, on Ankit's instruction"
const say = (...a) => console.log('[promote]', ...a)

await connectGuarded()
const o = await Order.findById(id).lean()
if (!o) fail(`${id} not found.`)
const phase = o.phase || 'production'
if (phase === 'production') { say(`${id} is already in production (delivery ${o.delivery ? new Date(o.delivery).toISOString().slice(0, 10) : 'none'}): left alone.`); await disconnect(); process.exit(0) }
if (!o.totalQty) fail(`${id} has no quantity: give it one first.`)
const blocked = await waitingFloorUpdates(id)
if (blocked) fail(blocked)
const tpl = (o.assignments || []).length ? await PlanTemplate.findOne({ buyerId: o.buyerId }).lean() : null
const steps = tpl?.steps?.length ? tpl.steps : null
say(`${apply ? 'move' : 'would move'} ${id}  ${o.product} (${o.styleNumber || '-'})  ${phase} -> production, ${o.totalQty} pcs, delivery ${delivery}`)
for (const a of o.assignments || []) say(`  split ${a.qty} pcs: ${(a.stages || []).length} steps now -> ${steps ? `${steps.length} standard steps from ${start} plus Delivery on ${delivery}; the ${(a.stages || []).length} it has are kept as history` : 'keeps its steps and gains Delivery'}`)

if (apply) {
  const d = new Date(delivery)
  const set = { phase: 'production', delivery: d }
  if (!o.baselineDelivery && !o.delivery) set.baselineDelivery = d
  await Order.updateOne({ _id: id, phase }, { $set: set }, { runValidators: false })
  let note
  if (steps) {
    await swapPlansForTemplate(id, steps, { startISO: start, deliveryISO: delivery, byName: WHO })
    note = `plan replaced with the customer's standard plan (${steps.length} steps from ${start}); the earlier steps are kept as history`
  } else {
    const fresh = await Order.findById(id).lean()
    const { makeDeliveryStage } = await import('../src/lib/stageMath.js')
    const push = {}
    fresh.assignments.forEach((a, ai) => { if (!(a.stages || []).some(st => st.isDelivery)) push[`assignments.${ai}.stages`] = makeDeliveryStage(delivery) })
    if (Object.keys(push).length) await Order.updateOne({ _id: id }, { $push: push })
    note = 'the customer has no standard plan saved, so the style keeps the steps it had'
  }
  await AuditLog.create({ byUser: null, action: 'Order Edited', detail: `${id}: moved from ${phase} to production, delivery ${delivery} (${WHO}); ${note}` })
  const after = await Order.findById(id).lean()
  for (const a of after.assignments || []) say(`  now: ${a.stages.map(s => `${s.name} ${s.eta || ''}`).join(' | ')}`)
}
if (!apply) say('dry run only. Re-run with --apply to write.')
await disconnect()

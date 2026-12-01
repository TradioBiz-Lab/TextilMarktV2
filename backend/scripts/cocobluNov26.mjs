// One-off, 1 Dec 2026 (Ankit): Cocoblu's two SS26 replen master orders become one, and the three replens in it carry
// the quantities, colours and size breakup of the Neobrands Nov '26 order (Roshan's mail of 26 Nov; our vendor POs
// HCRE-0006/2026-27 and MKE-PO-0002/26-27).
//
//   node --env-file=.env.sandbox scripts/cocobluNov26.mjs            dry run: say what would change
//   node --env-file=.env.sandbox scripts/cocobluNov26.mjs --apply    write it
//
// Idempotent: a style already in the kept master order, or already at the order's numbers, is left alone.
// Production needs CONFIRM_DB=<its exact name> as well (see partners-shared.mjs), and nobody should do that without asking.
import mongoose from 'mongoose'
import { Order, stageKindOf, deriveStageStatus, reconcileForTotal } from '../src/models/Order.js'
import { MasterOrder } from '../src/models/MasterOrder.js'
import { DroppedRecord } from '../src/models/DroppedRecord.js'
import { AuditLog } from '../src/models/AuditLog.js'
import { cleanSizeBreakup, sizeBreakupTotals } from '../src/lib/sizeBreakup.js'
import { connectGuarded, disconnect, apply, fail } from './partners-shared.mjs'

const KEEP = 'MO-CBNB-SS26-004'   // "SS26 Replen Order"
const FOLD = 'MO-CBNB-SS26-003'   // "Replen Order": its styles move into KEEP, then it is dropped (on record)
const SIZES = ['S', 'M', 'L', 'XL', 'XXL']
// Per style: the order's colours with pieces per size, in SIZES order.
const NOV = {
  'CBNB-SHIRT-SS26-003': { styleNo: '4707', rows: [['Camel Brown', [40, 45, 45, 40, 50]], ['Pine Green', [45, 65, 25, 20, 25]]] },
  'CBNB-DRESS-SS26-008': { styleNo: '4702', rows: [['Hawaiian Orange', [34, 40, 26, 24, 27]], ['Olive Pop', [35, 70, 50, 25, 25]]] },
  'CBNB-DRESS-SS26-007': { styleNo: '4706', rows: [['Coffee Brown', [35, 45, 25, 25, 25]], ['Salsa Red', [26, 36, 38, 38, 14]]] },
}
const WHO = "script, on Ankit's instruction"

await connectGuarded()
const col = mongoose.connection.collection('orders')
const say = (...a) => console.log('[nov26]', ...a)

// 1. One master order.
const [keep, fold] = await Promise.all([MasterOrder.findById(KEEP).lean(), MasterOrder.findById(FOLD).lean()])
if (!keep) fail(`${KEEP} not found: nothing to merge into.`)
let moved = []
if (!fold) say(`${FOLD} is already gone.`)
else {
  if (String(fold.buyerId) !== String(keep.buyerId)) fail('The two master orders belong to different customers.')
  // A dropped record needs a person: the master admin who made the master order.
  const maker = await mongoose.connection.collection('users').findOne({ _id: fold.createdBy }, { projection: { name: 1, role: 1 } })
  if (!maker) fail(`${FOLD}'s creator is not a user any more: cannot write its dropped record.`)
  say(`dropped record will be in the name of ${maker.name} (${maker.role})`)
  moved = await col.find({ masterOrderId: FOLD }, { projection: { product: 1, styleNumber: 1 } }).sort({ createdAt: 1 }).toArray()
  for (const s of moved) say(`${apply ? 'move' : 'would move'} ${s._id}  ${s.product} (${s.styleNumber || '-'})  ${FOLD} -> ${KEEP}`)
  const reqs = await mongoose.connection.collection('stylerequests').countDocuments({ masterOrderId: FOLD })
  const docs = await mongoose.connection.collection('documents').countDocuments({ masterOrderId: FOLD })
  say(`${apply ? 'repoint' : 'would repoint'} ${reqs} style request(s) and ${docs} document(s) from ${FOLD} to ${KEEP}`)
  say(`${apply ? 'drop' : 'would drop'} the emptied ${FOLD} "${fold.orderName}" (kept on record in Dropped Records)`)
  if (apply) {
    await col.updateMany({ masterOrderId: FOLD }, { $set: { masterOrderId: KEEP } })
    await mongoose.connection.collection('stylerequests').updateMany({ masterOrderId: FOLD }, { $set: { masterOrderId: KEEP } })
    await mongoose.connection.collection('documents').updateMany({ masterOrderId: FOLD }, { $set: { masterOrderId: KEEP } })
    if (await col.countDocuments({ masterOrderId: FOLD })) fail(`${FOLD} still has styles: not dropped.`)
    const reason = `Merged into ${KEEP} (${keep.orderName}) with its ${moved.length} styles`
    const record = await DroppedRecord.create({
      kind: 'master_order', refId: FOLD, label: fold.orderName, masterOrderId: FOLD, buyerId: fold.buyerId || null,
      buyerCompany: 'Cocoblu-Neobrands', snapshot: fold, reason, droppedBy: fold.createdBy, droppedByName: WHO,
    })
    await MasterOrder.deleteOne({ _id: FOLD })
    await AuditLog.create({ byUser: null, action: 'Master Order Deleted', detail: `${FOLD} - ${fold.orderName}: ${reason} (${WHO}): ${moved.map(s => s._id).join(', ')} [record ${record._id}]` })
  }
}

// 2. The Nov '26 order on its three replens.
let changed = 0
for (const [id, want] of Object.entries(NOV)) {
  const o = await col.findOne({ _id: id })
  if (!o) { say(`${id}: not found, skipped`); continue }
  if (!String(o.styleNumber || '').includes(want.styleNo)) fail(`${id} is style ${o.styleNumber}, expected ${want.styleNo}.`)
  const { value, error } = cleanSizeBreakup({ sizes: SIZES, rows: want.rows.map(([colour, qty]) => ({ colour, qty })) })
  if (error) fail(`${id}: ${error}`)
  const qty = sizeBreakupTotals(value).total
  const asgns = o.assignments || []
  if (asgns.length !== 1) fail(`${id} has ${asgns.length} factory splits: this script handles exactly one.`)
  const old = asgns[0].qty
  const set = {}
  if (o.totalQty !== qty) set.totalQty = qty
  if (old !== qty) {
    set['assignments.0.qty'] = qty
    // The same rule as Edit Style (routes/orders.js): quantity steps that followed the split's quantity follow it again;
    // a target that was set on purpose (4 lab dips, 3 trims) is left alone, and a finished step stays finished.
    asgns[0].stages.forEach((s, i) => {
      if (stageKindOf(s) !== 'quantity' || (s.totalUnits ?? 0) !== old) return
      const p = `assignments.0.stages.${i}`
      if (deriveStageStatus(s) === 'done') { set[`${p}.totalUnits`] = qty; set[`${p}.unitsDone`] = qty; set[`${p}.status`] = 'done'; return }
      const total = Math.max(qty, s.unitsDone || 0)
      const r = reconcileForTotal(s, total)
      set[`${p}.totalUnits`] = total; set[`${p}.status`] = r.status; set[`${p}.unitsDone`] = r.unitsDone; set[`${p}.actualEnd`] = r.actualEnd
    })
  }
  const names = value.rows.map(r => r.colour)
  const have = (o.colourways || []).map(c => c.name)
  if (JSON.stringify(have) !== JSON.stringify(names))
    set.colourways = names.map(name => (o.colourways || []).find(c => c.name === name) || { name, code: '', hex: '' })
  const sameGrid = JSON.stringify({ sizes: o.sizeBreakup?.sizes, rows: o.sizeBreakup?.rows }) === JSON.stringify(value)
  if (!sameGrid) set.sizeBreakup = { ...value, updatedBy: null, updatedAt: new Date() }
  if (!Object.keys(set).length) { say(`${id} (${want.styleNo}): already as ordered, left alone`); continue }
  const steps = Object.keys(set).filter(k => k.endsWith('.totalUnits')).length
  say(`${apply ? 'set' : 'would set'} ${id}  ${o.product} (${want.styleNo}):`
    + `${o.totalQty !== qty ? `  qty ${o.totalQty} -> ${qty}` : ''}`
    + `${steps ? `  (${steps} step targets follow)` : ''}`
    + `${set.colourways ? `  colours [${have.join(', ')}] -> [${names.join(', ')}]` : ''}`
    + `${set.sizeBreakup ? `  size breakup: ${value.rows.map(r => `${r.colour} ${r.qty.join('/')}`).join('; ')}` : ''}`)
  if (apply) {
    await Order.updateOne({ _id: id }, { $set: set }, { runValidators: false })
    await AuditLog.create({ byUser: null, action: 'Order Edited', detail: `${id}: set to the Neobrands Nov '26 order, ${qty} pcs in ${names.join(' and ')}, with its size breakup (${WHO})` })
  }
  changed++
}
say(`${moved.length} style(s) ${apply ? 'moved' : 'to move'}, ${changed} style(s) ${apply ? 'updated' : 'to update'}.`)
if (!apply) say('dry run only. Re-run with --apply to write.')
await disconnect()

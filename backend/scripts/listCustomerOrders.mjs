// Read only: a customer's master orders and the styles in each, to plan a data change before making it.
//
//   node --env-file=.env.sandbox scripts/listCustomerOrders.mjs --customer=cocoblu
//
// Writes nothing. Production needs CONFIRM_DB=<its exact name> as well (see partners-shared.mjs).
import mongoose from 'mongoose'
import { connectGuarded, disconnect, flag } from './partners-shared.mjs'

const want = (flag('customer') || '').toLowerCase()
await connectGuarded()
const db = mongoose.connection
const buyers = await db.collection('users').find({ role: 'buyer' }, { projection: { name: 1, company: 1, isActive: 1 } }).toArray()
const mine = buyers.filter(b => !want || `${b.company} ${b.name}`.toLowerCase().includes(want))
const mfrs = new Map((await db.collection('users').find({ role: 'manufacturer' }, { projection: { company: 1, name: 1 } }).toArray()).map(m => [String(m._id), m.company || m.name]))
for (const b of mine) console.log(`[list] customer ${b._id}  ${b.company} / ${b.name}${b.isActive === false ? '  (off)' : ''}`)
const ids = mine.map(b => String(b._id))
const mos = await db.collection('masterorders').find({}).sort({ createdAt: 1 }).toArray()
const orders = await db.collection('orders').find({}, { projection: { product: 1, styleNumber: 1, phase: 1, masterOrderId: 1, buyerId: 1, totalQty: 1, colours: 1, colors: 1, status: 1, brand: 1, replenOf: 1, deliveryDate: 1, createdAt: 1, sizeBreakup: 1, bom: 1, productLink: 1, 'assignments.mfrId': 1, 'assignments.status': 1, 'assignments.qty': 1, 'assignments.stages.name': 1 } }).sort({ createdAt: 1 }).toArray()
const ofMine = o => ids.includes(String(o.buyerId))
for (const mo of mos.filter(m => ids.includes(String(m.buyerId)) || orders.some(o => o.masterOrderId === String(m._id) && ofMine(o)))) {
  const { _id, ...rest } = mo
  console.log(`\n[list] MASTER ORDER ${_id}  ${JSON.stringify(rest)}`)
  for (const o of orders.filter(o => o.masterOrderId === String(_id))) line(o)
}
const loose = orders.filter(o => ofMine(o) && !mos.some(m => String(m._id) === o.masterOrderId))
if (loose.length) { console.log('\n[list] NO MASTER ORDER'); loose.forEach(line) }
function line(o) {
  const a = (o.assignments || []).map(x => `${mfrs.get(String(x.mfrId)) || x.mfrId}:${x.qty ?? '?'}:${x.status}:${(x.stages || []).length}steps`).join(' | ')
  const sb = o.sizeBreakup ? 'sizes:yes' : 'sizes:no'
  console.log(`[list]   ${o._id}  ${o.product} (${o.styleNumber || '-'})  ${o.phase || 'production'}  qty ${o.totalQty ?? '-'}  colours ${JSON.stringify(o.colours ?? o.colors ?? null)}  due ${o.deliveryDate ? new Date(o.deliveryDate).toISOString().slice(0, 10) : '-'}  ${sb}  bom:${o.bom ? (o.bom.items || []).length : 'no'}  link:${o.productLink ? 'yes' : 'no'}${o.replenOf ? `  replenOf ${o.replenOf}` : ''}  [${a || 'no factory'}]`)
}
await disconnect()

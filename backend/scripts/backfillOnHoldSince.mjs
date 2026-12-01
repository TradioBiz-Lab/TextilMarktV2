// One-off: give every split that is On Hold today its `onHoldSince` day, read from the audit log (the first
// "assignment status → On Hold" entry of the current hold: later entries on the same hold are only new reasons).
// A split with no audit entry falls back to the day it was last touched.
//
//   node --env-file=.env.sandbox scripts/backfillOnHoldSince.mjs            dry run
//   node --env-file=.env.sandbox scripts/backfillOnHoldSince.mjs --apply    write it
//
// Idempotent: a split that already has the day is left alone. Styles with one factory split only (the audit line does
// not name the factory); others are listed and skipped.
// Production needs CONFIRM_DB=<its exact name> as well (see partners-shared.mjs), and nobody should do that without asking.
import mongoose from 'mongoose'
import { connectGuarded, disconnect, apply } from './partners-shared.mjs'

await connectGuarded()
const db = mongoose.connection
const say = (...a) => console.log('[hold]', ...a)
const styles = await db.collection('orders').find({ 'assignments.status': 'On Hold' }, { projection: { product: 1, 'assignments.status': 1, 'assignments.onHoldSince': 1, 'assignments.updatedAt': 1 } }).toArray()
let n = 0
for (const s of styles) {
  if (s.assignments.length !== 1) { say(`${s._id}: ${s.assignments.length} splits, skipped`); continue }
  const a = s.assignments[0]
  if (a.onHoldSince) { say(`${s._id}: already ${a.onHoldSince.toISOString().slice(0, 10)}, left alone`); continue }
  const esc = s._id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const log = await db.collection('auditlogs').find({ action: 'Status Updated', detail: new RegExp(`^${esc}: assignment status`) }).sort({ createdAt: -1 }).toArray()
  let since = null
  for (const e of log) { if (!/→ On Hold/.test(e.detail)) break; since = e.createdAt }
  const from = since ? 'audit log' : 'last touched'
  since ||= a.updatedAt
  if (!since) { say(`${s._id}: no date to go on, skipped`); continue }
  say(`${apply ? 'set' : 'would set'} ${s._id}  ${s.product}: on hold since ${since.toISOString().slice(0, 10)} (${from})`)
  if (apply) await db.collection('orders').updateOne({ _id: s._id, 'assignments.0.status': 'On Hold' }, { $set: { 'assignments.0.onHoldSince': since } })
  n++
}
say(`${n} split(s) ${apply ? 'set' : 'to set'}.`)
if (!apply) say('dry run only. Re-run with --apply to write.')
await disconnect()

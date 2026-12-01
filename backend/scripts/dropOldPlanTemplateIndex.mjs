// One-off: lift the "one saved plan per customer" rule. A customer can now have two saved plans (production and replen,
// models/PlanTemplate.js), unique on { buyerId, kind }. A database from before still has the unique index on `buyerId`
// alone, which refuses the second plan. This drops that one index; the server builds the new one when it starts.
//
//   node --env-file=.env.sandbox scripts/dropOldPlanTemplateIndex.mjs            dry run: list the indexes
//   node --env-file=.env.sandbox scripts/dropOldPlanTemplateIndex.mjs --apply    drop the old unique indexes on the customer
//
// Production needs CONFIRM_DB=<its exact name> as well (see partners-shared.mjs), and nobody should do that without asking.
import mongoose from 'mongoose'
import { connectGuarded, disconnect, apply } from './partners-shared.mjs'

await connectGuarded()
const col = mongoose.connection.collection('plantemplates')
const say = (...a) => console.log('[plans]', ...a)
const list = async () => (await col.indexes().catch(() => [])).map(i => `${i.name}${i.unique ? ' (unique)' : ''}`)
say('saved plans:', await col.countDocuments(), '| indexes:', (await list()).join(', ') || 'none')
// Any unique index on the customer that is not the new one refuses a second plan: `buyerId_1`, and a leftover
// `buyerId_1_name_1` from an older shape of this collection (no plan has a name now, so two plans would clash on it).
const KEEP = ['_id_', 'buyerId_1_kind_1']
const stale = (await col.indexes().catch(() => [])).filter(i => i.unique && !KEEP.includes(i.name) && Object.keys(i.key || {})[0] === 'buyerId')
if (!stale.length) say('no old unique index on the customer: nothing to drop.')
else if (!apply) say(`would drop ${stale.map(i => i.name).join(', ')}. Re-run with --apply to write.`)
else { for (const i of stale) await col.dropIndex(i.name); say(`dropped ${stale.map(i => i.name).join(', ')} | indexes now:`, (await list()).join(', ')) }
await disconnect()

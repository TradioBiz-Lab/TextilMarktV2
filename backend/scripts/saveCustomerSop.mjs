// Save a customer's SOP (the PDF, and its words for Kriyaa) the way the Add SOP / Replace SOP button does
// (routes/sops.js), from files on this machine. The words come from a text file, so no AI reading is needed.
//
//   node --env-file=.env.sandbox scripts/saveCustomerSop.mjs --customer=cocoblu --pdf=/path/sop.pdf --text=/path/sop.txt --name="Cocoblu SOP"            dry run
//   ... --apply                                                                                                                                       write it
//
// One SOP per customer: saving replaces the one it has. Keep the old PDF somewhere first.
// Production needs CONFIRM_DB=<its exact name> as well (see partners-shared.mjs), and nobody should do that without asking.
import fs from 'node:fs'
import path from 'node:path'
import mongoose from 'mongoose'
import { CustomerSop } from '../src/models/CustomerSop.js'
import { CustomerSopHindi } from '../src/models/CustomerSopHindi.js'
import { AuditLog } from '../src/models/AuditLog.js'
import { connectGuarded, disconnect, apply, flag, fail } from './partners-shared.mjs'

const MAX_PDF_BYTES = 8 * 1024 * 1024, MAX_TEXT = 120000
const want = (flag('customer') || '').toLowerCase(), pdf = flag('pdf'), txt = flag('text'), by = flag('by') || 'Ankit Bera'
if (!want || !pdf || !txt) fail('Give --customer=, --pdf= and --text= (and --name= for a new SOP).')
const bytes = fs.readFileSync(pdf)
if (bytes.subarray(0, 5).toString() !== '%PDF-') fail('The SOP must be a PDF file.')
if (bytes.length > MAX_PDF_BYTES) fail('That PDF is too large (8 MB at most).')
const words = fs.readFileSync(txt, 'utf8').trim()
if (!words) fail('The text file is empty.')
if (words.length > MAX_TEXT) fail(`The words are too long (${MAX_TEXT} characters at most).`)
const say = (...a) => console.log('[sop]', ...a)

await connectGuarded()
const users = mongoose.connection.collection('users')
const buyers = (await users.find({ role: 'buyer' }, { projection: { company: 1, name: 1 } }).toArray()).filter(b => `${b.company} ${b.name}`.toLowerCase().includes(want))
if (buyers.length !== 1) fail(`--customer=${want} matches ${buyers.length} customers: ${buyers.map(b => b.company).join(', ') || 'none'}.`)
const buyer = buyers[0]
const admin = await users.findOne({ role: 'admin', name: by }, { projection: { name: 1 } })
if (!admin) fail(`No admin called "${by}" (give --by=).`)
const old = await CustomerSop.findOne({ buyerId: buyer._id }, '-dataUrl').lean()
const name = (flag('name') || old?.name || `${buyer.company} SOP`).trim().slice(0, 200)
say(`customer: ${buyer.company}`)
say(old ? `now: "${old.name}"  file ${old.fileName}  saved ${old.updatedAt.toISOString().slice(0, 10)} by ${old.uploadedByName}  words ${old.text.length}` : 'now: no SOP saved')
say(`${apply ? 'saving' : 'would save'}: "${name}"  file ${path.basename(pdf)}  ${(bytes.length / 1024).toFixed(0)} KB  words ${words.length}  in the name of ${admin.name}`)
if (apply) {
  await CustomerSop.findOneAndUpdate({ buyerId: buyer._id },
    { $set: { name, fileName: path.basename(pdf).slice(0, 300), dataUrl: `data:application/pdf;base64,${bytes.toString('base64')}`, storage: null, mimeType: 'application/pdf', text: words, uploadedBy: admin._id, uploadedByName: admin.name } },
    { upsert: true, setDefaultsOnInsert: true })
  // The file goes in the database; the app moves it to Stratus the first time it is opened there (a script cannot reach
  // Stratus). A Hindi copy translated the old version, so it goes, as when the app replaces an SOP. Its file, if it was
  // in Stratus, stays in the bucket unused: remove it from the Catalyst console if it matters.
  const hindi = await CustomerSopHindi.findOneAndDelete({ buyerId: buyer._id }).lean()
  if (hindi) say('removed the old Hindi copy: add the Hindi of this version in the app')
  await AuditLog.create({ byUser: admin._id, action: 'SOP Saved', detail: `${buyer.company}: "${name}" (${path.basename(pdf)}) saved by ${admin.name} (script, on Ankit's instruction)` })
  const now = await CustomerSop.findOne({ buyerId: buyer._id }).lean()
  say(`saved: file ${now.fileName}, PDF ${Math.round(now.dataUrl.length * 0.75 / 1024)} KB, words ${now.text.length}, mentions the No Return Tag: ${/No Return Tag/.test(now.text)}`)
} else say('dry run only. Re-run with --apply to write.')
await disconnect()

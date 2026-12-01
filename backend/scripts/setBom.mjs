// Write a style's bill of materials (the checklist on the style page) from a JSON file, the way Save does on the page
// (POST /api/orders/:id/bom): same checks (lib/bom.js), no prices, and an item whose name is already on the list keeps
// its id, so its ticks, photos and picture stay.
//
//   node --env-file=.env.sandbox scripts/setBom.mjs --id=STYLE --file=scripts/data/bom-x.json            dry run
//   node --env-file=.env.sandbox scripts/setBom.mjs --id=STYLE --file=scripts/data/bom-x.json --apply    write it
//
// The file: { "styleNo": "4702", "items": [{ "section", "name", "description", "perPiece", "forOrder", "vendor", "vendorContact", "image" }] }.
// `vendor` and `vendorContact` (lines of people, numbers, email) are the nominated vendor shown behind the info button.
// `image` is optional: the name of a JPEG, PNG or WebP in the `bom-images` folder beside the file, so one picture of a
// trim (a main label, the hang tag, the polybag print) serves every style that uses it. Leaving it out keeps the picture
// the item has; "image": null removes it.
// `styleNo` must be part of the style's own number, so a list is never put on the wrong style.
// Production needs CONFIRM_DB=<its exact name> as well (see partners-shared.mjs), and nobody should do that without asking.
import fs from 'node:fs'
import path from 'node:path'
import mongoose from 'mongoose'
import { Order } from '../src/models/Order.js'
import crypto from 'node:crypto'
import { BomImage } from '../src/models/BomImage.js'
import { TrimPicture } from '../src/models/TrimPicture.js'
import { fromDataUrl } from '../src/lib/fileStore.js'
import { AuditLog } from '../src/models/AuditLog.js'
import { cleanBom } from '../src/lib/bom.js'
import { connectGuarded, disconnect, apply, flag, fail } from './partners-shared.mjs'

const id = flag('id'), file = flag('file'), by = flag('by') || 'Ankit Bera'
if (!id || !file) fail('Give --id=STYLE and --file=list.json.')
const want = JSON.parse(fs.readFileSync(file, 'utf8'))
const say = (...a) => console.log('[bom]', ...a)

await connectGuarded()
const o = await Order.findById(id, 'product styleNumber totalQty bom').lean()
if (!o) fail(`${id} not found.`)
if (!want.styleNo || !String(o.styleNumber || '').includes(want.styleNo)) fail(`${id} is style "${o.styleNumber}", the file is for "${want.styleNo}".`)
const admin = await mongoose.connection.collection('users').findOne({ role: 'admin', name: by }, { projection: { name: 1 } })
if (!admin) fail(`No admin called "${by}" (give --by=).`)
const old = new Map((o.bom?.items || []).map(i => [i.name.toLowerCase(), i.id]))
const MIME = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp' }
const picture = name => {
  if (name === null || name === undefined) return name
  const f = path.join(path.dirname(file), 'bom-images', path.basename(String(name)))
  const kind = MIME[path.extname(f).toLowerCase()]
  if (!kind || !fs.existsSync(f)) fail(`Picture "${name}" is not a JPEG, PNG or WebP in ${path.dirname(f)}.`)
  return `data:image/${kind};base64,${fs.readFileSync(f).toString('base64')}`
}
// A picture the line already shows is not sent again, so a re-run changes nothing.
const cleaned = cleanBom({ items: want.items.map(i => ({ ...i, id: old.get(String(i.name || '').trim().toLowerCase()), image: picture(i.image) })) }, o.bom)
if (cleaned.error) fail(cleaned.error)
for (const i of want.items) for (const [k, max] of [['name', 120], ['description', 200], ['perPiece', 40], ['forOrder', 40], ['section', 60], ['vendor', 80], ['vendorContact', 400]])
  if (String(i[k] || '').trim().length > max) fail(`"${i.name}": ${k} is longer than ${max} characters and would be cut.`)
say(`${id}  ${o.product} (${o.styleNumber})  ${o.totalQty} pcs: ${o.bom?.items?.length ? `${o.bom.items.length} items now` : 'no list now'} -> ${cleaned.items.length} items`)
let sec = null
for (const i of cleaned.items) {
  if (i.section !== sec) { sec = i.section; say(`  ${sec.toUpperCase()}`) }
  say(`    ${i.name}  |  ${i.description}  |  per piece: ${i.perPiece || '-'}  |  for the order: ${i.forOrder || '-'}  |  vendor: ${i.vendor || '-'}  |  picture: ${cleaned.setImages.some(x => x.itemId === i.id) ? 'new' : i.hasImage ? 'kept' : 'none'}${i.checks.length ? `  (${i.checks.length} tick(s) kept)` : ''}`)
}
if (apply) {
  if (cleaned.dropImages.length) await BomImage.deleteMany({ orderId: id, itemId: { $in: cleaned.dropImages } })
  // A picture is kept once and shared (models/TrimPicture.js). From this machine it goes into the database; the server
  // moves it to its file store (Stratus on Live) the first time the style's pictures are read there.
  for (const im of cleaned.setImages) {
    const f = fromDataUrl(im.dataUrl)
    const hash = crypto.createHash('sha256').update(f.buffer).digest('hex')
    const pic = await TrimPicture.findOneAndUpdate({ hash }, { $setOnInsert: { hash, mimeType: f.mimeType, size: f.buffer.length, dataUrl: im.dataUrl } }, { upsert: true, new: true }).lean()
    cleaned.items.find(i => i.id === im.itemId).pictureId = pic._id
  }
  if (cleaned.setImages.length) await BomImage.deleteMany({ orderId: id, itemId: { $in: cleaned.setImages.map(im => im.itemId) } })
  await Order.updateOne({ _id: id }, { $set: { bom: { items: cleaned.items, updatedBy: admin._id, updatedAt: new Date() } } }, { runValidators: false })
  await AuditLog.create({ byUser: admin._id, action: 'BOM Updated', detail: `${id}: ${cleaned.items.length} items, by ${admin.name} (script, on Ankit's instruction)` })
  const now = await Order.findById(id, 'bom').lean()
  say(`saved: ${now.bom.items.length} items on ${id}, ${now.bom.items.filter(i => i.hasImage).length} with a picture (${await BomImage.countDocuments({ orderId: id })} still in the old per-style store; ${await TrimPicture.countDocuments()} shared pictures in all).`)
} else say('dry run only. Re-run with --apply to write.')
await disconnect()

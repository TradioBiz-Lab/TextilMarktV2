import crypto from 'node:crypto'
import { TrimPicture } from '../models/TrimPicture.js'
import { BomImage } from '../models/BomImage.js'
import { Order } from '../models/Order.js'
import { saveFile, loadFile, fromDataUrl, fileDriverName, fileStoreProblem } from './fileStore.js'

// The pictures on a bill of materials. Each is kept once (models/TrimPicture.js) and shown on every style whose list
// points at it. Older pictures sit one copy per style in `bomimages`; they are moved here the first time a style's
// pictures are read on a server, because the file store's driver (Stratus) only works inside a request.

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const hashOf = buffer => crypto.createHash('sha256').update(buffer).digest('hex')
const usesDriver = () => fileDriverName() !== 'mongo' && !fileStoreProblem()

// A picture's bytes never change (its key is their hash), so what was read once can be handed out again. Small on
// purpose: one process, a few hundred trims at most.
const CACHE_MAX = 300
const cache = new Map()
const remember = (hash, dataUrl) => { cache.set(hash, dataUrl); if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value) }
export const forgetTrimPictures = () => cache.clear()   // tests

/**
 * Puts a picture's bytes in the file store and returns the fields for its record. The key is made from the bytes, and
 * a driver may refuse to write a key twice (Stratus does): when a save fails but the same bytes are already there
 * (an earlier save whose record was never written), that file is the one to use.
 */
async function storeBytes(hash, buffer, mimeType, ctx) {
  const key = `trims/${hash}.${EXT[mimeType] || 'jpg'}`
  try { return await saveFile(key, buffer, mimeType, ctx) }
  catch (err) {
    if (!usesDriver()) throw err
    const storage = { driver: fileDriverName(), bucket: String(process.env.STRATUS_BUCKET || '').trim() || null, key }
    const there = fromDataUrl(await loadFile({ storage, mimeType }, ctx).catch(() => null))
    if (there && there.buffer.equals(buffer)) return { storage }
    throw err
  }
}

/** Keeps a picture (a data URL) and returns its record: the one already kept when these bytes are known. */
export async function keepTrimPicture(dataUrl, ctx) {
  const file = fromDataUrl(dataUrl)
  if (!file || !EXT[file.mimeType] || !file.buffer.length) throw new Error('Not a JPEG, PNG or WebP picture')
  const hash = hashOf(file.buffer)
  const known = await TrimPicture.findOne({ hash }).lean()
  if (known) return known
  const kept = await storeBytes(hash, file.buffer, file.mimeType, ctx)
  try {
    const made = await TrimPicture.create({ hash, mimeType: file.mimeType, size: file.buffer.length, ...kept })
    remember(hash, dataUrl)
    return made.toObject()
  } catch (err) {
    if (err?.code !== 11000) throw err
    return TrimPicture.findOne({ hash }).lean()   // two saves of the same picture at once: the other one won
  }
}

/** A kept picture as a data URL. One still in the database while a driver is on is moved to the driver on the way. */
async function readTrimPicture(pic, ctx) {
  if (cache.has(pic.hash)) return cache.get(pic.hash)
  const dataUrl = await loadFile(pic, ctx)
  if (!dataUrl) return null
  if (pic.dataUrl && !pic.storage?.driver && usesDriver()) {
    try {
      const file = fromDataUrl(pic.dataUrl)
      const kept = await storeBytes(pic.hash, file.buffer, pic.mimeType, ctx)
      if (kept.storage) await TrimPicture.updateOne({ _id: pic._id, storage: null }, { $set: { storage: kept.storage, dataUrl: null } })
    } catch (err) { console.error('[trims] could not move a picture to the file store', pic.hash.slice(0, 12), err.message) }
  }
  remember(pic.hash, dataUrl)
  return dataUrl
}

/**
 * A style's pictures by item id, as data URLs. `order` needs `_id` and `bom`. Pictures still in `bomimages` are moved
 * to the shared store on the way (the item gets its `pictureId`, the old row goes); if that fails the old copy is
 * shown and nothing is lost.
 */
export async function bomPictures(order, ctx) {
  const items = order?.bom?.items || []
  const out = {}
  const legacy = await BomImage.find({ orderId: order._id }, 'itemId dataUrl').lean()
  for (const row of legacy) {
    const item = items.find(i => i.id === row.itemId)
    if (!item) { await BomImage.deleteOne({ _id: row._id }); continue }   // a picture whose line is gone
    out[row.itemId] = row.dataUrl
    if (item.pictureId) { await BomImage.deleteOne({ _id: row._id }); delete out[row.itemId]; continue }
    try {
      const pic = await keepTrimPicture(row.dataUrl, ctx)
      const done = await Order.updateOne({ _id: order._id, 'bom.items.id': row.itemId }, { $set: { 'bom.items.$.pictureId': pic._id, 'bom.items.$.hasImage': true } }, { runValidators: false })
      if (done.matchedCount) { await BomImage.deleteOne({ _id: row._id }); item.pictureId = pic._id }
    } catch (err) { console.error('[trims] could not move a picture out of bomimages', String(order._id), row.itemId, err.message) }
  }
  const ids = items.filter(i => i.pictureId && !out[i.id]).map(i => i.pictureId)
  if (!ids.length) return out
  const pics = new Map((await TrimPicture.find({ _id: { $in: ids } }).lean()).map(p => [String(p._id), p]))
  await Promise.all(items.filter(i => i.pictureId && !out[i.id]).map(async i => {
    const pic = pics.get(String(i.pictureId))
    if (!pic) return
    try { const d = await readTrimPicture(pic, ctx); if (d) out[i.id] = d }
    catch (err) { console.error('[trims] could not read a picture', pic.hash.slice(0, 12), err.message) }
  }))
  return out
}

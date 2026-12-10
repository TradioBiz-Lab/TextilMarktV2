// A customer's SOP: Tradio saves it; Tradio, a factory making that customer's styles, a coordinator at such a
// factory and the customer itself may open it. Kriyaa is offered it (and its words) for everyone but the customer.

import test, { before, after, beforeEach, describe } from 'node:test'
import assert from 'node:assert/strict'

import { startTestDb, stopTestDb, clearDb } from './helpers/db.js'
import { startServer, stopServer, as } from './helpers/client.js'
import { makeMaster, makeBuyer, makeMfr, makeCoordinator, orderPayload } from './helpers/factories.js'
import { setSopReader, setSopAnswerer, plainAnswer, forgetSopFiles } from '../src/routes/sops.js'
import { registerFileDriver } from '../src/lib/fileStore.js'
import { CustomerSopHindi } from '../src/models/CustomerSopHindi.js'
import { toolsFor } from '../src/routes/assistant.js'
import { coordinatorMay } from '../src/lib/coordinator.js'
import { CustomerSop } from '../src/models/CustomerSop.js'

before(async () => { await startTestDb(); await startServer() })
after(async () => { await stopServer(); await stopTestDb() })
beforeEach(async () => { await clearDb(); setSopReader(null); setSopAnswerer(null); forgetSopFiles(); delete process.env.FILE_STORE })
after(() => { delete process.env.FILE_STORE })

const PDF = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 test').toString('base64')}`
const HINDI_PDF = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 hindi').toString('base64')}`

async function arrange() {
  const master = await makeMaster(), buyer = await makeBuyer(), other = await makeBuyer()
  const mfr = await makeMfr(), outsider = await makeMfr()
  const coord = await makeCoordinator({ assignedFactories: [mfr._id] }), farCoord = await makeCoordinator({ assignedFactories: [outsider._id] })
  assert.equal((await as(master).post('/api/orders', orderPayload({ id: 'SOP-001', buyerId: buyer._id, mfrId: mfr._id }))).status, 201)
  assert.equal((await as(master).post('/api/orders', orderPayload({ id: 'OTH-001', buyerId: other._id, mfrId: outsider._id }))).status, 201)
  return { master, buyer, other, mfr, outsider, coord, farCoord }
}

describe("a customer's SOP", () => {
  test('Tradio saves it with its words; the factory, its coordinator and the customer open it; others cannot', async () => {
    const { master, buyer, other, mfr, outsider, coord, farCoord } = await arrange()
    assert.deepEqual((await as(master).get(`/api/sops?buyerId=${buyer._id}`)).body.exists, false)
    assert.equal((await as(mfr).post(`/api/sops/${buyer._id}`, { name: 'SOP', dataUrl: PDF })).status, 403, 'only Tradio saves it')
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { name: 'SOP', dataUrl: 'data:image/png;base64,AAAA' })).status, 400)
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { name: ' ', dataUrl: PDF })).status, 400)

    const saved = await as(master).post(`/api/sops/${buyer._id}`, { name: 'Manufacturer SOP v6', fileName: 'sop.pdf', dataUrl: PDF, text: 'Stage 4 - PP Sample\n2 PP samples in bulk fabric' })
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.deepEqual([saved.body.exists, saved.body.name, saved.body.hasText], [true, 'Manufacturer SOP v6', true])

    for (const who of [master, mfr, coord, buyer]) {
      const byOrder = await as(who).get('/api/sops?orderId=SOP-001')
      assert.equal(byOrder.status, 200); assert.equal(byOrder.body.exists, true)
      assert.equal((await as(who).get('/api/sops/file?orderId=SOP-001')).body.dataUrl, PDF)
    }
    assert.equal((await as(buyer).get(`/api/sops/file?buyerId=${buyer._id}`)).body.dataUrl, PDF)
    assert.equal((await as(buyer).get(`/api/sops/text?buyerId=${buyer._id}`)).status, 403, 'the words are for Kriyaa, which a customer is not offered')
    assert.equal((await as(buyer).post(`/api/sops/${buyer._id}`, { name: 'Mine', dataUrl: PDF })).status, 403, 'a customer does not save or replace it')
    for (const who of [other, outsider, farCoord]) {
      assert.equal((await as(who).get('/api/sops?orderId=SOP-001')).status, 403)
      assert.equal((await as(who).get(`/api/sops/file?buyerId=${buyer._id}`)).status, 403)
      assert.equal((await as(who).get(`/api/sops/text?buyerId=${buyer._id}`)).status, 403)
    }
    // Another customer cannot reach this one's SOP through its own style either.
    assert.equal((await as(other).get('/api/sops/file?orderId=SOP-001')).status, 403)
    const words = await as(mfr).get('/api/sops/text?orderId=SOP-001')
    assert.equal(words.status, 200); assert.match(words.body.text, /2 PP samples/)
    assert.equal((await as(coord).get('/api/sops/text?orderId=SOP-001')).status, 403, 'the words are for Kriyaa, which a coordinator does not have')
  })

  test('saving again replaces it, and a PDF sent without words is read once', async () => {
    const { master, buyer } = await arrange()
    setSopReader(async buf => `read ${buf.length} bytes: Stage 9 - Inspection`)
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { name: 'First', dataUrl: PDF })).status, 200)
    assert.match((await as(master).get(`/api/sops/text?buyerId=${buyer._id}`)).body.text, /Stage 9 - Inspection/)
    setSopReader(async () => { throw new Error('no AI') })
    const again = await as(master).post(`/api/sops/${buyer._id}`, { name: 'Second', dataUrl: PDF })
    assert.deepEqual([again.status, again.body.name, again.body.hasText], [200, 'Second', false], 'the file is kept even when it cannot be read')
    assert.equal(await CustomerSop.countDocuments({}), 1)
    assert.equal((await as(master).get(`/api/sops/text?buyerId=${buyer._id}`)).status, 404)
  })

  test('a Hindi copy opens beside the English one, and goes when the English is replaced', async () => {
    const { master, buyer, mfr, coord } = await arrange()
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { lang: 'hi', dataUrl: HINDI_PDF })).status, 400, 'the English SOP comes first')
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { name: 'SOP v7', dataUrl: PDF, text: 'Stage 4' })).status, 200)
    assert.equal((await as(mfr).post(`/api/sops/${buyer._id}`, { lang: 'hi', dataUrl: HINDI_PDF })).status, 403, 'only Tradio saves it')
    const hi = await as(master).post(`/api/sops/${buyer._id}`, { lang: 'hi', fileName: 'sop-hindi.pdf', dataUrl: HINDI_PDF })
    assert.deepEqual([hi.status, hi.body.name, hi.body.hasHindi], [200, 'SOP v7', true], JSON.stringify(hi.body))

    for (const who of [master, mfr, coord, buyer]) {
      assert.equal((await as(who).get('/api/sops?orderId=SOP-001')).body.hasHindi, true)
      assert.equal((await as(who).get('/api/sops/file?orderId=SOP-001&lang=hi')).body.dataUrl, HINDI_PDF)
      assert.equal((await as(who).get('/api/sops/file?orderId=SOP-001')).body.dataUrl, PDF, 'English unless Hindi is asked for')
    }
    const again = await as(master).post(`/api/sops/${buyer._id}`, { name: 'SOP v8', dataUrl: PDF, text: 'Stage 4' })
    assert.deepEqual([again.body.hasHindi, again.body.hindiRemoved], [false, true])
    assert.equal(await CustomerSopHindi.countDocuments({}), 0)
    assert.equal((await as(mfr).get('/api/sops/file?orderId=SOP-001&lang=hi')).status, 404)
  })

  test('Ask the SOP answers the factory and its coordinator from the words; never the customer or an outsider', async () => {
    const { master, buyer, mfr, outsider, coord, farCoord } = await arrange()
    const asked = []
    setSopAnswerer(async q => { asked.push(q); return `answer in ${q.lang}` })
    assert.equal((await as(coord).post('/api/sops/ask', { orderId: 'SOP-001', question: 'How many PP samples?' })).status, 404, 'no SOP saved yet')
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { name: 'SOP', dataUrl: PDF, text: 'Stage 4 - PP Sample: 2 PP samples' })).status, 200)

    const r = await as(coord).post('/api/sops/ask', { orderId: 'SOP-001', question: 'कितने PP sample?', lang: 'hi' })
    assert.deepEqual([r.status, r.body.answer], [200, 'answer in hi'], JSON.stringify(r.body))
    assert.match(asked[0].text, /2 PP samples/)
    assert.equal(asked[0].question, 'कितने PP sample?')
    assert.equal((await as(mfr).post('/api/sops/ask', { orderId: 'SOP-001', question: 'PP?', lang: 'xx' })).body.answer, 'answer in en')
    assert.equal((await as(master).post('/api/sops/ask', { orderId: 'SOP-001', question: 'PP?' })).status, 200)
    for (const who of [buyer, outsider, farCoord]) assert.equal((await as(who).post('/api/sops/ask', { orderId: 'SOP-001', question: 'PP?' })).status, 403)
    assert.equal((await as(coord).post('/api/sops/ask', { orderId: 'SOP-001', question: '  ' })).status, 400)
    assert.equal(plainAnswer('## Tag\n- **MOQ:** 1,000 पीस, __now__'), 'Tag\n- MOQ: 1,000 पीस, now')
    setSopAnswerer(async () => { throw new Error('down') })
    assert.equal((await as(coord).post('/api/sops/ask', { orderId: 'SOP-001', question: 'PP?' })).status, 502)
  })

  test('with a file driver (Stratus on Live) the PDFs leave the database, and a replaced file is removed', async () => {
    const kept = new Map()
    registerFileDriver('memory', {
      put: async (key, buffer) => { if (kept.has(key)) throw new Error('exists'); kept.set(key, buffer); return { bucket: 'b' } },
      get: async key => { if (!kept.has(key)) throw new Error('no such key'); return kept.get(key) },
      remove: async key => { kept.delete(key) },
    })
    process.env.FILE_STORE = 'memory'
    const { master, buyer, mfr } = await arrange()
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { name: 'SOP', dataUrl: PDF, text: 'Stage 4' })).status, 200)
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { lang: 'hi', dataUrl: HINDI_PDF })).status, 200)
    const en = await CustomerSop.findOne().lean(), hi = await CustomerSopHindi.findOne().lean()
    assert.equal(en.dataUrl, null); assert.equal(hi.dataUrl, null)
    assert.match(en.storage.key, new RegExp(`^sops/${buyer._id}/en-`)); assert.match(hi.storage.key, new RegExp(`^sops/${buyer._id}/hi-`))
    assert.equal(kept.size, 2)
    assert.equal((await as(mfr).get('/api/sops/file?orderId=SOP-001')).body.dataUrl, PDF)
    assert.equal((await as(buyer).get('/api/sops/file?orderId=SOP-001&lang=hi')).body.dataUrl, HINDI_PDF)

    // A new version: the old English file and the old Hindi copy both leave the bucket.
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { name: 'SOP v8', dataUrl: HINDI_PDF, text: 'Stage 4' })).status, 200)
    assert.deepEqual([...kept.keys()].length, 1)
    forgetSopFiles()
    assert.equal((await as(mfr).get('/api/sops/file?orderId=SOP-001')).body.dataUrl, HINDI_PDF)
  })

  test('an SOP kept in the database moves to the file store the first time it is opened, and still opens if that fails', async () => {
    const { master, buyer, mfr } = await arrange()
    assert.equal((await as(master).post(`/api/sops/${buyer._id}`, { name: 'SOP', dataUrl: PDF, text: 'Stage 4' })).status, 200)
    assert.equal((await CustomerSop.findOne().lean()).dataUrl, PDF, 'no driver: the database keeps it, as before')

    let fail = true
    const kept = new Map()
    registerFileDriver('memory', { put: async (key, buffer) => { if (fail) throw new Error('bucket away'); kept.set(key, buffer); return {} }, get: async key => kept.get(key), remove: async () => {} })
    process.env.FILE_STORE = 'memory'
    assert.equal((await as(mfr).get('/api/sops/file?orderId=SOP-001')).body.dataUrl, PDF, 'served even when the move fails')
    assert.equal((await CustomerSop.findOne().lean()).dataUrl, PDF)
    fail = false
    assert.equal((await as(mfr).get('/api/sops/file?orderId=SOP-001')).body.dataUrl, PDF)
    const moved = await CustomerSop.findOne().lean()
    assert.equal(moved.dataUrl, null); assert.ok(moved.storage?.key); assert.equal(kept.size, 1)
    forgetSopFiles()
    assert.equal((await as(buyer).get('/api/sops/file?orderId=SOP-001')).body.dataUrl, PDF, 'read back from the store')
  })

  test('an SOP saved before file types were recorded still opens as a PDF after it moves to the store', async () => {
    const { buyer, mfr } = await arrange()
    // As Live's records were: no mimeType, no storage, the PDF in the database.
    await CustomerSop.collection.insertOne({ buyerId: buyer._id, name: 'Old SOP', fileName: 'old.pdf', dataUrl: PDF, text: 'Stage 4', createdAt: new Date(), updatedAt: new Date() })
    await CustomerSopHindi.collection.insertOne({ buyerId: buyer._id, fileName: 'old-hi.pdf', dataUrl: HINDI_PDF, createdAt: new Date(), updatedAt: new Date() })
    const kept = new Map()
    registerFileDriver('memory', { put: async (key, buffer) => { kept.set(key, buffer); return {} }, get: async key => kept.get(key), remove: async () => {} })
    process.env.FILE_STORE = 'memory'
    for (let i = 0; i < 3; i++) {
      forgetSopFiles()
      assert.equal((await as(mfr).get('/api/sops/file?orderId=SOP-001')).body.dataUrl, PDF, `English, read ${i + 1}`)
      assert.equal((await as(mfr).get('/api/sops/file?orderId=SOP-001&lang=hi')).body.dataUrl, HINDI_PDF, `Hindi, read ${i + 1}`)
    }
    assert.equal(kept.size, 2)
    assert.equal((await CustomerSop.findOne().lean()).mimeType, 'application/pdf')
  })

  test('Kriyaa is offered the SOP for Tradio and a factory, never a customer; the coordinator gate lets the file through', async () => {
    const has = role => toolsFor({ role }).some(t => t.name === 'get_customer_sop')
    assert.deepEqual([has('admin'), has('manufacturer'), has('buyer')], [true, true, false])
    assert.equal(coordinatorMay('GET', '/api/sops?orderId=X'), true)
    assert.equal(coordinatorMay('GET', '/api/sops/file?orderId=X'), true)
    assert.equal(coordinatorMay('GET', '/api/sops/text?orderId=X'), false)
    assert.equal(coordinatorMay('POST', '/api/sops/ask'), true)
    assert.equal(coordinatorMay('POST', '/api/sops/abc'), false)
  })
})

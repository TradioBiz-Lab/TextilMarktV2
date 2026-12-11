// A customer's blank test forms: Tradio adds and removes them; whoever may see the customer's SOP may list and download them.

import test, { before, after, beforeEach, describe } from 'node:test'
import assert from 'node:assert/strict'

import { startTestDb, stopTestDb, clearDb } from './helpers/db.js'
import { startServer, stopServer, as } from './helpers/client.js'
import { makeMaster, makeBuyer, makeMfr, makeCoordinator, orderPayload } from './helpers/factories.js'
import { coordinatorMay } from '../src/lib/coordinator.js'
import { AuditLog } from '../src/models/AuditLog.js'

before(async () => { await startTestDb(); await startServer() })
after(async () => { await stopServer(); await stopTestDb() })
beforeEach(async () => { await clearDb() })

const XLSX = `data:application/octet-stream;base64,${Buffer.from('PK fake workbook').toString('base64')}`

async function arrange() {
  const master = await makeMaster(), buyer = await makeBuyer(), other = await makeBuyer()
  const mfr = await makeMfr(), outsider = await makeMfr()
  const coord = await makeCoordinator({ assignedFactories: [mfr._id] }), farCoord = await makeCoordinator({ assignedFactories: [outsider._id] })
  assert.equal((await as(master).post('/api/orders', orderPayload({ id: 'TF-001', buyerId: buyer._id, mfrId: mfr._id }))).status, 201)
  assert.equal((await as(master).post('/api/orders', orderPayload({ id: 'TF-OTH-001', buyerId: other._id, mfrId: outsider._id }))).status, 201)
  return { master, buyer, other, mfr, outsider, coord, farCoord }
}

describe("a customer's blank test forms", () => {
  test('Tradio adds one; the factory, its coordinator and the customer list and download it; others cannot', async () => {
    const { master, buyer, other, mfr, outsider, coord, farCoord } = await arrange()
    const body = { buyerId: String(buyer._id), fileName: 'Test Requisition Form - New Vendor.xlsx', dataUrl: XLSX }
    assert.equal((await as(mfr).post('/api/test-forms', body)).status, 403, 'only Tradio adds them')
    assert.equal((await as(buyer).post('/api/test-forms', body)).status, 403)
    assert.equal((await as(master).post('/api/test-forms', { ...body, fileName: 'evil.html' })).status, 400, 'Excel, Word or PDF only')
    assert.equal((await as(master).post('/api/test-forms', { ...body, buyerId: String(mfr._id) })).status, 404, 'a customer only')

    const added = await as(master).post('/api/test-forms', body)
    assert.equal(added.status, 200, JSON.stringify(added.body))
    assert.equal(added.body.name, 'Test Requisition Form - New Vendor', 'named from the file when no name is given')
    assert.equal(added.body.mimeType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'the type comes from the file name')
    assert.ok(await AuditLog.exists({ action: 'Test Form Added' }))

    for (const who of [master, mfr, coord, buyer]) {
      const list = await as(who).get('/api/test-forms?orderId=TF-001')
      assert.equal(list.status, 200); assert.deepEqual(list.body.forms.map(f => f.fileName), ['Test Requisition Form - New Vendor.xlsx'])
      assert.equal(list.body.forms[0].dataUrl, undefined, 'the list carries no files')
      const file = await as(who).get(`/api/test-forms/${added.body.id}/file`)
      assert.equal(file.status, 200); assert.match(file.body.dataUrl, /^data:application\/vnd\.openxmlformats/)
    }
    for (const who of [other, outsider, farCoord]) {
      assert.equal((await as(who).get('/api/test-forms?orderId=TF-001')).status, 403)
      assert.equal((await as(who).get(`/api/test-forms/${added.body.id}/file`)).status, 403)
    }
    // Another customer's style lists only that customer's forms (none).
    assert.deepEqual((await as(other).get('/api/test-forms?orderId=TF-OTH-001')).body.forms, [])
  })

  test('only Tradio removes one', async () => {
    const { master, buyer, mfr } = await arrange()
    const added = await as(master).post('/api/test-forms', { buyerId: String(buyer._id), name: 'FPT form', fileName: 'fpt.pdf', dataUrl: XLSX })
    assert.equal((await as(mfr).post(`/api/test-forms/${added.body.id}/delete`)).status, 403)
    assert.equal((await as(master).post(`/api/test-forms/${added.body.id}/delete`)).status, 200)
    assert.deepEqual((await as(master).get(`/api/test-forms?buyerId=${buyer._id}`)).body.forms, [])
    assert.ok(await AuditLog.exists({ action: 'Test Form Removed' }))
  })

  test('a coordinator may list and download them, and nothing more', () => {
    assert.equal(coordinatorMay('GET', '/api/test-forms'), true)
    assert.equal(coordinatorMay('GET', '/api/test-forms/0123456789abcdef01234567/file'), true)
    assert.equal(coordinatorMay('POST', '/api/test-forms'), false)
    assert.equal(coordinatorMay('POST', '/api/test-forms/0123456789abcdef01234567/delete'), false)
  })
})

// A customer has two saved plans at most: its production plan, and a shorter replen plan for a style that is ordered
// again. A replen takes the replen plan; until one is saved it falls back to the production plan.

import test, { before, after, beforeEach, describe } from 'node:test'
import assert from 'node:assert/strict'

import { startTestDb, stopTestDb, clearDb } from './helpers/db.js'
import { startServer, stopServer, as } from './helpers/client.js'
import { makeMaster, makeBuyer, makeMfr, orderPayload } from './helpers/factories.js'
import { Order } from '../src/models/Order.js'
import { PlanTemplate } from '../src/models/PlanTemplate.js'

before(async () => { await startTestDb(); await startServer(); await PlanTemplate.init() })
after(async () => { await stopServer(); await stopTestDb() })
beforeEach(clearDb)

const FULL = ['Fit Sample', 'Lab Dip', 'Fabric in house', 'Stitching']
const SHORT = ['Fabric in house', 'Stitching']
const dates = n => ({ stageStartDates: Array.from({ length: n }, (_, i) => `2026-10-${String(1 + i * 5).padStart(2, '0')}`), stageEtas: Array.from({ length: n }, (_, i) => `2026-10-${String(5 + i * 5).padStart(2, '0')}`) })
const names = async id => (await Order.findById(id).lean()).assignments[0].stages.filter(s => !s.isDelivery).map(s => s.name)

async function arrange() {
  const master = await makeMaster(), buyer = await makeBuyer(), mfr = await makeMfr()
  const make = (id, stageNames) => as(master).post('/api/orders', orderPayload({ id, buyerId: buyer._id, mfrId: mfr._id, stageNames, ...dates(stageNames.length) }))
  assert.equal((await make('FIRST-001', FULL)).status, 201)
  assert.equal((await make('AGAIN-001', SHORT)).status, 201)   // a replen, planned by hand with the short steps
  assert.equal((await make('AGAIN-002', ['Typed by hand'])).status, 201)   // another replen, to be given a plan
  await Order.updateMany({ _id: { $in: ['AGAIN-001', 'AGAIN-002'] } }, { $set: { replenOf: 'FIRST-001' } })
  const save = from => as(master).post(`/api/plan-templates/${buyer._id}`, { fromOrderId: from, fromMfrId: String(mfr._id) })
  const use = id => as(master).post(`/api/orders/${id}/assignments/${mfr._id}/stages/start-plan`, { from: 'template', startDate: '2027-01-10', replace: true })
  return { master, buyer, mfr, save, use }
}

describe("a customer's production plan and replen plan", () => {
  test('the plan of a replen is saved as the replen plan and leaves the production plan alone', async () => {
    const { master, buyer, save } = await arrange()
    const prod = await save('FIRST-001'); const rep = await save('AGAIN-001')
    assert.deepEqual([prod.body.kind, prod.body.stepCount, rep.body.kind, rep.body.stepCount], ['production', 4, 'replen', 2])
    assert.equal(await PlanTemplate.countDocuments({ buyerId: buyer._id }), 2)
    const get = q => as(master).get(`/api/plan-templates/${buyer._id}${q}`)
    assert.deepEqual((await get('')).body.steps.map(s => s.name), FULL)
    assert.deepEqual((await get('?kind=replen')).body.steps.map(s => s.name), SHORT)
    assert.deepEqual((await get('?orderId=AGAIN-002')).body.steps.map(s => s.name), SHORT, 'a replen is offered the replen plan')
    assert.deepEqual((await get('?orderId=FIRST-001')).body.steps.map(s => s.name), FULL)
    // Saving again replaces only its own kind.
    await Order.updateOne({ _id: 'AGAIN-001' }, { $set: { 'assignments.0.stages.0.name': 'Greige fabric' } })
    assert.equal((await save('AGAIN-001')).body.steps[0].name, 'Greige fabric')
    assert.deepEqual([await PlanTemplate.countDocuments({ buyerId: buyer._id }), (await get('')).body.stepCount], [2, 4])
  })

  test('a replen run is given the replen plan; any other style the production plan', async () => {
    const { save, use } = await arrange()
    await save('FIRST-001'); await save('AGAIN-001')
    assert.equal((await use('AGAIN-002')).status, 200)
    assert.deepEqual(await names('AGAIN-002'), SHORT)
    assert.equal((await use('FIRST-001')).status, 200)
    assert.deepEqual(await names('FIRST-001'), FULL)
  })

  test('with no replen plan saved a replen falls back to the production plan, and the answer says so', async () => {
    const { master, buyer, save, use } = await arrange()
    await save('FIRST-001')
    const offered = (await as(master).get(`/api/plan-templates/${buyer._id}?orderId=AGAIN-002`)).body
    assert.deepEqual([offered.exists, offered.kind, offered.wanted, offered.stepCount], [true, 'production', 'replen', 4])
    assert.equal((await use('AGAIN-002')).status, 200)
    assert.deepEqual(await names('AGAIN-002'), FULL)
  })

  test('a plan saved before there were two kinds is the production plan', async () => {
    const { master, buyer, save } = await arrange()
    await PlanTemplate.collection.insertOne({ buyerId: buyer._id, steps: [{ name: 'Old step', kind: 'quantity', startOffset: 0, endOffset: 2 }], createdAt: new Date(), updatedAt: new Date() })
    assert.deepEqual((await as(master).get(`/api/plan-templates/${buyer._id}`)).body.steps.map(s => s.name), ['Old step'])
    assert.equal((await save('FIRST-001')).body.stepCount, 4)
    assert.equal(await PlanTemplate.countDocuments({ buyerId: buyer._id }), 1, 'the old record is replaced, not doubled')
  })
})

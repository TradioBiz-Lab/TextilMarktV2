// A replen can come with a colour name the style did not have. Tradio says once which it is: the same colour renamed
// (the style takes the newest name everywhere), or a new colour (its lab dip steps are added to the run's plan).

import test, { before, after, beforeEach, describe } from 'node:test'
import assert from 'node:assert/strict'

import { startTestDb, stopTestDb, clearDb } from './helpers/db.js'
import { startServer, stopServer, as } from './helpers/client.js'
import { makeMaster, makeBuyer, makeMfr, orderPayload } from './helpers/factories.js'
import { Order } from '../src/models/Order.js'

before(async () => { await startTestDb(); await startServer() })
after(async () => { await stopServer(); await stopTestDb() })
beforeEach(clearDb)

async function arrange() {
  const master = await makeMaster(), buyer = await makeBuyer(), mfr = await makeMfr()
  const make = (id, colourways) => as(master).post('/api/orders', { ...orderPayload({ id, buyerId: buyer._id, mfrId: mfr._id, stageNames: ['Dyeing', 'Stitching'] }), colourways })
  assert.equal((await make('FIRST-001', ['Olivine', 'Peacoat'])).status, 201)
  assert.equal((await make('AGAIN-001', ['Olive Pop', 'Rust'])).status, 201)
  await Order.updateOne({ _id: 'AGAIN-001' }, { $set: { replenOf: 'FIRST-001' } })
  await as(master).post('/api/orders/FIRST-001/size-breakup', { sizes: ['S', 'M'], rows: [{ colour: 'Olivine', qty: [10, 20] }, { colour: 'Peacoat', qty: [5, 5] }] })
  await Order.updateOne({ _id: 'FIRST-001' }, { $set: { photos: [{ image: 'https://example.com/a.jpg', colourway: 'Olivine' }], 'assignments.0.stages.0.items': [{ name: 'Lab dip', colourway: 'Olivine' }] } })
  const resolve = body => as(master).post('/api/orders/AGAIN-001/colours/resolve', body)
  return { master, buyer, mfr, resolve }
}

describe('a colour name the style did not have', () => {
  test('the same colour renamed: every other run takes the newest name, wherever the colour is used', async () => {
    const { resolve } = await arrange()
    const r = await resolve({ colour: 'Olive Pop', sameAs: 'olivine' })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.deepEqual(r.body.colourways.map(c => [c.name, c.origin]), [['Olive Pop', 'carried'], ['Rust', '']])
    const first = await Order.findById('FIRST-001').lean()
    assert.deepEqual(first.colourways.map(c => c.name), ['Olive Pop', 'Peacoat'])
    assert.deepEqual(first.sizeBreakup.rows.map(x => x.colour), ['Olive Pop', 'Peacoat'])
    assert.equal(first.photos[0].colourway, 'Olive Pop')
    assert.equal(first.assignments[0].stages[0].items[0].colourway, 'Olive Pop')
  })

  test('a new colour: the run gains its two lab dip steps at the top, once', async () => {
    const { resolve, mfr, buyer } = await arrange()
    const r = await resolve({ colour: 'Rust', isNew: true })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    const names = async () => (await Order.findById('AGAIN-001').lean()).assignments[0].stages.map(s => s.name)
    assert.deepEqual((await names()).slice(0, 4), ['Lab Dip Shared - Rust', 'Lab Dip Approval - Rust', 'Dyeing', 'Stitching'])
    const again = await Order.findById('AGAIN-001').lean()
    assert.deepEqual([String(again.assignments[0].stages[0].responsibleId), String(again.assignments[0].stages[1].responsibleId)], [String(mfr._id), String(buyer._id)])
    assert.equal(again.colourways.find(c => c.name === 'Rust').origin, 'new')
    assert.equal((await resolve({ colour: 'Rust', isNew: true })).status, 200)
    assert.equal((await names()).filter(n => n.startsWith('Lab Dip')).length, 2, 'not added twice')
    assert.deepEqual((await Order.findById('FIRST-001').lean()).colourways.map(c => c.name), ['Olivine', 'Peacoat'], 'the other run is left alone')
  })

  test('what is refused', async () => {
    const { resolve, buyer, mfr } = await arrange()
    assert.equal((await resolve({ colour: 'Teal', isNew: true })).status, 400, 'not a colour of this run')
    assert.equal((await resolve({ colour: 'Olive Pop', sameAs: 'Mustard' })).status, 400, 'no run has that colour')
    assert.equal((await resolve({ colour: 'Olive Pop' })).status, 400, 'neither answer given')
    for (const who of [buyer, mfr]) assert.equal((await as(who).post('/api/orders/AGAIN-001/colours/resolve', { colour: 'Rust', isNew: true })).status, 403)
  })
})

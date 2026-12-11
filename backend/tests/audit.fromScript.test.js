// A change Tradio made by a one-off script is kept in the audit log but not listed on the Audit Log page.

import test, { before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { startTestDb, stopTestDb, clearDb } from './helpers/db.js'
import { startServer, stopServer, as } from './helpers/client.js'
import { makeMaster } from './helpers/factories.js'
import { AuditLog } from '../src/models/AuditLog.js'

before(async () => { await startTestDb(); await startServer() })
after(async () => { await stopServer(); await stopTestDb() })
beforeEach(clearDb)

test('entries written by a script stay in the database but are not listed', async () => {
  const master = await makeMaster()
  await AuditLog.create({ byUser: master._id, action: 'Stage Updated', detail: 'shown' })
  await AuditLog.create({ byUser: master._id, action: 'Stage Dates Updated', detail: 'by script', fromScript: true })
  const res = await as(master).get('/api/audit')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.items.map(i => i.detail), ['shown'])
  assert.equal(res.body.total, 1, 'the count leaves them out too, so Load older stops at the right place')
  assert.equal(await AuditLog.countDocuments(), 2, 'both are kept')
})

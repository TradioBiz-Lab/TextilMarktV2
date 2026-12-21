// QC booking: Tradio's admins book a final inspection; the app fills the customer's form and writes an .eml draft.

import test, { before, after, beforeEach, describe } from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'

import { startTestDb, stopTestDb, clearDb } from './helpers/db.js'
import { startServer, stopServer, as } from './helpers/client.js'
import { makeMaster, makeBuyer, makeMfr, makeCoordinator, orderPayload } from './helpers/factories.js'
import { Order } from '../src/models/Order.js'
import { Document } from '../src/models/Document.js'
import { AuditLog } from '../src/models/AuditLog.js'
import { Manufacturer } from '../src/models/Manufacturer.js'
import { QcBookingContacts } from '../src/models/QcBooking.js'
import {
  approvalFromPlan, bkStatusFromPlan, shortStyle, reportKind, composeDraft, buildEml, cleanEmails, slotText, validDate, validTime,
} from '../src/lib/qcBooking.js'

before(async () => { await startTestDb(); await startServer() })
after(async () => { await stopServer(); await stopTestDb() })
beforeEach(async () => { await clearDb() })

const STEPS = ['PP Sample Approval', 'FPT Approval', 'GPT Approval', 'Trim Card', 'Finishing']

async function arrange() {
  const master = await makeMaster(), buyer = await makeBuyer({ company: 'Cocoblu Retail' }), other = await makeBuyer()
  const mfr = await makeMfr(), coord = await makeCoordinator({ assignedFactories: [mfr._id] })
  await Manufacturer.create({ name: 'HCR Enterprises', type: 'garment_manufacturer', status: 'live', linkedUserId: mfr._id, address: 'E-2287, RIICO Industrial Area, Jaipur - 303905', city: 'Jaipur' }).catch(() => {})
  for (const [id, styleNumber, product] of [['QC-001', 'FYLAW26WS-4705', "Men's Casual Trousers"], ['QC-002', 'FYLAW26WS-4707', "Men's Casual Shirts"]]) {
    const r = await as(master).post('/api/orders', orderPayload({ id, buyerId: buyer._id, mfrId: mfr._id, stageNames: STEPS, product, styleNumber, totalQty: 456 }))
    assert.equal(r.status, 201, JSON.stringify(r.body))
  }
  assert.equal((await as(master).post('/api/orders', orderPayload({ id: 'QC-OTH-001', buyerId: other._id, mfrId: mfr._id }))).status, 201)
  // PP approved on 4705; an FPT report filed; a locked measurement sheet and a Final QC measurement.
  await Order.updateOne({ _id: 'QC-001' }, { $set: { 'assignments.0.stages.0.status': 'done', 'assignments.0.stages.0.unitsDone': 456 } })
  await Order.updateOne({ _id: 'QC-001' }, { $set: { sizeBreakup: { sizes: ['28', '30'], rows: [{ colour: 'Camel', qty: [200, 256] }] } } })
  const base = { orderId: 'QC-001', uploadedBy: master._id, dataUrl: 'data:application/pdf;base64,AAAA' }
  await Document.create({ ...base, type: 'test_report', name: 'FPT report 4705' })
  await Document.create({ ...base, type: 'measurements', name: 'Spec 4705', measurementLabel: 'pp_approval', locked: true })
  await Document.create({ ...base, type: 'measurements', name: 'Final QC 4705', measurementLabel: 'final_qc' })
  return { master, buyer, other, mfr, coord }
}

const book = (who, extra = {}) => as(who).post('/api/qc-bookings', {
  lines: [{ orderId: 'QC-001', mfrId: extra.mfrId, offeredQty: 450, ppSample: 'Approved', fpt: 'Approved', gpt: 'Approved', trimCard: 'NA', bkStatus: 'Finishing', remarks: '' }],
  slotDate: '2026-12-28', slotTime: '11:00', to: 'k.ram@cocoblu.in', cc: ['qa2@cocoblu.in', 'factory@hcr.test'], ...extra,
})

describe('QC booking', () => {
  test('prefill reads the form lines and what is on file from the styles', async () => {
    const { master, mfr } = await arrange()
    const r = await as(master).get('/api/qc-bookings/prefill?orderIds=QC-001,QC-002')
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(r.body.customer, 'Cocoblu Retail')
    const [a, b] = r.body.lines
    assert.equal(a.factoryName, 'HCR Enterprises', 'the factory name from the Partner Directory')
    assert.match(a.factoryAddress, /RIICO/)
    assert.equal(a.styleNumber, 'FYLAW26WS-4705'); assert.equal(a.orderQty, 456); assert.equal(a.mfrId, String(mfr._id))
    assert.equal(a.ppSample, 'Approved'); assert.equal(a.fpt, 'Submitted', 'a report on file, step still open'); assert.equal(a.gpt, 'Pending')
    assert.equal(a.bkStatus, 'FPT Approval', 'the first open step')
    assert.equal(b.ppSample, 'Pending')
    assert.equal(a.factoryEmail, undefined, 'factory addresses come separately')
    assert.deepEqual(r.body.factoryCc, [mfr.email])
    const s = r.body.styles.find(x => x.orderId === 'QC-001')
    assert.equal(s.ready.lockedMeasurement.name, 'Spec 4705'); assert.equal(s.ready.sizeBreakup, true)
    assert.equal(s.ready.finalQc, 1); assert.equal(s.ready.fpt, 1); assert.equal(s.ready.gpt, 0)
    assert.equal(r.body.styles.find(x => x.orderId === 'QC-002').ready.lockedMeasurement, null)
  })

  test('one customer per booking', async () => {
    const { master } = await arrange()
    assert.equal((await as(master).get('/api/qc-bookings/prefill?orderIds=QC-001,QC-OTH-001')).status, 400)
    assert.equal((await as(master).get('/api/qc-bookings/prefill?orderIds=NOPE')).status, 404)
  })

  test('only Tradio admins may use it', async () => {
    const { buyer, mfr, coord } = await arrange()
    for (const who of [buyer, mfr, coord]) {
      assert.equal((await as(who).get('/api/qc-bookings')).status, 403)
      assert.equal((await as(who).get('/api/qc-bookings/prefill?orderIds=QC-001')).status, 403)
      assert.equal((await book(who, { mfrId: String(mfr._id) })).status, 403)
    }
  })

  test('booking saves, remembers the customer list, and gives the filled form and an .eml draft', async () => {
    const { master, buyer, mfr } = await arrange()
    await mfr.constructor.updateOne({ _id: mfr._id }, { email: 'factory@hcr.test' })
    const r = await book(master, { mfrId: String(mfr._id), note: 'Goods are packed.' })
    assert.equal(r.status, 201, JSON.stringify(r.body))
    assert.equal(r.body.subject, 'Style No 4705 FI Booking_Tradio')
    assert.match(r.body.body, /slot on Monday, 28 Dec 2026 at 11:00 AM/)
    assert.match(r.body.body, /Goods are packed\./)
    assert.match(r.body.body, /HCR Enterprises\nE-2287/)
    assert.equal(r.body.lines[0].factoryName, 'HCR Enterprises', 'facts are read on the server')
    assert.equal(r.body.lines[0].offeredQty, 450)
    assert.ok(await AuditLog.exists({ action: 'QC Booking Made' }))

    const saved = await QcBookingContacts.findOne({ buyerId: buyer._id }).lean()
    assert.deepEqual(saved.to, ['k.ram@cocoblu.in'])
    assert.deepEqual(saved.cc, ['qa2@cocoblu.in'], 'the factory address is not kept on the customer list')
    const pre = await as(master).get('/api/qc-bookings/prefill?orderIds=QC-001')
    assert.deepEqual(pre.body.to, ['k.ram@cocoblu.in'])

    const list = await as(master).get('/api/qc-bookings')
    assert.equal(list.body.bookings.length, 1); assert.equal(list.body.bookings[0].customer, 'Cocoblu Retail')

    const files = await as(master).get(`/api/qc-bookings/${r.body.id}/files`)
    assert.equal(files.status, 200, JSON.stringify(files.body))
    assert.equal(files.body.form.name, 'NEO BRANDS Inspection Request Form_HCR_281226.xlsx')
    const xlsx = Buffer.from(files.body.form.dataUrl.split(',')[1], 'base64')
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xlsx)
    const ws = wb.worksheets[0]
    assert.equal(ws.getCell('A2').value, 'NEO BRANDS')
    assert.equal(ws.getImages().length, 1, "Cocoblu's own form keeps its logo")
    assert.equal(ws.getCell('D4').value, 'FYLAW26WS-4705')
    assert.equal(ws.getCell('F4').value, 456); assert.equal(ws.getCell('G4').value, 450)
    assert.equal(ws.getCell('I4').value, 'Approved'); assert.equal(ws.getCell('P4').value, '28/12/2026')
    assert.equal(ws.getCell('Q4').value, 'Finishing')
    assert.match(String(ws.getCell('B4').value), /^HCR Enterprises\nE-2287/)
    assert.equal(ws.getCell('D5').value, null, 'unused rows stay empty')

    const eml = Buffer.from(files.body.draft.dataUrl.split(',')[1], 'base64').toString('utf8')
    assert.match(eml, /^From: .*<.+@.+>\r\n/m)
    assert.match(eml, /^To: k\.ram@cocoblu\.in\r$/m)
    assert.match(eml, /^Cc: qa2@cocoblu\.in, factory@hcr\.test\r$/m)
    assert.match(eml, /^X-Unsent: 1\r$/m)
    assert.equal(files.body.draft.name, 'Style No 4705 FI Booking_Tradio.eml')
    assert.match(eml, /filename="NEO BRANDS Inspection Request Form_HCR_281226\.xlsx"/)

    const c = await as(master).post(`/api/qc-bookings/${r.body.id}/cancel`)
    assert.equal(c.status, 200); assert.equal(c.body.status, 'cancelled')
    assert.equal((await as(master).post(`/api/qc-bookings/${r.body.id}/cancel`)).status, 404)
  })

  test('a booking needs a date, a time, a To address and real lines', async () => {
    const { master, mfr } = await arrange()
    const mfrId = String(mfr._id)
    assert.equal((await book(master, { mfrId, slotDate: '2026-02-30' })).status, 400)
    assert.equal((await book(master, { mfrId, slotTime: '25:00' })).status, 400)
    assert.equal((await book(master, { mfrId, to: '' })).status, 400)
    assert.equal((await book(master, { mfrId, cc: 'not an email' })).status, 400)
    assert.equal((await book(master, { mfrId: '0123456789abcdef01234567' })).status, 400, 'a factory not on the style')
    const r = await as(master).post('/api/qc-bookings', { lines: [{ orderId: 'QC-001', mfrId, offeredQty: 'lots' }], slotDate: '2026-12-28', slotTime: '11:00', to: 'a@b.co' })
    assert.equal(r.status, 400)
  })

  test("another customer's form has its own name and no Cocoblu logo", async () => {
    const { master, mfr } = await arrange()
    const r = await as(master).post('/api/qc-bookings', { lines: [{ orderId: 'QC-OTH-001', mfrId: String(mfr._id) }], slotDate: '2026-12-28', slotTime: '09:30', to: 'qa@other.test' })
    assert.equal(r.status, 201, JSON.stringify(r.body))
    const files = await as(master).get(`/api/qc-bookings/${r.body.id}/files`)
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(files.body.form.dataUrl.split(',')[1], 'base64'))
    assert.notEqual(wb.worksheets[0].getCell('A2').value, 'NEO BRANDS')
    assert.equal(wb.worksheets[0].getImages().length, 0)
  })
})

describe('QC booking helpers', () => {
  test('plan steps read as the form words them', () => {
    const st = [{ name: 'PP Sample', status: 'done' }, { name: 'FPT', status: 'in_progress' }, { name: 'Delivery', isDelivery: true, status: 'not_started' }]
    assert.equal(approvalFromPlan(st, 'ppSample'), 'Approved')
    assert.equal(approvalFromPlan(st, 'fpt'), 'In progress')
    assert.equal(approvalFromPlan(st, 'gpt'), 'NA')
    assert.equal(approvalFromPlan(st, 'gpt', 1), 'Submitted')
    assert.equal(bkStatusFromPlan(st), 'FPT')
    assert.equal(bkStatusFromPlan([{ name: 'A', status: 'done' }, { name: 'Delivery', isDelivery: true }]), 'Ready')
  })

  test('names, dates and addresses', () => {
    assert.equal(shortStyle('FYLAW26WS-4705'), '4705')
    assert.equal(shortStyle('', 'QC-001'), 'QC-001')
    assert.equal(reportKind({ name: 'Lab report' }, 'GPT Approval'), 'gpt')
    assert.equal(reportKind({ name: 'Random' }), null)
    assert.equal(slotText('2026-10-19', '14:30'), 'Monday, 19 Oct 2026 at 2:30 PM')
    assert.equal(slotText('2026-10-19', '00:05'), 'Monday, 19 Oct 2026 at 12:05 AM')
    assert.ok(validDate('2026-12-31')); assert.ok(!validDate('2026-13-01'))
    assert.ok(validTime('09:00')); assert.ok(!validTime('9:00'))
    assert.deepEqual(cleanEmails('A@b.co; c@d.co, a@b.co'), ['a@b.co', 'c@d.co'])
    assert.equal(cleanEmails(['ok@x.co', 'bad']), null)
  })

  test('two styles at one factory read as the team writes them', () => {
    const lines = [
      { orderId: 'A', styleNumber: 'FYLAW26WS-4705', description: 'Corduroy Pant', factoryName: 'HCR', factoryAddress: 'Jaipur', factoryPhone: '637' },
      { orderId: 'B', styleNumber: 'FYLAW26WS-4707', description: 'Corduroy Shirt', factoryName: 'HCR', factoryAddress: 'Jaipur', factoryPhone: '637' },
    ]
    const d = composeDraft({ lines, slotDate: '2026-10-19', slotTime: '10:00', senderName: 'Ankit Bera' })
    assert.equal(d.subject, 'Style No 4705/4707 FI Booking_Tradio')
    assert.match(d.body, /style no: 4705\/4707 \(Corduroy Pant, Corduroy Shirt\)/)
    assert.match(d.body, /Factory Address:\nHCR\nJaipur\nMob: 637/)
    assert.match(d.body, /Ankit Bera,\nTradio\.$/)
  })

  test('the draft cannot gain headers from a typed value', () => {
    const eml = buildEml({ from: 'A <a@b.co>', to: ['x@y.co\r\nBcc: evil@z.co'], cc: [], subject: 'Hi\r\nBcc: evil@z.co', body: 'x', attachment: { name: 'f.xlsx', buffer: Buffer.from('x') } })
    assert.doesNotMatch(eml, /^Bcc:/m)
  })
})

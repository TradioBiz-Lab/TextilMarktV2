import { describe, test, expect } from 'vitest'
import { pickable, readiness, mergeLines, splitEmails, badEmails, tomorrowIST, slotLabel } from '../qcBooking.js'
import { capsFor } from '../caps.js'

const orders = [
  { id: 'CB-1', buyerId: 'b1', buyerCompany: 'Cocoblu', styleNumber: 'FYLAW26WS-4705', product: 'Trousers', phase: 'production', assignments: [{ status: 'Processing' }] },
  { id: 'CB-2', buyerId: 'b1', buyerCompany: 'Cocoblu', styleNumber: 'FYLAW26WS-4707', product: 'Shirts', phase: 'production', assignments: [{ status: 'Processing' }] },
  { id: 'CB-3', buyerId: 'b1', buyerCompany: 'Cocoblu', styleNumber: 'FYLAW26WD-4702', product: 'Dress', phase: 'production', assignments: [{ status: 'Delivered' }] },
  { id: 'FL-1', buyerId: 'b2', buyerCompany: 'Fitleasure', styleNumber: 'CORE-01', product: 'Leggings', phase: 'development', assignments: [] },
]

describe('QC booking picker', () => {
  test('finds a style by any of its names, every word', () => {
    expect(pickable(orders, { query: '4707' }).map(o => o.id)).toEqual(['CB-2'])
    expect(pickable(orders, { query: 'cocoblu trousers' }).map(o => o.id)).toEqual(['CB-1'])
  })
  test('once a style is picked, only that customer, and not twice', () => {
    expect(pickable(orders, { query: '', picked: ['CB-1'] }).map(o => o.id)).toEqual(['CB-2'])
    expect(pickable(orders, { query: 'leggings', picked: ['CB-1'] })).toEqual([])
  })
  test('delivered styles only when searched for', () => {
    expect(pickable(orders).map(o => o.id)).not.toContain('CB-3')
    expect(pickable(orders, { query: '4702' }).map(o => o.id)).toEqual(['CB-3'])
  })
})

describe('QC booking helpers', () => {
  test('readiness chips', () => {
    const r = readiness({ lockedMeasurement: { id: 'x' }, sizeBreakup: false, finalQc: 2, fpt: 1, gpt: 0 })
    expect(r).toEqual([['Approved measurement', true], ['Size breakup', false], ['Final QC measured (2)', true], ['FPT report (1)', true], ['No GPT report', false]])
  })
  test('what was typed survives a fresh read; new lines come in fresh', () => {
    const fresh = [{ orderId: 'A', mfrId: 'm', offeredQty: 100, remarks: '' }, { orderId: 'B', mfrId: 'm', offeredQty: 50 }]
    const typed = [{ orderId: 'A', mfrId: 'm', offeredQty: '90', remarks: 'two cartons short' }]
    const out = mergeLines(fresh, typed)
    expect(out[0].offeredQty).toBe('90'); expect(out[0].remarks).toBe('two cartons short')
    expect(out[1].offeredQty).toBe(50)
  })
  test('email boxes', () => {
    expect(splitEmails('A@b.co, c@d.co; a@b.co')).toEqual(['a@b.co', 'c@d.co'])
    expect(badEmails('ok@x.co, nope')).toEqual(['nope'])
  })
  test('dates', () => {
    expect(tomorrowIST(new Date('2026-12-21T20:00:00Z'))).toBe('2026-12-23')   // already the 22nd in India
    expect(slotLabel('2026-12-28', '14:30')).toBe('Mon 28 Dec 2026, 2:30 PM')
  })
  test('only Tradio admins get the tab', () => {
    expect(capsFor({ role: 'admin', adminType: 'user' }).seeQcBooking).toBe(true)
    for (const role of ['buyer', 'manufacturer', 'coordinator']) expect(capsFor({ role }).seeQcBooking).toBe(false)
  })
})

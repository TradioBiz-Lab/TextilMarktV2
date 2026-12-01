import { describe, test, expect } from 'vitest'
import { styleIdOf, runsOf, runLabel, sizeRatios, stylesWithRuns } from '../runs.js'
import { buildSearchIndex, searchItems } from '../search.js'

const split = status => [{ status, stages: [] }]
const first = { id: 'CB-DRESS-001', product: 'A-Line Dress', styleNumber: '4702', phase: 'production', totalQty: 604, masterOrderId: 'MO-1', createdAt: '2026-07-21', assignments: split('Delivered'),
  sizeBreakup: { sizes: ['S', 'M', 'L'], rows: [{ colour: 'Olivine', qty: [34, 40, 26] }] } }
const again = { id: 'CB-DRESS-008', product: 'A-Line Dress', styleNumber: '4702', phase: 'production', totalQty: 356, masterOrderId: 'MO-2', createdAt: '2026-11-24', replenOf: 'CB-DRESS-001', assignments: split('Processing'),
  sizeBreakup: { sizes: ['S', 'M', 'L', 'XL'], rows: [{ colour: 'Olive Pop', qty: [35, 70, 50, 25] }] } }
const third = { id: 'CB-DRESS-011', product: 'A-Line Dress', styleNumber: '4702', phase: 'replen', masterOrderId: 'MO-2', createdAt: '2026-12-20', replenOf: 'CB-DRESS-008', assignments: [] }
const other = { id: 'CB-SHIRT-006', product: 'Corduroy Shirt', styleNumber: '4707', phase: 'production', totalQty: 400, createdAt: '2026-08-01', assignments: split('Processing') }
const all = [first, again, third, other]
const mos = [{ id: 'MO-1', orderName: "H1 & H2 '26" }, { id: 'MO-2', orderName: 'SS26 Replen Order' }]

describe('a style and its replens are one style with several runs', () => {
  test('a replen of a replen still belongs to the first order of the style', () => {
    const byId = Object.fromEntries(all.map(o => [o.id, o]))
    expect([first, again, third, other].map(o => styleIdOf(o, byId))).toEqual(['CB-DRESS-001', 'CB-DRESS-001', 'CB-DRESS-001', 'CB-SHIRT-006'])
    expect(styleIdOf({ id: 'X', replenOf: 'not-loaded' }, byId)).toBe('X')
  })
  test('the runs of a style, newest first, from any one of them', () => {
    for (const o of [first, again, third]) expect(runsOf(o, all).map(r => r.id)).toEqual(['CB-DRESS-011', 'CB-DRESS-008', 'CB-DRESS-001'])
    expect(runsOf(other, all).map(r => r.id)).toEqual(['CB-SHIRT-006'])
    expect(runsOf(null, all)).toEqual([])
  })
  test('a run reads as its master order, quantity and where it stands', () => {
    expect(runLabel(again, mos)).toBe('SS26 Replen Order · 356 pcs · Processing')
    expect(runLabel(first, mos)).toBe("H1 & H2 '26 · 604 pcs · Delivered")
    expect(runLabel(third, mos)).toBe('SS26 Replen Order · Pre-Production')
  })
  test('size ratios line up across runs even when a run has a size the other did not', () => {
    const r = sizeRatios(runsOf(again, all), mos)
    expect(r.sizes).toEqual(['S', 'M', 'L', 'XL'])
    expect(r.map(x => [x.id, x.bySize, x.total])).toEqual([['CB-DRESS-008', [35, 70, 50, 25], 180], ['CB-DRESS-001', [34, 40, 26, 0], 100]])
    expect(r[0].pct).toEqual([19, 39, 28, 14])
  })
  test('lists and the search show a style once, as its newest run', () => {
    expect(stylesWithRuns(all).map(g => [g.order.id, g.runs.length])).toEqual([['CB-DRESS-011', 3], ['CB-SHIRT-006', 1]])
    const idx = buildSearchIndex({ orders: all, masterOrders: mos })
    const hits = searchItems(idx, '4702').filter(i => i.kind === 'style')
    expect(hits.map(h => h.id)).toEqual(['CB-DRESS-011'])
    expect(hits[0].sub).toContain('3 runs')
    // An older run's own ID still finds the style.
    expect(searchItems(idx, 'CB-DRESS-001').filter(i => i.kind === 'style').map(h => h.id)).toEqual(['CB-DRESS-011'])
  })
})

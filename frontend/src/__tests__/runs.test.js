import { describe, test, expect } from 'vitest'
import { styleIdOf, runsOf, runLabel, currentRun, stylesWithRuns, carriedDocs, styleBomRun, unknownColours } from '../runs.js'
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
    // A replen whose first order is not loaded still names it, so two such replens are one style.
    expect(styleIdOf({ id: 'X', replenOf: 'not-loaded' }, byId)).toBe('not-loaded')
    expect(runsOf({ id: 'X', replenOf: 'gone' }, [{ id: 'X', replenOf: 'gone' }, { id: 'Y', replenOf: 'gone' }]).map(r => r.id).sort()).toEqual(['X', 'Y'])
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
  test('the current run is the newest one being made; with none, the newest of all', () => {
    // The December run is still in Pre-Production, so the November one in production is the current run.
    expect(currentRun(runsOf(first, all)).id).toBe('CB-DRESS-008')
    expect(currentRun([third, first]).id).toBe('CB-DRESS-011')
    expect(currentRun([first]).id).toBe('CB-DRESS-001')
    expect(currentRun([])).toBe(null)
  })
  test('lists and the search show a style once, as its current run', () => {
    expect(stylesWithRuns(all).map(g => [g.order.id, g.runs.length])).toEqual([['CB-DRESS-008', 3], ['CB-SHIRT-006', 1]])
    const idx = buildSearchIndex({ orders: all, masterOrders: mos })
    const hits = searchItems(idx, '4702').filter(i => i.kind === 'style')
    expect(hits.map(h => h.id)).toEqual(['CB-DRESS-008'])
    expect(hits[0].sub).toContain('3 runs')
    // An older run's own ID still finds the style.
    // Part of an older run's ID still finds the style; the whole of a run's own ID opens that run.
    expect(searchItems(idx, 'DRESS-001').filter(i => i.kind === 'style').map(h => h.id)).toEqual(['CB-DRESS-008'])
    expect(searchItems(idx, 'CB-DRESS-001').filter(i => i.kind === 'style').map(h => h.id)).toEqual(['CB-DRESS-001'])
    expect(searchItems(idx, 'cb-dress-011').filter(i => i.kind === 'style').map(h => h.id)).toEqual(['CB-DRESS-011'])
  })
  test('a run shows the style papers filed on its other runs, but not their step papers or measured garments', () => {
    const docs = [
      { id: 'd1', orderId: 'CB-DRESS-001', type: 'tech_pack', uploadedAt: '2026-07-22' },
      { id: 'd2', orderId: 'CB-DRESS-001', type: 'lab_dip', uploadedAt: '2026-08-01' },
      { id: 'd3', orderId: 'CB-DRESS-001', type: 'test_report', stageIndex: 4 },          // filed on a step of that run
      { id: 'd4', orderId: 'CB-DRESS-001', type: 'measurements', measurementSessionId: 'm1' },   // one garment measured
      { id: 'd5', orderId: 'CB-DRESS-001', type: 'PO' },                                  // that order's own paper
      { id: 'd6', orderId: 'CB-DRESS-001', type: 'tech_pack', isActive: false },
      { id: 'd7', orderId: 'CB-DRESS-008', type: 'measurements' },
      { id: 'd8', orderId: 'CB-SHIRT-006', type: 'tech_pack' },
    ]
    const runs = runsOf(again, all)
    expect(carriedDocs(again, runs, docs).map(d => [d.id, d.carriedFrom])).toEqual([['d2', 'CB-DRESS-001'], ['d1', 'CB-DRESS-001']])
    expect(carriedDocs(first, runs, docs).map(d => d.id)).toEqual(['d7'])
    expect(carriedDocs(other, runsOf(other, all), docs)).toEqual([])
  })
  test('a run with no bill of materials shows the newest one another run has', () => {
    const withBom = { ...first, bom: { items: [{ id: 'a', name: 'Main label' }] } }
    const runs = [third, again, withBom]
    expect(styleBomRun(again, runs).id).toBe('CB-DRESS-001')
    expect(styleBomRun(withBom, runs)).toBe(null)
    expect(styleBomRun(again, [third, again, first])).toBe(null)
  })
  test('a colour name the style did not have is asked about once, with what it may have been called', () => {
    const h2 = { id: 'A', colourways: [{ name: 'Olivine' }, { name: 'Hawaiian Sunset' }, { name: 'Peacoat' }] }
    const nov = { id: 'B', replenOf: 'A', colourways: [{ name: 'Olive Pop' }, { name: 'peacoat' }, { name: 'Rust', origin: 'new' }] }
    expect(unknownColours(nov, [nov, h2])).toEqual([{ name: 'Olive Pop', mayBe: ['Olivine', 'Hawaiian Sunset'] }])
    // Answered: nothing left to ask. A style ordered once is never asked.
    expect(unknownColours({ ...nov, colourways: [{ name: 'Olive Pop', origin: 'carried' }] }, [nov, h2])).toEqual([])
    expect(unknownColours(h2, [h2])).toEqual([])
    // The first order is never asked about a colour a later run dropped or renamed, and a run is not compared with later ones.
    expect(unknownColours(h2, [nov, h2])).toEqual([])
    const early = { id: 'B', replenOf: 'A', createdAt: '2026-09-01', colourways: [{ name: 'Olivine' }, { name: 'Teal' }] }
    const late = { id: 'C', replenOf: 'A', createdAt: '2026-11-01', colourways: [{ name: 'Mustard' }] }
    expect(unknownColours(early, [late, early, { ...h2, createdAt: '2026-07-01' }]).map(q => q.name)).toEqual(['Teal'])
  })
})

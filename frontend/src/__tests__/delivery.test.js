import { describe, test, expect, vi } from 'vitest'
import { deliveryStatus, productionMetrics, productionOrders, developmentOrders, replenOrders, preProductionOrders, phaseOf, isPreProduction, isPrePhase, PHASES } from '../constants.js'
import { rowCallout } from '../dashboardSummary.js'

const done = (name, over = {}) => ({ name, kind: 'milestone', status: 'done', unitsDone: 1, totalUnits: 1, ...over })
const open = name => ({ name, kind: 'quantity', status: 'not_started', unitsDone: 0, totalUnits: 453, eta: 'NA', baselineEta: 'NA' })
const order = { delivery: '2026-08-21T00:00:00.000Z' }

describe('deliveryStatus', () => {
  // The A-Line Smocked Pocket Dress: delivered on 6 Oct with one unrelated step never started.
  test('a done Delivery step means delivered, even with a step left open', () => {
    const asgn = { status: 'Delivered', stages: [open('Fit Sample'), done('Inspection'), done('Delivery', { isDelivery: true, actualEnd: '2026-10-06' })] }
    expect(deliveryStatus(order, asgn)).toMatchObject({ delivered: true, date: '2026-10-06', isActual: true })
  })

  // The Smocked Waist Top: promised 21 Aug, delivered 28 Aug. Show the real day, not the promise.
  test('shows the actual delivery day rather than the promised one', () => {
    const asgn = { status: 'Delivered', stages: [done('Inspection'), done('Delivery', { isDelivery: true, actualEnd: '2026-08-28' })] }
    expect(deliveryStatus(order, asgn).date).toBe('2026-08-28')
  })

  test('an open split shows the promised date', () => {
    const asgn = { status: 'Processing', stages: [done('Inspection'), { ...open('Delivery'), isDelivery: true }] }
    expect(deliveryStatus(order, asgn)).toMatchObject({ delivered: false, date: order.delivery, isActual: false })
  })

  test('plans without a Delivery step are delivered when every step is done', () => {
    expect(deliveryStatus(order, { stages: [done('A'), done('B')] }).delivered).toBe(true)
    expect(deliveryStatus(order, { stages: [done('A'), open('B')] }).delivered).toBe(false)
    expect(deliveryStatus(order, { stages: [] }).delivered).toBe(false)
  })
})

describe('delivered quantity', () => {
  const stages = [done('Delivery', { isDelivery: true, actualEnd: '2026-10-06' })]
  const rowFor = asgn => {
    const delivery = deliveryStatus(order, asgn)
    return { order, stages, live: [], blocked: [], late: [], working: [], upcoming: null, health: 'done', doneCount: 1, daysToDelivery: null, delivery }
  }

  test('reports the difference against the ordered quantity, negative when short', () => {
    expect(deliveryStatus(order, { qty: 453, deliveredQty: 430, stages })).toMatchObject({ ordered: 453, deliveredQty: 430, diff: -23 })
    expect(deliveryStatus(order, { qty: 453, deliveredQty: 460, stages }).diff).toBe(7)
    expect(deliveryStatus(order, { qty: 453, deliveredQty: 453, stages }).diff).toBe(0)
  })

  test('not recorded is null, and zero is a real value', () => {
    expect(deliveryStatus(order, { qty: 453, stages })).toMatchObject({ deliveredQty: null, diff: null })
    expect(deliveryStatus(order, { qty: 453, deliveredQty: 0, stages })).toMatchObject({ deliveredQty: 0, diff: -453 })
  })

  test('the summary says how short or over the delivery was', () => {
    expect(rowCallout(rowFor({ qty: 453, deliveredQty: 430, stages }))).toBe('Delivered on 6 Oct 2026, due 21 Aug 2026. 430 of 453 pcs delivered (23 short).')
    expect(rowCallout(rowFor({ qty: 453, deliveredQty: 460, stages }))).toBe('Delivered on 6 Oct 2026, due 21 Aug 2026. 460 of 453 pcs delivered (7 over).')
    expect(rowCallout(rowFor({ qty: 453, deliveredQty: 453, stages }))).toBe('Delivered on 6 Oct 2026, due 21 Aug 2026. Full quantity delivered (453 pcs).')
    expect(rowCallout(rowFor({ qty: 453, stages }))).toBe('Delivered on 6 Oct 2026, due 21 Aug 2026.')
  })
})

describe('rowCallout for a delivered split', () => {
  test('names the delivery day and any step left open', () => {
    const stages = [open('Fit Sample'), done('Delivery', { isDelivery: true, actualEnd: '2026-10-06' })]
    const text = rowCallout({ order, stages, live: [], blocked: [], late: [], working: [], upcoming: null, health: 'done', doneCount: 1, daysToDelivery: null, delivery: deliveryStatus(order, { stages }) })
    expect(text).toBe('Delivered on 6 Oct 2026, due 21 Aug 2026. 1 step left open in the plan.')
  })
})

describe('rowCallout for a delayed split', () => {
  const FIXED_TODAY = new Date('2026-10-20T06:00:00Z')
  const late = (over = {}) => ({ name: 'Stitching', kind: 'milestone', status: 'in_progress', unitsDone: 0, totalUnits: 1, startDate: '2026-10-01', baselineEta: '2026-10-12', eta: '2026-10-17', ...over })
  const deliveryStep = { name: 'Delivery', kind: 'milestone', status: 'not_started', isDelivery: true, baselineEta: '2026-10-21', eta: null }
  const row = (stages, delivery = '2026-10-21T00:00:00.000Z') => ({
    order: { delivery }, stages, live: [{ stage: stages[0], index: 0 }], blocked: [], late: [{ stage: stages[0], index: 0 }], working: [],
    upcoming: null, health: 'late', doneCount: 0, daysToDelivery: 1,
  })
  const at = fn => { vi.useFakeTimers(); vi.setSystemTime(FIXED_TODAY); try { return fn() } finally { vi.useRealTimers() } }

  test('gives the planned and revised dates of the late step', () => {
    at(() => expect(rowCallout(row([late(), deliveryStep]))).toMatch(/3 days behind at Stitching \(planned 12 Oct 2026, revised to 17 Oct 2026\)/))
  })

  test('an unrevised late step shows its due date', () => {
    at(() => expect(rowCallout(row([late({ eta: null, baselineEta: '2026-10-17' }), deliveryStep]))).toMatch(/behind at Stitching \(due 17 Oct 2026\)\. Delivery 21 Oct 2026 \(1d\) at risk\./))
  })

  test('states the new expected delivery date when the plan now runs past the promise', () => {
    const pushed = { ...deliveryStep, eta: '2026-10-28' }
    at(() => expect(rowCallout(row([late(), pushed]))).toMatch(/Now expected 28 Oct 2026, 7 days past the 21 Oct 2026 delivery date\./))
  })
})

describe('productionMetrics', () => {
  const fin = [{ isDelivery: true, kind: 'milestone', status: 'done' }]
  const wip = [{ isDelivery: true, kind: 'milestone', status: 'pending' }]
  const orders = [
    { id: 'A', assignments: [{ qty: 100, deliveredQty: 96, stages: fin }] },
    { id: 'B', assignments: [{ qty: 50, stages: fin }, { qty: 70, stages: wip }] },
    { id: 'C', assignments: [{ qty: 30, stages: wip }] },
    { id: 'D', totalQty: 40, assignments: [] },
  ]
  test('counts pieces and styles; a style waiting for its manufacturer is in production', () => {
    expect(productionMetrics(orders)).toEqual({ productsDelivered: 146, productsInProduction: 140, stylesDelivered: 1, stylesInProduction: 3, stylesOnHold: 0 })
  })

  test('a style wholly on hold is still in production, and counted as on hold too; one factory on hold is not', () => {
    const held = [...orders,
      { id: 'E', assignments: [{ qty: 10, status: 'On Hold', stages: wip }] },
      { id: 'F', assignments: [{ qty: 10, status: 'On Hold', stages: wip }, { qty: 10, status: 'Processing', stages: wip }] }]
    const m = productionMetrics(held)
    expect(m.stylesInProduction).toBe(5)
    expect(m.stylesOnHold).toBe(1)
  })
})

describe('phase', () => {
  test('styles in sampling are kept out of production numbers; old styles are production', () => {
    const fin = [{ isDelivery: true, kind: 'milestone', status: 'done' }]
    const orders = [
      { id: 'A', assignments: [{ qty: 10, stages: fin }] },
      { id: 'B', phase: 'development', assignments: [{ qty: 99, stages: fin }] },
    ]
    expect(productionOrders(orders).map(o => o.id)).toEqual(['A'])
    expect(developmentOrders(orders).map(o => o.id)).toEqual(['B'])
    expect(productionMetrics(orders).productsDelivered).toBe(10)
  })
})

describe('a style in new product development', () => {
  test('is never delivered, even when every development step is done', () => {
    const steps = [{ name: 'Request Received', kind: 'milestone', status: 'done', unitsDone: 1, totalUnits: 1 }, { name: 'Ready for Production', kind: 'milestone', status: 'done', unitsDone: 1, totalUnits: 1 }]
    expect(deliveryStatus({ phase: 'development', delivery: null }, { stages: steps }).delivered).toBe(false)
    expect(deliveryStatus({ phase: 'production', delivery: null }, { stages: steps }).delivered).toBe(true)   // old plans with no Delivery step
  })
})

describe('replen is a phase before production, like development', () => {
  test('the phases, in tab order', () => {
    expect(PHASES.map(([v]) => v)).toEqual(['production', 'development', 'replen'])
    expect(isPrePhase('replen')).toBe(true)
    expect(isPrePhase('development')).toBe(true)
    expect(isPrePhase('production')).toBe(false)
    expect(isPreProduction({ phase: 'replen' })).toBe(true)
    expect(isPreProduction({})).toBe(false)
  })

  test('each style lands in one list; an old style with no phase is production', () => {
    const orders = [{ id: 'A' }, { id: 'B', phase: 'development' }, { id: 'C', phase: 'replen' }, { id: 'D', phase: 'production' }]
    expect(orders.map(phaseOf)).toEqual(['production', 'development', 'replen', 'production'])
    expect(productionOrders(orders).map(o => o.id)).toEqual(['A', 'D'])
    expect(developmentOrders(orders).map(o => o.id)).toEqual(['B'])
    expect(replenOrders(orders).map(o => o.id)).toEqual(['C'])
    expect(preProductionOrders(orders).map(o => o.id)).toEqual(['B', 'C'])
  })

  test('a replen style is never delivered by finishing its steps, as with development', () => {
    const steps = [{ name: 'Request Received', status: 'done', unitsDone: 1, totalUnits: 1 }]
    expect(deliveryStatus({ phase: 'replen', delivery: null }, { stages: steps }).delivered).toBe(false)
  })
})

describe('rowCallout for a style in new product development', () => {
  test('says it is yet to start, with how far development has got', () => {
    const row = doneCount => ({ order: { id: 'X', phase: 'development' }, stages: [{}, {}, {}], live: [], blocked: [], late: [], working: [], upcoming: null, health: 'notstarted', doneCount, daysToDelivery: null })
    expect(rowCallout(row(0))).toBe('Yet to start: in new product development.')
    expect(rowCallout(row(1))).toBe('Yet to start: in new product development, 1 of 3 steps done.')
    expect(rowCallout({ ...row(0), order: { id: 'Y', phase: 'replen' } })).toBe('Yet to start: in pre-production.')
  })
})

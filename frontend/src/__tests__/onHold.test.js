import { describe, test, expect } from 'vitest'
import { styleOnHold, styleSettled, masterOrderComplete } from '../constants.js'

describe('styleOnHold', () => {
  test('a style is on hold only when every split is', () => {
    expect(styleOnHold({ assignments: [{ status: 'On Hold' }, { status: 'On Hold' }] })).toBe(true)
    expect(styleOnHold({ assignments: [{ status: 'On Hold' }, { status: 'Processing' }] })).toBe(false)
    expect(styleOnHold({ assignments: [] })).toBe(false)
    expect(styleOnHold({})).toBe(false)
  })
})

describe('a master order is complete when every style is delivered or on hold for over a month', () => {
  const now = new Date('2026-12-01T06:00:00Z').getTime()
  const held = since => ({ assignments: [{ status: 'On Hold', onHoldSince: since, stages: [] }] })
  const delivered = { assignments: [{ status: 'Delivered', stages: [] }] }
  const making = { assignments: [{ status: 'Processing', stages: [] }] }
  test('a delivered style is settled; one being made is not', () => {
    expect(styleSettled(delivered, now)).toBe(true)
    expect(styleSettled(making, now)).toBe(false)
    expect(styleSettled({ assignments: [] }, now)).toBe(false)
  })
  test('on hold counts only after 30 days, from the day the hold started', () => {
    expect(styleSettled(held('2026-10-14T00:00:00Z'), now)).toBe(true)
    expect(styleSettled(held('2026-11-26T00:00:00Z'), now)).toBe(false)
    // An older record has no start day: the day it was last touched stands in.
    expect(styleSettled({ assignments: [{ status: 'On Hold', updatedAt: '2026-10-01T00:00:00Z', stages: [] }] }, now)).toBe(true)
    expect(styleSettled({ assignments: [{ status: 'On Hold', stages: [] }] }, now)).toBe(false)
  })
  test('one factory on hold while another works is not settled', () => {
    expect(styleSettled({ assignments: [{ status: 'On Hold', onHoldSince: '2026-01-01', stages: [] }, { status: 'Processing', stages: [] }] }, now)).toBe(false)
  })
  test('the master order', () => {
    expect(masterOrderComplete([])).toBe(false)
    expect(masterOrderComplete([delivered, held('2020-01-01')])).toBe(true)
    expect(masterOrderComplete([delivered, making])).toBe(false)
  })
})

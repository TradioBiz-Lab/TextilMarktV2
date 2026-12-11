import { describe, test, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { shouldReload, RELOAD_GAP_MS, STYLE_MARK } from '../styleGuard.js'

describe('style guard', () => {
  const now = 1_000_000_000
  test('styles in: never reload', () => {
    expect(shouldReload({ stylesLoaded: true, lastReloadAt: null, now })).toBe(false)
  })
  test('styles missing, never reloaded: reload', () => {
    expect(shouldReload({ stylesLoaded: false, lastReloadAt: null, now })).toBe(true)
  })
  test('styles missing, reloaded a moment ago: do not loop', () => {
    expect(shouldReload({ stylesLoaded: false, lastReloadAt: String(now - 5_000), now })).toBe(false)
  })
  test('styles missing, last reload over a minute ago: reload again', () => {
    expect(shouldReload({ stylesLoaded: false, lastReloadAt: String(now - RELOAD_GAP_MS - 1), now })).toBe(true)
  })
  test('index.css sets the mark the guard reads', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')
    expect(css).toMatch(new RegExp(`:root\\s*\\{\\s*${STYLE_MARK}:\\s*loaded`))
  })
})

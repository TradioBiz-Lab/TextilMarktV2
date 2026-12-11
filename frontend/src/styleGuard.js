// The stylesheet is its own file. If a page loads while a release is going up, or a slow connection drops that one
// request, the app runs with no styles at all (serif text, cards stacked one per row) until someone reloads.
// index.css sets --tm-styles on :root; when it is missing after the page has loaded, reload once to fetch the
// current build. Once a minute at most, so a stylesheet that is really gone cannot make the page reload forever.

export const STYLE_MARK = '--tm-styles'
export const RELOAD_KEY = 'tm-style-reload'
export const RELOAD_GAP_MS = 60_000

// Pure: should the page reload, given whether the styles are in and when it last reloaded for them?
export function shouldReload({ stylesLoaded, lastReloadAt, now }) {
  if (stylesLoaded) return false
  const last = Number(lastReloadAt)
  return !Number.isFinite(last) || last <= 0 || now - last > RELOAD_GAP_MS
}

function stylesLoaded() {
  return getComputedStyle(document.documentElement).getPropertyValue(STYLE_MARK).trim() !== ''
}

function check() {
  let last = null
  try { last = sessionStorage.getItem(RELOAD_KEY) } catch { /* storage off: still reload, the gap guard is lost */ }
  const now = Date.now()
  if (!shouldReload({ stylesLoaded: stylesLoaded(), lastReloadAt: last, now })) return
  try { sessionStorage.setItem(RELOAD_KEY, String(now)) } catch { /* see above */ }
  console.warn('Styles did not load; reloading the page once.')
  window.location.reload()
}

export function guardStyles() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  // Wait for the page's load event: it fires only after every stylesheet has loaded or failed.
  if (document.readyState === 'complete') check()
  else window.addEventListener('load', check, { once: true })
}

// The bill of materials checklist of a style, as the screens need it. Pure: no React, no network.

// How much of each item a piece and the order need (perPiece, forOrder). Hidden for now, at Ankit's request (24 Nov 2026):
// the figures stay saved, the screens just do not show or ask for them. Set to true to bring them back.
export const SHOW_CONSUMPTION = false

/** The items in the order they were written, grouped under their section headings (an item with none goes under ''). */
export function bomSections(bom) {
  const out = []
  for (const item of bom?.items || []) {
    const last = out[out.length - 1]
    if (last && last.section === (item.section || '')) last.items.push(item)
    else out.push({ section: item.section || '', items: [item] })
  }
  return out
}

/** The tick on an item at one factory, or null. */
export const checkAt = (item, factoryId) => (item?.checks || []).find(c => String(c.mfrId) === String(factoryId)) || null

/** The photo taken of an item at one factory, or null. */
export const evidenceAt = (item, factoryId) => (item?.evidence || []).find(e => String(e.mfrId) === String(factoryId)) || null

/** How many items are ticked at a factory, of how many. */
export function bomProgress(bom, factoryId) {
  const items = bom?.items || []
  return { done: items.filter(i => checkAt(i, factoryId)).length, total: items.length }
}

/** The editor's rows from a saved list, and back to what the server takes. A picture travels only when it was changed. */
export const editorRows = bom => (bom?.items || []).map(i => ({ id: i.id, section: i.section, name: i.name, description: i.description, perPiece: i.perPiece, forOrder: i.forOrder, vendor: i.vendor || '', vendorContact: i.vendorContact || '', hasImage: i.hasImage, image: undefined }))
export const blankRow = (section = '') => ({ id: null, section, name: '', description: '', perPiece: '', forOrder: '', vendor: '', vendorContact: '', hasImage: false, image: undefined })
export function editorPayload(rows) {
  return rows.filter(r => r.name.trim()).map(r => ({
    ...(r.id ? { id: r.id } : {}), section: r.section.trim(), name: r.name.trim(), description: r.description.trim(),
    perPiece: r.perPiece.trim(), forOrder: r.forOrder.trim(), vendor: (r.vendor || '').trim(), vendorContact: (r.vendorContact || '').trim(), ...(r.image !== undefined ? { image: r.image } : {}),
  }))
}

/** Does an item say who supplies it? (The info button shows only then.) */
export const hasVendor = item => !!((item?.vendor || '').trim() || (item?.vendorContact || '').trim())

const CONTACT = /([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})|(\+?\d[\d\s-]{7,}\d)/gi
/**
 * A vendor's contact text as lines of parts, so a phone number can be dialled and an email written with one tap:
 * [[{ text }, { text, href: 'tel:+919187078892' }, { text, href: 'mailto:...' }], ...]. Anything else stays plain text.
 */
export function contactLines(text) {
  return String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
    const parts = []; let at = 0
    for (const m of line.matchAll(CONTACT)) {
      if (m.index > at) parts.push({ text: line.slice(at, m.index) })
      const digits = m[2] ? m[2].replace(/[^\d+]/g, '') : ''
      // A phone number has at least ten digits; a shorter run (a pin code, a year) stays text.
      if (m[1]) parts.push({ text: m[1], href: `mailto:${m[1]}` })
      else if (digits.replace('+', '').length >= 10) parts.push({ text: m[2], href: `tel:${digits}` })
      else parts.push({ text: m[2] })
      at = m.index + m[0].length
    }
    if (at < line.length) parts.push({ text: line.slice(at) })
    return parts
  })
}

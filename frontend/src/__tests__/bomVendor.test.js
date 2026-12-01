import { describe, test, expect } from 'vitest'
import { hasVendor, contactLines, editorRows, editorPayload, blankRow } from '../bom.js'

describe('the nominated vendor of a BOM item', () => {
  test('an item shows the info button only when it names a vendor or a contact', () => {
    expect(hasVendor({ vendor: 'S P International' })).toBe(true)
    expect(hasVendor({ vendorContact: 'Prasad +91 91870 78892' })).toBe(true)
    expect(hasVendor({ vendor: '  ', vendorContact: '' })).toBe(false)
    expect(hasVendor({})).toBe(false)
  })
  test('numbers dial and addresses open a mail; the rest stays text', () => {
    const [prasad, mail] = contactLines('Prasad: +91 91870 78892\nsp.internatservice@gmail.com')
    expect(prasad).toEqual([{ text: 'Prasad: ' }, { text: '+91 91870 78892', href: 'tel:+919187078892' }])
    expect(mail).toEqual([{ text: 'sp.internatservice@gmail.com', href: 'mailto:sp.internatservice@gmail.com' }])
    expect(contactLines('amz@benchmarkpackaging.in, marketing@benchmarkpackaging.in')[0].filter(p => p.href).map(p => p.href))
      .toEqual(['mailto:amz@benchmarkpackaging.in', 'mailto:marketing@benchmarkpackaging.in'])
  })
  test('a short run of digits is not a phone number, and blank lines go', () => {
    expect(contactLines('New Tirupur 641 666\n\n  ')).toEqual([[{ text: 'New Tirupur 641 666' }]])
    expect(contactLines('')).toEqual([])
  })
  test('the editor carries the vendor both ways', () => {
    const rows = editorRows({ items: [{ id: 'a', section: 'Labels', name: 'Hang tag', description: '', perPiece: '', forOrder: '', vendor: 'Interface Direct', vendorContact: 'Manikantan G +91 99800 21619', hasImage: false }] })
    expect([rows[0].vendor, rows[0].vendorContact]).toEqual(['Interface Direct', 'Manikantan G +91 99800 21619'])
    expect(editorPayload(rows)[0]).toMatchObject({ id: 'a', vendor: 'Interface Direct', vendorContact: 'Manikantan G +91 99800 21619' })
    expect(editorPayload([{ ...blankRow('Trims'), name: 'Zip' }])[0]).toMatchObject({ vendor: '', vendorContact: '' })
  })
})

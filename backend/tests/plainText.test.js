// Kriyaa and Ask the SOP show text as it is, so markdown the model adds must not reach the screen as ** or #.
import test from 'node:test'
import assert from 'node:assert/strict'
import { plainText } from '../src/lib/plainText.js'

test('bold and headings lose their marks and keep their words', () => {
  const reply = "## FPT\nCocoblu-Neobrands ke SOP ke mutabik FPT ke liye **2 metre fabric** bhejna hai.\n- __Main__ colourway"
  assert.equal(plainText(reply), 'FPT\nCocoblu-Neobrands ke SOP ke mutabik FPT ke liye 2 metre fabric bhejna hai.\n- Main colourway')
})

test('an unpaired ** goes, lists, line breaks and single * stay', () => {
  assert.equal(plainText('Size **M'), 'Size M')
  assert.equal(plainText('1. a\n2. b * c'), '1. a\n2. b * c')
  assert.equal(plainText(null), '')
})

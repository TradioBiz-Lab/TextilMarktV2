import { useState } from 'react'
import { T } from '../constants.js'
import { ordersApi } from '../api.js'
import { Btn, useToast } from './ui.jsx'

// A replen came with a colour name the style did not have. Tradio is asked once per colour: is it one of the style's
// colours under a new name, or a new colour? Renamed: the style takes the newest name on every run and keeps what was
// approved for it. New: the run's plan gains the colour's lab dip steps. After an answer the question is gone.
export function ColourQuestions({ order, questions, onDone }) {
  const toast = useToast()
  const [pick, setPick] = useState({})
  const [busy, setBusy] = useState('')
  if (!questions.length) return null
  const answer = async (q, body, said) => {
    setBusy(q.name)
    try { await ordersApi.resolveColour(order.id, { colour: q.name, ...body }); toast(said, 'success'); await onDone?.() }
    catch (e) { toast(typeof e === 'string' ? e : (e?.message || 'Could not save that'), 'error') }
    finally { setBusy('') }
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, margin: '0 0 12px' }}>
      {questions.map(q => {
        const was = q.mayBe.includes(pick[q.name]) ? pick[q.name] : q.mayBe[0] ?? ''   // a name another answer just renamed is no longer offered
        return (
          <div key={q.name} role="group" aria-label={`Colour ${q.name}`} style={{ border: `1px solid ${T.warningBorder}`, background: T.warningBg, borderRadius: 10, padding: '9px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 13, color: T.text }}><b>{q.name}</b> is a colour name this style has not had before. Is it one of its colours under a new name, or a new colour?</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {q.mayBe.length > 0 && (
                <>
                  <select value={was} onChange={e => setPick(p => ({ ...p, [q.name]: e.target.value }))} aria-label={`What ${q.name} was called before`}
                    style={{ fontFamily: 'inherit', fontSize: 13, color: T.text, background: '#fff', border: `1px solid ${T.borderHover}`, borderRadius: 8, padding: '6px 8px' }}>
                    {q.mayBe.map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                  <Btn size="sm" disabled={!!busy || !was} onClick={() => answer(q, { sameAs: was }, `${was} is now called ${q.name} on every run`)}>{busy === q.name ? 'Saving...' : `Same colour: rename ${was || 'it'}`}</Btn>
                </>
              )}
              <Btn size="sm" variant="secondary" disabled={!!busy} onClick={() => answer(q, { isNew: true }, `${q.name} is a new colour: its lab dip steps are on the plan`)}>New colour, needs a lab dip</Btn>
            </div>
          </div>
        )
      })}
    </div>
  )
}

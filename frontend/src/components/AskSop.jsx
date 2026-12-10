import { useEffect, useRef, useState } from 'react'
import { Mic, Square, Send, Sparkles } from '../icons.jsx'
import { T } from '../constants.js'
import { useApp } from '../context.jsx'
import { t, langOf } from '../coordinatorText.js'
import { sopsApi, voiceApi } from '../api.js'
import { useVoiceRecorder } from '../useVoiceRecorder.js'
import { blobToDataUrl } from './ui.jsx'

const MAX_RECORD_MS = 60 * 1000

// Ask the SOP, on the coordinator's style screen: he types or says a question about how this customer's orders are made
// and gets a short answer from the SOP, in his language. He has no Kriyaa; this is the one thing of hers he gets. Shown
// only when the style's customer has an SOP whose words were read (POST /api/sops/ask decides who may ask).
export function AskSop({ order }) {
  const { currentUser } = useApp()
  const lang = langOf(currentUser)
  const recorder = useVoiceRecorder()
  const recording = recorder.state === 'recording'
  const [ready, setReady] = useState(false)
  const [open, setOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [asked, setAsked] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState('')     // '' | 'listening' | 'asking'
  const [note, setNote] = useState('')
  const stopTimer = useRef(null)

  useEffect(() => {
    let live = true
    sopsApi.get(order.id).then(s => { if (live) setReady(!!(s?.exists && s.hasText)) }).catch(() => {})
    return () => { live = false; clearTimeout(stopTimer.current) }
  }, [order.id])
  useEffect(() => { if (recorder.state === 'error') setNote(t('mic_blocked', lang)) }, [recorder.state])   // eslint-disable-line react-hooks/exhaustive-deps

  if (!ready) return null

  const ask = async (q = question) => {
    const words = q.trim()
    if (!words || busy) return
    setBusy('asking'); setNote(''); setAnswer(''); setAsked(words)
    try {
      const r = await sopsApi.ask(order.id, words, lang)
      setAnswer(r?.answer || ''); setQuestion('')
      if (!r?.answer) setNote(t('sop_ask_failed', lang))
    } catch (err) { setNote(typeof err === 'string' ? err : (err?.message || t('sop_ask_failed', lang))) }
    finally { setBusy('') }
  }
  const finishRecording = async () => {
    clearTimeout(stopTimer.current)
    const rec = await recorder.stop()
    if (!rec?.blob) return
    setBusy('listening'); setNote('')
    let said = ''
    try { said = ((await voiceApi.transcribe(await blobToDataUrl(rec.blob)))?.transcript || '').trim() } catch { /* told below */ }
    setBusy('')
    if (!said) { setNote(t('sop_ask_no_voice', lang)); return }
    setQuestion(said)
    ask(said)
  }
  const toggleSpeak = async () => {
    if (recording) { finishRecording(); return }
    setNote('')
    recorder.unlock?.()
    await recorder.start()
    stopTimer.current = setTimeout(finishRecording, MAX_RECORD_MS)
  }

  const bigBtn = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 52, borderRadius: 14, fontSize: 16, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} style={{ ...bigBtn, border: `2px solid ${T.infoBorder}`, background: T.infoBg, color: T.info }}>
        <Sparkles size={20} /> {t('sop_ask', lang)}
      </button>
    )
  }
  return (
    <div style={{ border: `2px solid ${T.infoBorder}`, borderRadius: 14, background: '#fff', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 17, fontWeight: 700, color: T.text }}><Sparkles size={20} color={T.info} /> {t('sop_ask', lang)}</div>
      <textarea value={question} onChange={e => setQuestion(e.target.value)} rows={2} maxLength={1000} placeholder={t('sop_ask_hint', lang)} disabled={!!busy || recording}
        style={{ width: '100%', boxSizing: 'border-box', fontSize: 16, lineHeight: 1.4, padding: '10px 12px', borderRadius: 12, border: `1.5px solid ${T.border}`, fontFamily: 'inherit', resize: 'vertical' }} />
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={toggleSpeak} disabled={busy === 'asking' || busy === 'listening'}
          style={{ ...bigBtn, flex: 1, border: `2px solid ${recording ? '#ef4444' : T.border}`, background: recording ? '#fef2f2' : '#fff', color: recording ? '#b91c1c' : T.text }}>
          {recording ? <Square size={18} weight="fill" /> : <Mic size={20} />} {recording ? t('stop', lang) : t('sop_ask_speak', lang)}
        </button>
        <button type="button" onClick={() => ask()} disabled={!question.trim() || !!busy || recording}
          style={{ ...bigBtn, flex: 1, border: 'none', background: question.trim() && !busy ? T.info : '#cbd5e1', color: '#fff' }}>
          <Send size={18} /> {t('sop_ask_send', lang)}
        </button>
      </div>
      {busy && <div style={{ fontSize: 15, color: T.textMuted }}>{t('sop_ask_thinking', lang)}</div>}
      {note && <div style={{ fontSize: 15, color: '#b91c1c' }}>{note}</div>}
      {answer && (
        <div style={{ background: T.infoBg, borderRadius: 12, padding: '10px 12px' }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: T.textMuted, marginBottom: 4, overflowWrap: 'anywhere' }}>{asked}</div>
          <div style={{ fontSize: 16, lineHeight: 1.5, color: T.text, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{answer}</div>
        </div>
      )}
    </div>
  )
}

import ExcelJS from 'exceljs'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// QC booking (Ankit, 21 Dec 2026): fills the customer's Inspection Request form and writes the email draft as an .eml file
// with the form attached. Pure apart from reading the form's template; routes/qcBookings.js does the rest.
//
// The template is the Neo Brands (Cocoblu) form Tradio sent on 17 Oct 2026, emptied of its rows. A customer other than
// Cocoblu gets the same layout with its own name in the title and without Cocoblu's logo.
const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../assets/inspection-request-form.xlsx')
const FIRST_ROW = 4
const TEMPLATE_ROWS = 5
const isCocoblu = name => /cocoblu|neo\s*brands?/i.test(name || '')

const STATUS_WORD = { done: 'Approved', in_progress: 'In progress', not_started: 'Pending' }
const statusOf = s => {
  if (s?.status) return s.status
  const done = s?.unitsDone || 0, total = s?.totalUnits || 0
  if (total > 0 && done >= total) return 'done'
  return done > 0 ? 'in_progress' : 'not_started'
}

// The form's approval columns, read from the factory's plan: the first step whose name matches. A report on file counts
// as "Submitted" when the step is not closed. No step and no report: "NA", as the team writes it.
export const STEP_MATCH = {
  ppSample: /\bpp\b|pre[-\s]?production/i,
  fpt: /\bfpt\b|fabric\s+(performance\s+)?test/i,
  gpt: /\bgpt\b|garment\s+(performance\s+)?test/i,
  trimCard: /trim\s*card/i,
}
export function approvalFromPlan(stages, key, reportCount = 0) {
  const step = (stages || []).find(s => STEP_MATCH[key].test(s?.name || ''))
  if (step) {
    const st = statusOf(step)
    if (st !== 'done' && reportCount > 0) return 'Submitted'
    return STATUS_WORD[st]
  }
  return reportCount > 0 ? 'Submitted' : 'NA'
}

// Where the goods stand (the form's "BK Status"): the first open step of the plan, else "Ready".
export function bkStatusFromPlan(stages) {
  const open = (stages || []).find(s => !s?.isDelivery && statusOf(s) !== 'done')
  return open ? open.name : 'Ready'
}

// "FYLAW26WS-4705" -> "4705": how the team names styles in a booking subject.
export function shortStyle(styleNumber, fallback = '') {
  const s = String(styleNumber || '').trim()
  if (!s) return fallback
  const tail = s.split(/[-\s]/).filter(Boolean).pop()
  return /\d/.test(tail || '') ? tail : s
}

// A test report is FPT or GPT by its own name, else by the name of the step it was filed on.
export function reportKind(doc, stepName = '') {
  const text = `${doc?.name || ''} ${stepName || ''}`
  if (STEP_MATCH.fpt.test(text)) return 'fpt'
  if (STEP_MATCH.gpt.test(text)) return 'gpt'
  return null
}

const pad = n => String(n).padStart(2, '0')
export const validDate = v => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}
export const validTime = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
// "2026-10-19" -> "19/10/2026", the form's own way.
export const formDate = iso => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}` }
// "2026-10-19", "14:30" -> "Monday, 19 Oct 2026 at 2:30 PM"
export function slotText(iso, time) {
  const d = new Date(`${iso}T00:00:00Z`)
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()]
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[d.getUTCMonth()]
  const [h, m] = time.split(':').map(Number)
  return `${weekday}, ${d.getUTCDate()} ${month} ${d.getUTCFullYear()} at ${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`
}

// The draft's subject and words, in the shape of Ankit's own booking mail to Cocoblu (10 Oct 2026).
export function composeDraft({ lines, slotDate, slotTime, senderName, note = '' }) {
  const styles = [...new Set(lines.map(l => shortStyle(l.styleNumber, l.orderId)))]
  const products = [...new Set(lines.map(l => l.description).filter(Boolean))]
  const subject = `Style No ${styles.join('/')} FI Booking_Tradio`
  const factories = []
  for (const l of lines) if (!factories.some(f => f.name === l.factoryName)) factories.push({ name: l.factoryName, address: l.factoryAddress, phone: l.factoryPhone })
  const body = [
    'Hello Team,',
    '',
    `Please find attached the FI Booking request for style no: ${styles.join('/')}${products.length ? ` (${products.join(', ')})` : ''}. We would like a slot on ${slotText(slotDate, slotTime)}, if available.`,
    ...(note.trim() ? ['', note.trim()] : []),
    '',
    factories.length > 1 ? 'Factory Addresses:' : 'Factory Address:',
    ...factories.flatMap((f, i) => [...(i ? [''] : []), f.name, ...(f.address ? [f.address] : []), ...(f.phone ? [`Mob: ${f.phone}`] : [])]),
    '',
    'Thanks,',
    senderName ? `${senderName},` : '',
    'Tradio.',
  ].filter((x, i, a) => !(x === '' && a[i - 1] === ''))
  return { subject, body: body.join('\n') }
}

export const formFileName = (customer, lines, slotDate) => {
  const brand = isCocoblu(customer) ? 'NEO BRANDS' : String(customer || 'Customer').toUpperCase()
  const factory = (lines[0]?.factoryName || 'Factory').split(/\s+/)[0].replace(/[^A-Za-z0-9]/g, '') || 'Factory'
  const [y, m, d] = slotDate.split('-')
  return `${brand} Inspection Request Form_${factory}_${d}${m}${y.slice(2)}.xlsx`.replace(/[\\/:*?"<>|]/g, '')
}

// The filled form, as an .xlsx buffer.
export async function buildForm({ customer, lines, slotDate }) {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(TEMPLATE)
  const ws = wb.worksheets[0]
  if (!isCocoblu(customer)) {
    ws.getCell('A2').value = String(customer || '').toUpperCase()
    ws._media = []   // Cocoblu's logo belongs to Cocoblu's form only
  }
  const styleRow = ws.getRow(FIRST_ROW)
  lines.forEach((l, i) => {
    const r = FIRST_ROW + i
    const row = ws.getRow(r)
    if (i >= TEMPLATE_ROWS) {   // more styles than the form's five rows: copy the first row's look
      row.height = styleRow.height
      for (let c = 1; c <= 18; c++) row.getCell(c).style = { ...styleRow.getCell(c).style }
    }
    if (!row.getCell(10).isMerged) ws.mergeCells(`I${r}:K${r}`)
    if (!row.getCell(13).isMerged) ws.mergeCells(`L${r}:N${r}`)
    const factory = [l.factoryName, l.factoryAddress].filter(Boolean).join('\n')
    const values = [i + 1, factory, l.poNumber, l.styleNumber || l.orderId, l.description, l.orderQty ?? '', l.offeredQty ?? '',
      l.ppSample, l.fpt, null, null, l.gpt, null, null, l.trimCard, formDate(slotDate), l.bkStatus, l.remarks]
    values.forEach((v, c) => { if (v !== null) row.getCell(c + 1).value = v === '' ? null : v })
    row.getCell(2).alignment = { ...(row.getCell(2).alignment || {}), wrapText: true, vertical: 'middle' }
    row.commit()
  })
  return Buffer.from(await wb.xlsx.writeBuffer())
}

// RFC 2047 for a header that is not plain ASCII.
const header = v => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`)
const wrap76 = s => s.replace(/.{1,76}/g, '$&\r\n')
// No header may carry a line break: an address or subject could otherwise add headers of its own.
const oneLine = v => String(v || '').replace(/[\r\n]+/g, ' ').trim()

// The email draft: an .eml that Outlook and Apple Mail open as an unsent message (X-Unsent), with the form attached.
export function buildEml({ from, to, cc, subject, body, attachment, date = new Date() }) {
  const boundary = `----=_Tradio_${crypto.randomBytes(12).toString('hex')}`
  const head = [
    from && `From: ${oneLine(from)}`,
    `To: ${to.map(oneLine).join(', ')}`,
    cc.length && `Cc: ${cc.map(oneLine).join(', ')}`,
    `Subject: ${header(oneLine(subject))}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ].filter(Boolean)
  const text = String(body || '').replace(/\r?\n/g, '\r\n')
  const name = oneLine(attachment.name).replace(/"/g, '')
  return [
    ...head, '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64', '',
    wrap76(Buffer.from(text, 'utf8').toString('base64')),
    `--${boundary}`,
    `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="${name}"`,
    `Content-Disposition: attachment; filename="${name}"`,
    'Content-Transfer-Encoding: base64', '',
    wrap76(attachment.buffer.toString('base64')),
    `--${boundary}--`, '',
  ].join('\r\n')
}

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/
// A list of addresses from an array or a comma/semicolon/space separated string: trimmed, lower-cased, de-duplicated.
// Returns null when any entry is not an address.
export function cleanEmails(v, max = 30) {
  const parts = (Array.isArray(v) ? v : String(v || '').split(/[,;\s]+/)).map(x => String(x || '').trim().toLowerCase()).filter(Boolean)
  if (parts.some(p => !EMAIL.test(p) || p.length > 200)) return null
  return [...new Set(parts)].slice(0, max)
}

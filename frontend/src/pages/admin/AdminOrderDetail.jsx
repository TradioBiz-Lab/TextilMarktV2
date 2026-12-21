import { useState, useEffect, useMemo, useRef, Fragment } from 'react'
import { useNavState } from '../../navState.js'
import Papa from 'papaparse'
import { Paperclip, Image as ImageIcon, AlertTriangle, Pencil, ShieldAlert, ClipboardEdit, Package, MessageCircle, Check, Plus, FileText, FileSpreadsheet, ArrowLeftRight, ArrowLeft, X, Download, ChevronRight, ChevronUp, ChevronDown, Trash2, ArrowRight, ArrowUpRight, Folder, LayoutGrid, RefreshCw } from '../../icons.jsx'
import {
  T, ORDER_STATUSES, evidenceTypesFor, productDocForStep, DOC_ICONS,
  stageKindOf, kindForCustomerOwner, stageStatusOf, stageIsOverdue, stageVariance, stageActualVariance, isStageDone, effectiveEta,
  stagePct, stageProgressLabel, STAGE_STATUS_LABELS, dayNumber, getToday, planProgress,
  PATTERN_FILE_PROPS, MEASUREMENTS_FILE_PROPS, resolveNamedColor, stageNameForDoc, PO_INVOICE_DOC_TYPES, COMMERCIAL_DOC_TYPES, deliveryDocsOf, defaultStepOwner, stepOwnerOptions,
  fmtDate, styleStatus, dueDates, dueText, pastDateNote, siblingStepNames, stepNameWarning, isPreProduction, PHASE_LABEL, replenEligible } from '../../constants.js'
import { PlanStarter } from '../../components/PlanStarter.jsx'
import { PriorPlan } from '../../components/PriorPlan.jsx'
import { SopLink } from '../../components/SopLink.jsx'
import { TestForms } from '../../components/TestForms.jsx'
import { planTemplatesApi } from '../../api.js'
import { PromoteModal } from '../../components/PromoteModal.jsx'
import { StyleGallery } from '../../components/StyleGallery.jsx'
import { AddStepBar } from '../../components/AddStepBar.jsx'
import { StyleStatusMenu } from '../../components/StyleStatusMenu.jsx'
import { ProductPhotos } from '../../components/ProductPhotos.jsx'
import { swatchHex } from '../../colours.js'
import { Modal, Select, Textarea, Btn, Card, Badge, Alert, FlexRow, Mono, Input, Tabs, StageTimeline, FileUpload, DocCard, SectionLabel, LoadingScreen, MfrProfileLink, StageDocGroup, EmptyState, DateOrNA, useToast, dataUrlToBlobUrl, fileUploadPayload, ProductThumb, activateOnKey, MeasurementLabelSelect } from '../../components/ui.jsx'
import { useApp } from '../../context.jsx'
import { normalizeCsvDate } from '../../csvDates.js'
import { ReplenRequestModal } from '../../components/ReplenRequestModal.jsx'
import { capsFor, canWriteStage, canSetAssignmentStatus, canManageStepLists } from '../../caps.js'
import { CoordinatorOrderTop } from '../../components/CoordinatorOrderTop.jsx'
import { t as coordT, langOf as coordLang } from '../../coordinatorText.js'
import { ordersApi } from '../../api.js'
import { EditOrderModal } from './EditOrderModal.jsx'
import { DeleteOrderModal } from './DeleteOrderModal.jsx'
import { QuickStageModal } from './QuickStageModal.jsx'
import { ownerForSplit, ownerCopyLabel } from '../../ownerCopy.js'
import { ProductLinkEditor } from '../../components/ProductLinkEditor.jsx'
import { SizeBreakupSection } from '../../components/SizeBreakup.jsx'
import { runsOf, runLabel, carriedDocs, styleBomRun, unknownColours } from '../../runs.js'
import { ColourQuestions } from '../../components/ColourQuestions.jsx'
import { BomSection } from '../../components/BomChecklist.jsx'
import { MeasuredSection } from '../quality/MeasureSheet.jsx'


// Bulk Edit row: step, start, end, responsible, target qty, description, evidence, NA / Undo.
const BULK_EDIT_COLS = '170px 168px 168px 150px 78px minmax(120px, 1fr) 30px 64px'

// qcView: the style as the QC Booking page shows it (pages/admin/QcBookingPage.jsx): the summary and its papers, without the
// plan (no TNA tabs, no split picker, no Back button). Admins only.
export function AdminOrderDetail({ orderId, initialMid, initialStage = null, onInitialStageUsed, onOpenMo, onOpenOrder, onBack, qcView = false }) {
  const { currentUser, orders, masterOrders, docs, users, loading, updateAssignment, updateStage, uploadDoc, getDocData, refreshOrders, refreshDocs, editOrder, deleteOrder, startPlan,
    addStageUpdate, addStageMaterial, updateStageMaterial, removeStageMaterial,
    addStageItem, updateStageItem, removeStageItem, addAssignment, reassignAssignment, insertStage, moveStage, bulkUpdateStages, escalateOrder } = useApp()
  const toast = useToast()
  const isMaster = currentUser?.adminType === 'master'
  // Same screen for every role; this decides which controls each one gets.
  const caps = capsFor(currentUser)

  const [showEdit, setShowEdit] = useState(false)
  // Escalating to Tradio (customers): the reason being written, or null while closed.
  const [escalation, setEscalation] = useState(null)
  const [replenOpen, setReplenOpen] = useState(false)
  const [escalating, setEscalating] = useState(false)
  const sendEscalation = async () => {
    setEscalating(true)
    try {
      const r = await escalateOrder(order.id, escalation.trim())
      toast(r?.emailed === false ? "Escalated. Tradio's master admins see it in the app (email is not set up yet)." : "Escalated. Tradio's master admins have been told.", 'success')
      setEscalation(null)
    } catch (e) { toast(typeof e === 'string' ? e : (e?.message || 'Could not escalate'), 'error') }
    finally { setEscalating(false) }
  }
  const [promoteOpen, setPromoteOpen] = useState(false)
  const [movingStage, setMovingStage] = useState(false)
  const [galleryIdx, setGalleryIdx] = useNavState('detail.gallery', 0) // which colourway photo the style gallery shows
  const [promoting, setPromoting] = useState(false)
  // The customer's standard plan, looked up when the Move to production window opens: the move swaps the plan for it.
  const [stdPlan, setStdPlan] = useState(null)
  const promoteBuyerId = (orders || []).find(o => o.id === orderId)?.buyerId || null
  // Use the customer's template on one split's plan, in one go: fills an empty plan, or replaces one that has steps.
  const [tplUse, setTplUse] = useState(null)   // { mid, steps } while the window is open
  const [tplUseInfo, setTplUseInfo] = useState(null)
  const [tplUseStart, setTplUseStart] = useState('')
  const [tplUseBusy, setTplUseBusy] = useState(false)
  useEffect(() => {
    if (!tplUse || !promoteBuyerId) return
    let live = true
    setTplUseInfo(null)
    const d = new Date()
    setTplUseStart(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
    planTemplatesApi.get(promoteBuyerId, orderId).then(t => { if (live) setTplUseInfo(t) }).catch(() => { if (live) setTplUseInfo({ exists: false }) })
    return () => { live = false }
  }, [tplUse, promoteBuyerId])
  useEffect(() => {
    if (!promoteOpen || !promoteBuyerId) return
    let live = true
    setStdPlan(null)
    planTemplatesApi.get(promoteBuyerId, orderId).then(t => { if (live) setStdPlan(t) }).catch(() => { if (live) setStdPlan({ exists: false }) })
    return () => { live = false }
  }, [promoteOpen, promoteBuyerId])
  const [showDelete, setShowDelete] = useState(false)

  const [tab, setTab] = useNavState('detail.tab', 'production')
  const [viewerBlob, setViewerBlob] = useState(null)
  const [viewerName, setViewerName] = useState('')
  const [viewerLoading, setViewerLoading] = useState(false)
  const closeViewer = () => { if (viewerBlob) { viewerBlob.revoke(); setViewerBlob(null) }; setViewerLoading(false) }
  // Shared by every stage-evidence/PO chip — factored out once so the keyboard
  // path (onKeyDown) can call the exact same logic as the click path, instead
  // of duplicating this async body a second time per chip.
  const openDocViewer = async (d) => {
    try {
      setViewerName(d.name)
      setViewerLoading(true)
      setViewerBlob(null)
      const data = await getDocData(d.id)
      if (!data?.dataUrl) { setViewerLoading(false); return }
      const blob = dataUrlToBlobUrl(data.dataUrl)
      if (!blob) { setViewerLoading(false); return }
      setViewerBlob(blob)
    } catch { setViewerLoading(false) }
  }

  // Status override modal
  const [showSt, setShowSt] = useState(false)
  const [stTarget, setStTarget] = useState(null) // mfrId
  const [stStatus, setStStatus] = useState('')
  const [stNote, setStNote] = useState('')

  // Stage override modal (master admin only — bypasses materials gating)
  const [showStage, setShowStage] = useState(false)
  const [sgTarget, setSgTarget] = useState(null) // mfrId
  const [sgIndex, setSgIndex] = useState(0)
  const [sgUnits, setSgUnits] = useState('')
  const [sgNote, setSgNote] = useState('')

  // Update Stage modal — opened by clicking a stage row. The same
  // QuickStageModal component the Order Management page's matrix cells
  // open, so the two entry points can never drift out of sync.
  // Opened from a Field Updates card: that step's own module is open on arrival, and its row is unfolded underneath.
  const [quickStage, setQuickStage] = useState(() => (initialStage != null && initialMid ? { mfrId: initialMid, stageIndex: initialStage } : null)) // { mfrId, stageIndex } or null
  useEffect(() => { if (initialStage != null) onInitialStageUsed?.() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Stage dates (start/end) adjustment modal
  const [showEta, setShowEta] = useState(false)
  const [etaTarget, setEtaTarget] = useState(null) // mfrId
  const [etaValues, setEtaValues] = useState([]) // array of end-date strings
  const [startValues, setStartValues] = useState([]) // array of start-date strings
  const [responsibleValues, setResponsibleValues] = useState([]) // array of responsibleId strings
  const [totalUnitsValues, setTotalUnitsValues] = useState([]) // array of target-qty strings - not every stage tracks the full order qty
  const [descriptionValues, setDescriptionValues] = useState([]) // array of stage description strings
  const [removeMarks, setRemoveMarks] = useState(() => new Set()) // stage indexes marked "not applicable", removed on save

  // Prompt to copy this save's responsibility changes to matching-named stages on
  // every other order under the same master order (offered only when there's a
  // sibling order to apply to, and only for stages whose responsible person changed).
  const [showApplyAll, setShowApplyAll] = useState(false)
  const [pendingRespChanges, setPendingRespChanges] = useState([]) // [{stageName, responsibleId}]

  // Per-stage updates thread + materials checklist (expand, in the stage grid)
  // A coordinator sees only the simple top at first; the full page opens when he asks for it (it can overwhelm on the floor).
  const [coordDetails, setCoordDetails] = useState(false)
  const [expandedStage, setExpandedStage] = useState(initialStage != null && initialMid ? `${initialMid}:${initialStage}` : null) // `${mfrId}:${stageIndex}` or null
  const [updateDrafts, setUpdateDrafts] = useState({})
  const [materialDrafts, setMaterialDrafts] = useState({}) // keyed by `${mfrId}:${stageIndex}` -> new-line form

  // Doc upload modal
  const [showUp, setShowUp] = useState(false)
  const [uf, setUf] = useState({ type: 'PO', name: '', issuer: currentUser?.role === 'admin' ? 'Tradio' : (currentUser?.company || ''), issueDate: getToday(), expiryDate: '' })
  const [fileData, setFileData] = useState(null)
  const [fileErr, setFileErr] = useState('')

  // Stage doc upload modal
  const [showStageDocs, setShowStageDocs] = useState(false)
  const [sdMfrId, setSdMfrId] = useState(null)
  const [sdStageIdx, setSdStageIdx] = useState(0)
  const [sdItems, setSdItems] = useState([{ type: '', name: '', file: null, notes: '', fileErr: '' }])
  const [sdErr, setSdErr] = useState('')

  // Material PO attachment modal
  const [showMaterialPo, setShowMaterialPo] = useState(false)
  const [mpMfrId, setMpMfrId] = useState(null)
  const [mpStageIdx, setMpStageIdx] = useState(0)
  const [mpLineIdx, setMpLineIdx] = useState(0)
  const [mpFile, setMpFile] = useState(null)
  const [mpFileErr, setMpFileErr] = useState('')

  const [saving, setSaving] = useState(false)
  const [selectedMid, setSelectedMid] = useState(initialMid || null)

  // ── Change a split's manufacturer ──
  const [reassignMid, setReassignMid] = useState(null) // mid of the split being handed over
  const [reassignTo, setReassignTo] = useState('')
  const [reassignQty, setReassignQty] = useState('')
  const [reassigning, setReassigning] = useState(false)

  // ── Unassigned style: "Add Manufacturer" + lightweight document upload ──
  const [newMfrId, setNewMfrId] = useState('')
  const [newMfrQty, setNewMfrQty] = useState(null) // null until typed in: the style's own quantity is shown
  const [newMfrDelivery, setNewMfrDelivery] = useState('')
  const [tplSave, setTplSave] = useState(null) // { mid, steps }: saving a split's plan as the customer's template
  const [tplBusy, setTplBusy] = useState(false)
  const [addingMfr, setAddingMfr] = useState(false)
  const [refDocFiles, setRefDocFiles] = useState({ measurements: null, tech_pack: null, pattern: null })
  // Every measurement sheet says what it is (Customer Submission, Fit Approval, PP Approval) when it is uploaded.
  // A customer's sheet is usually its own submission, so that is where it starts; Tradio picks each time.
  const defaultMeasurementLabel = currentUser?.role === 'buyer' ? 'customer_submission' : ''
  const [measurementLabel, setMeasurementLabel] = useState(defaultMeasurementLabel)
  const [refDocErrs, setRefDocErrs] = useState({})
  const [refDocUploading, setRefDocUploading] = useState(null) // which type is mid-upload
  const [openFolders, setOpenFolders] = useState({}) // PO and Invoice / Delivery documents: folded away until opened
  const [expandedDocKey, setExpandedDocKey] = useState(null) // which pending checklist row is open for upload

  // ── Manual TNA builder — one stage at a time, for an assignment that has
  // none yet. Keyed by mfrId so each assignment card keeps its own draft.

  // ── TNA builder mode + CSV import — alternative to the manual one-at-a-time
  // form above, for pasting in a whole plan at once. Keyed by mfrId.
  const [tnaCsvOpen, setTnaCsvOpen] = useState({}) // mid -> bool - always-available bulk upload, any TNA size
  const [tnaCsvRows, setTnaCsvRows] = useState({}) // mid -> parsed+validated rows
  const [tnaCsvErr, setTnaCsvErr] = useState({}) // mid -> file-level error
  const [tnaCsvImporting, setTnaCsvImporting] = useState(null) // mid mid-import
  const TNA_CSV_HEADERS = ['name', 'kind', 'start_date', 'end_date', 'target_qty', 'description', 'responsible_email']

  const downloadTnaCsvTemplate = () => {
    const sample = [
      ['Lab Dip Approval', 'checklist', '2026-01-05', '2026-01-12', '', 'Get lab dips approved for all colourways', ''],
      ['Material Sourcing', 'quantity', '2026-01-10', '2026-01-25', '', '', ''],
    ]
    const csv = [TNA_CSV_HEADERS, ...sample].map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'tna-template.csv'; a.click()
    URL.revokeObjectURL(url)
  }

  const parseTnaCsv = (mid, file) => {
    Papa.parse(file, {
      header: true, skipEmptyLines: true,
      complete: (results) => {
        const rows = results.data.map((raw, i) => {
          const name = (raw.name || '').trim()
          const startRaw = (raw.start_date || '').trim()
          const endRaw = (raw.end_date || '').trim()
          const kind = (raw.kind || '').trim().toLowerCase() || 'quantity'
          const targetQty = (raw.target_qty || '').trim()
          const description = (raw.description || '').trim()
          const responsibleEmail = (raw.responsible_email || '').trim()
          const errors = []
          if (!name) errors.push('missing name')
          if (/^delivery$/i.test(name)) errors.push('Delivery is added automatically as the last step')
          // Dates are normalized to YYYY-MM-DD here: the server stores the text as sent and
          // all date maths assumes that shape. Ambiguous or invalid cells are rejected.
          // A blank start_date is NA: screens work from end dates.
          const start = startRaw ? normalizeCsvDate(startRaw) : { value: 'NA' }
          const end = normalizeCsvDate(endRaw)
          if (start.error) errors.push(start.error === 'missing' ? 'missing start_date' : `start_date "${startRaw}" is ${start.error} (use YYYY-MM-DD or DD/MM/YYYY)`)
          if (end.error) errors.push(end.error === 'missing' ? 'missing end_date' : `end_date "${endRaw}" is ${end.error} (use YYYY-MM-DD or DD/MM/YYYY)`)
          const startDate = start.value || startRaw
          const endDate = end.value || endRaw
          if (start.value && end.value && start.value !== 'NA' && end.value !== 'NA' && start.value > end.value)
            errors.push('start_date is after end_date')
          if (targetQty && !/^[1-9]\d*$/.test(targetQty)) errors.push(`target_qty "${targetQty}" must be a whole number above zero`)
          if (!['quantity', 'milestone', 'checklist'].includes(kind)) errors.push(`invalid kind "${kind}"`)
          let responsibleId = null
          if (responsibleEmail) {
            const u = users.find(x => (x.email || '').toLowerCase() === responsibleEmail.toLowerCase())
            if (!u) errors.push(`unknown responsible_email "${responsibleEmail}"`)
            else if (!stepOwnerOptions(users, order, mid).some(o => o.value === String(u.id))) errors.push(`${responsibleEmail} is not this style's customer, its factory or Tradio staff`)
            else responsibleId = u.id
          } else {
            responsibleId = defaultStepOwner(name, order, mid, stepOwnerOptions(users, order, mid))
          }
          // Not blocking: a name the master order's other styles do not use (a spelling variant makes a separate matrix row).
          const warning = stepNameWarning(name, siblingStepNames(orders, order))
          return { row: i + 2, name, kind, startDate, eta: endDate, targetQty, description, responsibleId, errors, warning }
        }).filter(r => r.name || r.startDate || r.eta) // skip fully blank rows
        setTnaCsvRows(p => ({ ...p, [mid]: rows }))
      },
      error: (err) => setTnaCsvErr(p => ({ ...p, [mid]: err.message || 'Failed to read CSV' })),
    })
  }

  const importTnaCsv = async (mid) => {
    const rows = (tnaCsvRows[mid] || []).filter(r => r.errors.length === 0)
    if (rows.length === 0) return
    setTnaCsvImporting(mid)
    let imported = 0
    const plan = order.assignments.find(a => String(a.mid) === String(mid))?.stages || []
    const csvAt = plan.findIndex(s => s.isDelivery) === -1 ? plan.length : plan.findIndex(s => s.isDelivery)
    try {
      for (const r of rows) {
        await insertStage(order.id, mid, {
          // A customer closes a step with one decision, so a quantity step owned by the customer becomes a milestone.
          name: r.name, kind: r.responsibleId && String(r.responsibleId) === String(order.buyerId) && r.kind === 'quantity' ? 'milestone' : r.kind, startDate: r.startDate, eta: r.eta,
          totalUnits: r.targetQty || undefined, description: r.description || undefined,
          responsibleId: r.responsibleId || undefined,
        })
        // Each row lands just before Delivery, so drafts and the open row from there on shift with it.
        remapStageKeys(mid, k => (k >= csvAt + imported ? k + 1 : k))
        imported++
        // Drop the row once it is in, so a retry after a later failure cannot insert it twice.
        setTnaCsvRows(p => ({ ...p, [mid]: (p[mid] || []).filter(x => x !== r) }))
      }
      toast(`${imported} stage${imported !== 1 ? 's' : ''} imported`, 'success')
      setTnaCsvRows(p => ({ ...p, [mid]: [] }))
      setTnaCsvOpen(p => ({ ...p, [mid]: false }))
    } catch (e) {
      toast(`Imported ${imported} of ${rows.length}, then stopped: ${e?.message || 'error'}. The ${imported} that went in are removed from the list, so importing again only retries the rest.`, 'error')
    } finally { setTnaCsvImporting(null) }
  }

  const order = (orders || []).find(o => o.id === orderId)
  const runs = runsOf(order, orders)   // the style's runs, newest first: the first order of it and each replen

  const currentStageData = useMemo(() => {
    if (!sgTarget || !order) return null
    const asgn = order.assignments.find(a => String(a.mid) === String(sgTarget))
    return asgn?.stages?.[sgIndex] || null
  }, [order, sgTarget, sgIndex])

  // A hook, so it must sit above the early returns below: dropping this style removes the order from state, and
  // a render that returns early with fewer hooks than the one before it crashes the page.
  const postingNotes = useRef(new Set())

  if (loading) return <LoadingScreen />
  if (!order) return null

  // Dropping a style: the server keeps the permanent record, then the page says so and goes back.
  const confirmDrop = async (id, reason) => {
    const name = `${order.product}${order.styleNumber ? ` (${order.styleNumber})` : ''}`
    await deleteOrder(id, reason)
    toast(`${name} is dropped. A full copy is kept on the Audit Log page.`, 'success', 6000)
    setShowDelete(false)
    onBack()
  }

  // Buyers can own approval steps, so the order's own buyer is a valid choice too. Without it a
  // buyer-owned stage showed as "Unassigned" and saving the dialog would have cleared the owner.
  const responsibleUsers = users.filter(u => u.isActive && (u.role === 'admin' || u.role === 'manufacturer' || (u.role === 'buyer' && String(u.id) === String(order.buyerId))))

  const effectiveMid = selectedMid || (order.assignments?.length === 1 ? String(order.assignments[0]?.mid) : null)
  const selectedAsgn = order.assignments?.find(a => String(a.mid) === effectiveMid) || null

  const orderDocs = docs.filter(d => String(d.orderId) === String(order.id) && d.isActive !== false)
  // The style's papers filed on its other runs (tech pack, size chart, lab dips, test reports): shown on this run too.
  const styleDocs = carriedDocs(order, runs, docs)
  const bomFrom = styleBomRun(order, runs)
  const runName = id => { const r = runs.find(x => x.id === id); return r ? runLabel(r, masterOrders).split(' · ')[0] : id }
  const mfrDocs = docs.filter(d => d.mfrId && d.stageIndex == null && (order.assignments || []).some(a => String(a.mid) === String(d.mfrId)) && d.isActive !== false)
  const txnDocs = effectiveMid
    ? orderDocs.filter(d => d.stageIndex == null || String(d.mfrId || '') === effectiveMid)
    : orderDocs
  const stageDocs = effectiveMid
    ? orderDocs.filter(d => d.stageIndex != null && String(d.mfrId || '') === effectiveMid)
    : []

  const resetUpload = () => { setUf({ type: 'PO', name: '', issuer: currentUser?.role === 'admin' ? 'Tradio' : (currentUser?.company || ''), issueDate: getToday(), expiryDate: '' }); setFileData(null); setFileErr('') }

  // ── Stage Dates Adjustment ──
  // A stored date that will not parse (legacy data) shows as blank instead of crashing the whole dialog.
  const dateToInput = d => { if (d === 'NA') return 'NA'; if (!d) return ''; const t = new Date(d); return isNaN(t.getTime()) ? '' : t.toISOString().slice(0, 10) }

  const openEtaAdjust = (mfrId) => {
    const asgn = order.assignments.find(a => String(a.mid) === String(mfrId))
    setEtaTarget(mfrId)
    setStartValues((asgn?.stages || []).map(s => dateToInput(s.startDate)))
    setEtaValues((asgn?.stages || []).map(s => dateToInput(s.eta)))
    setResponsibleValues((asgn?.stages || []).map(s => s.responsibleId || ''))
    setTotalUnitsValues((asgn?.stages || []).map(s => s.totalUnits?.toString() || ''))
    setDescriptionValues((asgn?.stages || []).map(s => s.description || ''))
    setRemoveMarks(new Set())
    setShowEta(true)
  }

  const submitEtaAdjust = async () => {
    setSaving(true)
    try {
      const asgn = order.assignments.find(a => String(a.mid) === String(etaTarget))
      const stageCount = asgn?.stages?.length || 0
      const respChanges = []
      // Every changed stage goes in ONE request. The server checks all of them first and writes
      // them together, so a bad value on stage 14 can no longer leave stages 1 to 13 saved while the
      // dialog reports a failure (and the old loop could exhaust the update rate limit).
      const rows = []
      for (let i = 0; i < stageCount; i++) {
        const stage = asgn?.stages?.[i]
        const oldStart = dateToInput(stage?.startDate)
        const oldEta = dateToInput(stage?.eta)
        const oldResponsible = stage?.responsibleId || ''
        const oldTotalUnits = stage?.totalUnits?.toString() || ''
        const oldDescription = stage?.description || ''
        const startChanged = startValues[i] !== oldStart
        const etaChanged = etaValues[i] !== oldEta
        const responsibleChanged = (responsibleValues[i] || '') !== oldResponsible
        const totalUnitsChanged = (totalUnitsValues[i] || '') !== oldTotalUnits && (totalUnitsValues[i] || '').trim() !== ''
        const descriptionChanged = (descriptionValues[i] || '') !== oldDescription
        if (removeMarks.has(i)) continue // removed below; editing it first would be wasted work
        if (startChanged || etaChanged || responsibleChanged || totalUnitsChanged || descriptionChanged) {
          const row = { index: i }
          if (startChanged) row.startDate = startValues[i] === 'NA' ? 'NA' : startValues[i] || null
          if (etaChanged) row.eta = etaValues[i] === 'NA' ? 'NA' : etaValues[i] || null
          if (responsibleChanged) {
            row.responsibleId = responsibleValues[i] || null
            // A step given to the customer must be one they can close (see kindForCustomerOwner).
            if (row.responsibleId && String(row.responsibleId) === String(order.buyerId)) Object.assign(row, kindForCustomerOwner(stage))
          }
          if (totalUnitsChanged) row.totalUnits = parseInt(totalUnitsValues[i], 10)
          if (descriptionChanged) row.description = descriptionValues[i] || ''
          rows.push(row)
          if (responsibleChanged && stage?.name) respChanges.push({ stageName: stage.name, responsibleId: responsibleValues[i] || null, role: responsibleUsers.find(u => u.id === responsibleValues[i])?.role || null })
        }
      }
      if (rows.length > 0) await bulkUpdateStages(order.id, etaTarget, rows)

      // Steps marked not applicable come out of this style's plan, so the matrix shows NA for them.
      // Highest index first: each removal shifts the steps after it down by one.
      const removals = [...removeMarks].sort((a, b) => b - a)
      const removedNames = []
      let removeError = null
      for (const i of removals) {
        try { await ordersApi.removeStage(order.id, etaTarget, i); removedNames.push(asgn.stages[i]?.name) }
        catch (err) { removeError = `${asgn.stages[i]?.name || `Step ${i + 1}`}: ${err?.message || 'could not be removed'}`; break }
      }

      if (rows.length > 0 || removedNames.length > 0) await refreshOrders()
      if (removeError) {
        toast(`${rows.length ? 'Changes saved, but a' : 'A'} step was not removed. ${removeError}`, 'error')
        return // keep the dialog open so nothing else is lost
      }
      if (rows.length > 0 || removedNames.length > 0) {
        const parts = []
        if (rows.length) parts.push(`${rows.length} step${rows.length > 1 ? 's' : ''} updated`)
        if (removedNames.length) parts.push(`${removedNames.length} marked not applicable`)
        toast(parts.join(', '), 'success')
      } else {
        toast('No changes to save', 'info')
      }
      setShowEta(false)

      // Offer to copy responsibility changes to matching-named stages on sibling
      // orders under the same master order, if any exist.
      if (respChanges.length > 0 && order.masterOrderId) {
        const hasSiblings = orders.some(o => o.masterOrderId === order.masterOrderId && o.id !== order.id)
        if (hasSiblings) {
          setPendingRespChanges(respChanges)
          setShowApplyAll(true)
        }
      }
    } catch (err) {
      toast(err?.message || 'Failed to update stage dates', 'error')
    } finally { setSaving(false) }
  }

  // Copies pendingRespChanges (this order's just-saved responsibility assignments)
  // onto every other order sharing the same master order, matched by stage name
  // (stage sets can differ per order/style, so index-matching would be unsafe).
  const applyResponsibilityToMasterOrder = async () => {
    setSaving(true)
    try {
      const siblings = orders.filter(o => o.masterOrderId === order.masterOrderId && o.id !== order.id)
      let updateCount = 0
      const failed = []
      for (const sib of siblings) {
        for (const sAsgn of (sib.assignments || [])) {
          const rows = []
          ;(sAsgn.stages || []).forEach((sStage, idx) => {
            const match = pendingRespChanges.find(c => c.stageName.trim().toLowerCase() === (sStage.name || '').trim().toLowerCase())
            if (!match) return
            // By role, never the raw id: Factory A's id on Factory B's split would give A access to it.
            const owner = ownerForSplit(match.responsibleId ? { id: match.responsibleId, role: match.role } : null, sib, sAsgn)
            if ((sStage.responsibleId || null) !== (owner || null))
              rows.push({ index: idx, responsibleId: owner })
          })
          if (rows.length === 0) continue
          // One atomic request per split, not one per stage.
          try { await bulkUpdateStages(sib.id, sAsgn.mid, rows); updateCount += rows.length }
          catch (err) { failed.push(`${sib.id}: ${err?.message || 'failed'}`) }
        }
      }
      if (failed.length) toast(`Applied to ${updateCount} stage(s), but ${failed.length} order(s) failed: ${failed[0]}`, 'warning')
      await refreshOrders()
      if (!failed.length) toast(updateCount > 0 ? `Responsibility applied to ${updateCount} stage(s) across ${siblings.length} order(s)` : 'No matching stages found on other orders', 'success')
    } catch (err) {
      toast(err?.message || 'Failed to apply to other orders', 'error')
    } finally {
      setSaving(false)
      setShowApplyAll(false)
      setPendingRespChanges([])
    }
  }

  // ── Stage updates thread + materials checklist (expand row) ──
  const submitStageUpdateNote = async (mfrId, stageIndex) => {
    const key = `${mfrId}:${stageIndex}`
    const text = (updateDrafts[key] || '').trim()
    if (!text) return
    // Enter pressed twice, or Enter then a click, must post once. The draft is only cleared after
    // the request returns, so without this both passes read the same text.
    if (postingNotes.current.has(key)) return
    postingNotes.current.add(key)
    try {
      await addStageUpdate(order.id, mfrId, stageIndex, text)
      setUpdateDrafts(d => ({ ...d, [key]: '' }))
    } catch (err) {
      toast(err?.message || 'Failed to add update', 'error')
    } finally {
      postingNotes.current.delete(key)
    }
  }

  const removeChecklistItem = async (mfrId, stageIndex, itemIndex) => {
    try { await removeStageItem(order.id, mfrId, stageIndex, itemIndex) }
    catch (err) { toast(err?.message || 'Could not remove the item', 'error') }
  }

  // Checklist items — the deliverables a step actually produces (three lab dips,
  // one per colourway). Generating from the order's colourway list beats typing
  // the same colour names onto every per-colour step.
  const generateItemsFromColourways = async (mfrId, stageIndex, stageName) => {
    try {
      await addStageItem(order.id, mfrId, stageIndex, { name: stageName, fromColourways: true })
    } catch (err) {
      toast(err?.message || 'Could not create checklist items', 'error')
    }
  }

  const toggleStageItem = async (mfrId, stageIndex, lineIndex, current) => {
    try {
      await updateStageItem(order.id, mfrId, stageIndex, lineIndex, { status: current === 'done' ? 'pending' : 'done' })
    } catch (err) {
      toast(err?.message || 'Could not update item', 'error')
    }
  }

  const emptyMaterialDraft = { name: '', requiredQty: '', unit: '', supplier: '', poNumber: '', expectedDate: '' }
  const submitAddMaterial = async (mfrId, stageIndex) => {
    const key = `${mfrId}:${stageIndex}`
    const draft = materialDrafts[key] || emptyMaterialDraft
    if (!draft.name.trim() || !draft.requiredQty) return
    try {
      await addStageMaterial(order.id, mfrId, stageIndex, {
        name: draft.name.trim(), requiredQty: draft.requiredQty, unit: draft.unit,
        supplier: draft.supplier, poNumber: draft.poNumber, expectedDate: draft.expectedDate || null,
      })
      setMaterialDrafts(d => ({ ...d, [key]: emptyMaterialDraft }))
    } catch (err) {
      toast(err?.message || 'Failed to add material', 'error')
    }
  }

  const advanceMaterialStatus = async (mfrId, stageIndex, lineIndex, currentStatus) => {
    const next = currentStatus === 'pending' ? 'ordered' : currentStatus === 'ordered' ? 'received' : 'pending'
    try {
      await updateStageMaterial(order.id, mfrId, stageIndex, lineIndex, { status: next })
    } catch (err) {
      toast(err?.message || 'Failed to update material', 'error')
    }
  }

  const deleteMaterial = async (mfrId, stageIndex, lineIndex) => {
    try {
      await removeStageMaterial(order.id, mfrId, stageIndex, lineIndex)
    } catch (err) {
      toast(err?.message || 'Failed to delete material', 'error')
    }
  }

  // ── Material PO attachment ──
  const openMaterialPoUpload = (mfrId, stageIndex, lineIndex) => {
    setMpMfrId(mfrId)
    setMpStageIdx(stageIndex)
    setMpLineIdx(lineIndex)
    setMpFile(null)
    setMpFileErr('')
    setShowMaterialPo(true)
  }

  const submitMaterialPo = async () => {
    if (!mpFile) { setMpFileErr('Please select a file.'); return }
    setSaving(true)
    try {
      const asgn = order.assignments.find(a => String(a.mid) === String(mpMfrId))
      const material = asgn?.stages?.[mpStageIdx]?.materials?.[mpLineIdx]
      await uploadDoc({
        type: 'material_po', name: material?.name ? `${material.name} - PO` : 'Material PO',
        orderId: order.id, mfrId: mpMfrId, stageIndex: mpStageIdx, materialLineIndex: mpLineIdx,
        ...fileUploadPayload(mpFile),
      })
      toast('PO document attached', 'success')
      setShowMaterialPo(false)
    } catch (err) {
      toast(err?.message || 'Failed to attach PO document', 'error')
    } finally { setSaving(false) }
  }

  // ── Status Override ──
  const openStatusOverride = (mfrId, currentStatus) => {
    setStTarget(mfrId)
    setStStatus(currentStatus === 'Delayed' ? 'Processing' : currentStatus)   // Delayed is never set by hand
    setStNote('')
    setShowSt(true)
  }

  const submitStatusOverride = async () => {
    if (!stNote.trim()) return
    setSaving(true)
    try {
      await updateAssignment(order.id, stTarget, stStatus, `[Admin Override] ${stNote}`)
      toast(`Status updated to "${stStatus}"`, 'success')
      setShowSt(false)
    } catch (e) {
      toast(e?.message || 'Failed to update status', 'error')
    } finally { setSaving(false) }
  }

  // ── Stage Override ──
  const openStageOverride = (mfrId, stageIndex = 0) => {
    const asgn = order.assignments.find(a => String(a.mid) === String(mfrId))
    setSgTarget(mfrId)
    setSgIndex(stageIndex)
    setSgUnits(asgn?.stages?.[stageIndex]?.unitsDone?.toString() || '0')
    setSgNote('')
    setShowStage(true)
  }

  const submitStageOverride = async () => {
    if (!sgNote.trim()) return
    setSaving(true)
    try {
      const units = parseInt(sgUnits) || 0
      await updateStage(order.id, sgTarget, sgIndex, {
        unitsDone: units,
        note: `[Admin Override] ${sgNote}`,
        override: true,
      })
      toast('Stage progress updated', 'success')
      setShowStage(false)
    } catch (err) {
      toast(err?.message || 'Failed to update stage', 'error')
    } finally { setSaving(false) }
  }

  // ── Update Stage modal — opens the shared QuickStageModal ──
  const openUpdateStage = (mfrId, stageIndex) => setQuickStage({ mfrId, stageIndex })

  // ── Doc Upload ──
  const submitDoc = async () => {
    if (!fileData) { setFileErr('Please select a file.'); return }
    setSaving(true)
    try {
      await uploadDoc({ ...uf, expiryDate: uf.expiryDate || null, orderId: order.id, mfrId: null, ...fileUploadPayload(fileData) })
      toast('Document uploaded', 'success')
      setShowUp(false); resetUpload()
    } catch {
      toast('Failed to upload document', 'error')
    } finally { setSaving(false) }
  }

  // ── Stage Doc Upload ──
  // Document Name defaults to the stage's own name (e.g. "Lab Dip Approval")
  // rather than starting blank — before this, whatever the uploader typed
  // showed up as the evidence name, which drifted into inconsistent/"random"
  // names across otherwise-identical stages. Still freely editable.
  const stageNameFor = (mfrId, stageIdx) =>
    order.assignments.find(a => String(a.mid) === String(mfrId))?.stages?.[stageIdx]?.name || `Stage ${stageIdx + 1}`

  const openStageDocUpload = (mfrId, stageIdx) => {
    const types = evidenceTypesFor(stageIdx, order.assignments.find(a => String(a.mid) === String(mfrId))?.stages)
    setSdMfrId(mfrId)
    setSdStageIdx(stageIdx)
    setSdItems([{ type: types[0]?.v || '', name: stageNameFor(mfrId, stageIdx), file: null, notes: '', fileErr: '' }])
    setSdErr('')
    setShowStageDocs(true)
  }

  const updateSdItem = (idx, patch) => setSdItems(prev => prev.map((item, i) => i === idx ? { ...item, ...patch } : item))

  const addSdItem = () => {
    const types = evidenceTypesFor(sdStageIdx, order.assignments.find(a => String(a.mid) === String(sdMfrId))?.stages)
    setSdItems(prev => [...prev, { type: types[0]?.v || '', name: stageNameFor(sdMfrId, sdStageIdx), file: null, notes: '', fileErr: '' }])
  }

  const removeSdItem = (idx) => setSdItems(prev => prev.filter((_, i) => i !== idx))

  const submitStageDoc = async () => {
    // Stage evidence: file OR notes is sufficient (managed via SOP)
    // Validate from the current list, synchronously. (A flag set inside a setState updater is not
    // guaranteed to have run by the time the next line reads it.)
    const checked = sdItems.map(item => {
      if (!item.name.trim()) return { ...item, fileErr: 'Enter a document name.' }
      if (!item.file && !item.notes?.trim()) return { ...item, fileErr: 'Attach a file or add notes.' }
      return { ...item, fileErr: '' }
    })
    setSdItems(checked)
    if (checked.some(i => i.fileErr)) return
    setSaving(true)
    let saved = 0
    try {
      for (const item of checked) {
        await uploadDoc({
          type: item.type, name: item.name.trim(), issuer: null,
          issueDate: getToday(), expiryDate: null,
          orderId: order.id, mfrId: sdMfrId, stageIndex: sdStageIdx,
          notes: item.notes?.trim() || null,
          ...fileUploadPayload(item.file),
        })
        saved++
        // Drop each entry once it is saved, so a retry after a later failure cannot upload it twice.
        setSdItems(prev => prev.filter(x => x.name !== item.name || x.notes !== item.notes || x.file !== item.file))
      }
      toast(`${saved} stage evidence entr${saved > 1 ? 'ies' : 'y'} saved`, 'success')
      setShowStageDocs(false)
    } catch (e) {
      toast(`${saved ? `Saved ${saved}, then stopped: ` : ''}${e?.message || 'Failed to save stage evidence'}${saved ? '. The saved ones are removed from the list.' : ''}`, 'error')
    } finally { setSaving(false) }
  }

  // A factory is never offered the commercial papers (PO, invoice, cost sheet, terms), and only Tradio issues invoices
  // (the server enforces both).
  const orderDocTypes = [
    { v: 'PO', l: 'Purchase Order' }, { v: 'invoice', l: 'Invoice' },
    { v: 'cost_sheet', l: 'Cost Sheet' }, { v: 'RFQ', l: 'RFQ' },
    { v: 'terms', l: 'Terms & Conditions' },
  ].filter(t => caps.seePoInvoice || !COMMERCIAL_DOC_TYPES.includes(t.v)).filter(t => t.v !== 'invoice' || caps.uploadInvoices)
  const openDocUpload = type => { resetUpload(); setUf(u => ({ ...u, type })); setShowUp(true) }
  // Product photos are added in Documents & Assets: open that row and bring it into view.
  const openProductPhotos = () => { setExpandedDocKey('image'); setTimeout(() => document.getElementById('doc-row-image')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60) }
  // Unsent notes, new material lines and the open row are keyed by a step's position, so they follow the step when it
  // moves or when a step is inserted before it.
  const remapStageKeys = (mid, to) => {
    const re = k => { const [m, s] = String(k).split(':'); return m === String(mid) && /^\d+$/.test(s || '') ? `${m}:${to(Number(s))}` : k }
    const remap = obj => Object.fromEntries(Object.entries(obj).map(([k, v]) => [re(k), v]))
    setUpdateDrafts(remap); setMaterialDrafts(remap)
    setExpandedStage(k => (k ? re(k) : k))
  }
  const doMoveStage = async (mid, i, dir) => {
    setMovingStage(true)
    const j = dir === 'up' ? i - 1 : i + 1
    try { await moveStage(order.id, mid, i, dir); remapStageKeys(mid, k => (k === i ? j : k === j ? i : k)) }
    catch (e) { toast(typeof e === 'string' ? e : (e?.message || 'Could not move the step'), 'error') }
    finally { setMovingStage(false) }
  }

  // The same rule as every other screen (constants.js): one factory on hold does not put the style on hold.
  const overallStatus = () => styleStatus(order)

  // Only a manufacturer marked live in Partners can be given a style (the server enforces it too).
  const mfrUsers = users.filter(u => u.role === 'manufacturer' && u.isActive && u.live)
  const refDocLabels = { measurements: 'Measurements', bom: 'BOM (Bill of Materials)', tech_pack: 'Tech Pack', pattern: 'Patterns', lab_dip: 'Lab Dip Receipts', test_report: 'Test Reports (FPT/GPT)' }

  const uploadRefDoc = async (type) => {
    const file = refDocFiles[type]
    if (!file) return
    if (type === 'measurements' && !measurementLabel) { toast('Choose what this measurement sheet is first', 'error'); return }
    setRefDocUploading(type)
    try {
      await uploadDoc({
        // The file keeps the name it was sent with (FYL-SS26-WDR-4010.xlsx), so it can be found again.
        type, name: file.name || `${refDocLabels[type]}, ${order.id}`, issuer: '', issueDate: getToday(),
        expiryDate: null, orderId: order.id, mfrId: null,
        ...(type === 'measurements' ? { measurementLabel } : {}),
        ...fileUploadPayload(file),
      })
      setRefDocFiles(p => ({ ...p, [type]: null }))
      if (type === 'measurements') setMeasurementLabel(defaultMeasurementLabel)
      toast(`${refDocLabels[type]} uploaded`, 'success')
    } catch (e) {
      toast(typeof e === 'string' ? e : (e?.message || 'Upload failed'), 'error')
    } finally { setRefDocUploading(null) }
  }


  // ── Amazon-PDP-style summary: hero (image / facts / actions), a spec
  // table, and a documents checklist that always shows Pending vs Uploaded.
  // Shared by the unassigned and assigned states so a style's own data never
  // disappears or gets reshuffled depending on whether a manufacturer exists.
  const renderSummary = ({ unassigned }) => {
    const heroImgUrl = order.imageDataUrl || order.imageUrl
    // The style's gallery: every product photo, the main one first, each labelled with the colourway it shows. A style
    // from before photos shows its one product photo.
    const cwByName = Object.fromEntries((order.colourways || []).map(c => [c.name, c]))
    const gallery = (order.photos || []).length > 0
      ? order.photos.map(p => ({ src: p.image, colourway: p.colourway || '', label: p.colourway || order.product, accent: cwByName[p.colourway] ? swatchHex(cwByName[p.colourway], resolveNamedColor) : null }))
      : heroImgUrl ? [{ src: heroImgUrl, colourway: '', label: order.product }] : []
    const planNames = (order.assignments || []).flatMap(a => (a.stages || []).map(st => st.name)).join(' | ')
    const refDocNeeded = type => type === 'lab_dip' ? (/lab\s*dip/i.test(planNames) || orderDocs.some(d => d.type === type) || styleDocs.some(d => d.type === type))
      : type === 'test_report' ? (/\b(fpt|gpt)\b|test/i.test(planNames) || orderDocs.some(d => d.type === type) || styleDocs.some(d => d.type === type)) : true
    const checklist = [
      {
        key: 'image', label: gallery.length > 1 ? `Product Images (${gallery.length})` : 'Product Image', uploaded: !!heroImgUrl, canUpload: caps.uploadProductPhoto,
        preview: heroImgUrl ? <img src={heroImgUrl} alt="" style={{ width: 36, height: 36, borderRadius: 6, objectFit: 'cover' }} /> : null,
      },
      ...Object.keys(refDocLabels).filter(refDocNeeded).map(type => {
        // The style's own files. A workbook recorded with the quality module is not listed as a file: it shows under
        // "Measured garments" in the same folder, with its stage, size and result.
        const typeDocs = [...orderDocs.filter(d => d.type === type && !d.measurementSessionId), ...styleDocs.filter(d => d.type === type)]
        const doc = typeDocs[0]
        const uploadProps = type === 'pattern' ? PATTERN_FILE_PROPS : type === 'measurements' ? MEASUREMENTS_FILE_PROPS : {}
        return {
          key: type, label: refDocLabels[type], uploaded: !!doc || (type === 'bom' && (!!order.bom || !!bomFrom)), doc, docs: typeDocs, uploadProps, canUpload: caps.uploadReferenceDocs,
          file: refDocFiles[type], err: refDocErrs[type], uploading: refDocUploading === type,
          onFile: f => setRefDocFiles(p => ({ ...p, [type]: f })),
          onErr: e => setRefDocErrs(p => ({ ...p, [type]: e })),
          onUpload: () => uploadRefDoc(type),
        }
      }),
    ]
    const pendingCount = checklist.filter(c => !c.uploaded).length
    const docChip = (ok, text) => (
      <span style={{ fontSize: 11, fontWeight: 800, padding: '2px 9px', borderRadius: 10, whiteSpace: 'nowrap', flexShrink: 0, ...(ok ? { background: '#dcfce7', color: '#166534', border: '1px solid #86efac' } : { background: '#ffedd5', color: '#9a3412', border: '1px solid #fdba74' }) , display: 'inline-flex', alignItems: 'center', gap: 3 }}>{ok && <Check size={10} />}{text}</span>
    )
            const refTypes = Object.keys(refDocLabels)
            // The customer PO filed on the master order shows in every style under it.
            const poDocs = [...orderDocs.filter(d => d.stageIndex == null && PO_INVOICE_DOC_TYPES.includes(d.type)),
              ...(docs || []).filter(d => d.isActive !== false && !d.orderId && order.masterOrderId && d.masterOrderId === order.masterOrderId && PO_INVOICE_DOC_TYPES.includes(d.type))]
            const deliveryDocs = deliveryDocsOf(orders, orderDocs)
            const otherDocs = orderDocs.filter(d => d.stageIndex == null && !refTypes.includes(d.type) && !PO_INVOICE_DOC_TYPES.includes(d.type) && d.type !== 'dispatch_docs')
            // Delivery papers are filed on the Delivery step of the split they ship, so uploading needs one split.
            const dAsgn = order.assignments?.find(a => String(a.mid) === effectiveMid) || null
            const deliveryIdx = dAsgn ? (dAsgn.stages || []).findIndex(st => st.isDelivery) : -1
            const mayUploadDelivery = caps.uploadDeliveryDocs && deliveryIdx >= 0 && (!caps.isMfr || String(dAsgn.mid) === String(currentUser.id))
            // A folder is a row like any other in this grid: same card, same height, same status chip, chevron last. It is
            // folded away until opened; the header says what is inside and the Upload button stays in reach.
            const folder = (key, title, docsIn, action, empty, hint) => {
              const open = !!openFolders[key]
              const toggle = () => setOpenFolders(p => ({ ...p, [key]: !p[key] }))
              const filed = docsIn.length > 0
              return (
                <div key={key} style={{ gridColumn: open ? '1 / -1' : undefined, border: `1px solid ${T.border}`, borderLeft: `4px solid ${filed ? '#16a34a' : '#f59e0b'}`, borderRadius: 10, background: T.surface, minWidth: 0, overflow: 'hidden' }}>
                  <div role="button" tabIndex={0} aria-expanded={open} onClick={toggle} onKeyDown={activateOnKey(toggle)}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0 14px', minHeight: 56, cursor: 'pointer' }}>
                    <span style={{ fontSize: 13, fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap' }}>{title}</span>
                    <span style={{ flex: 1 }} />
                    {docChip(filed, filed ? `${docsIn.length} filed` : 'Pending')}
                    <ChevronRight size={14} color="#475569" style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s', flexShrink: 0 }} />
                  </div>
                  {open && (
                    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 6, borderTop: `1px solid ${T.border}` }}>
                      {action && <div>{action}</div>}
                      {docsIn.length === 0
                        ? <div style={{ fontSize: 12, fontWeight: 600, color: '#334155', padding: '6px 4px' }}>{empty}</div>
                        : docsIn.map((d, i) => {
                          // The PO folder holds the style's own papers first, then the master order's (one PO for the whole
                          // buy); each kind gets a heading once both are there.
                          const ofBuy = !d.orderId && !!d.masterOrderId
                          const mixed = docsIn.some(x => !x.orderId && x.masterOrderId) && docsIn.some(x => x.orderId)
                          const heading = mixed && (i === 0 || ofBuy !== (!docsIn[i - 1].orderId && !!docsIn[i - 1].masterOrderId))
                          return (
                            <Fragment key={d.id}>
                              {heading && <div style={{ fontSize: 10.5, fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.06em', padding: '4px 4px 0' }}>{ofBuy ? 'For the whole master order' : 'For this style'}</div>}
                              <DocCard doc={d} users={users} onGetData={getDocData} compact />
                            </Fragment>
                          )
                        })}
                      {hint && <div style={{ fontSize: 11, color: '#475569', padding: '2px 4px' }}>{hint}</div>}
                    </div>
                  )}
                </div>
              )
            }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* A coordinator on the factory floor gets the essentials first; the full page follows, read only. */}
        {caps.isCoord && <CoordinatorOrderTop order={order} factoryId={effectiveMid || initialMid} onNextProduct={onBack} detailsOpen onToggleDetails={() => setCoordDetails(false)} />}
        {/* ── Page header: identity + actions ── */}
        <FlexRow style={{ flexWrap: 'wrap' }} gap={10}>
          {!qcView && <Btn variant="secondary" size="sm" onClick={onBack} icon={<ArrowLeft size={13} />}>Back</Btn>}
          {order.masterOrderId && onOpenMo && (() => {
            const mo = (masterOrders || []).find(m => m.id === order.masterOrderId)
            return (
              <button onClick={() => onOpenMo(order.masterOrderId)} title="Open the master order page"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, padding: '4px 10px', borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.primaryDeep, cursor: 'pointer', fontFamily: 'inherit' }}>
                <Folder size={13} /> {mo?.orderName || order.masterOrderId} <ChevronRight size={12} />
              </button>
            )
          })()}
          {order.phase === 'development' && <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 10px', borderRadius: 10, background: '#ede9fe', color: '#5b21b6', border: '1px solid #c4b5fd' }}>{PHASE_LABEL.development}</span>}
          {order.phase === 'replen' && <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 10px', borderRadius: 10, background: '#ccfbf1', color: '#0f766e', border: '1px solid #5eead4' }}>{PHASE_LABEL.replen}</span>}
          <div style={{ flex: 1 }} />
          {!unassigned && order.assignments?.length > 1 && (
            <Btn variant="secondary" size="sm" onClick={() => setSelectedMid(null)} icon={<ArrowLeftRight size={13} />}>All splits</Btn>
          )}
          {/* The customer's SOP opens in a window: Tradio, the factory making the style and the customer itself. */}
          <SopLink order={order} />
          {/* Only a delivered style can be reordered. A customer orders it for review; Tradio adds it straight away. */}
          {caps.orderReplen && replenEligible(order) && <Btn variant="secondary" size="sm" onClick={() => setReplenOpen(true)} icon={<RefreshCw size={13} />}>{caps.isBuyer ? 'Order replen' : 'Add replen'}</Btn>}
          {replenOpen && <ReplenRequestModal preselect={[order.id]} admin={!caps.isBuyer} buyerId={order.buyerId} onClose={() => setReplenOpen(false)}
            onSent={r => { setReplenOpen(false); if (r?.created?.length === 1) onOpenOrder?.(r.created[0].id) }} />}
          {caps.escalate && <Btn variant="secondary" size="sm" onClick={() => setEscalation('')} icon={<ShieldAlert size={13} />}>Escalate</Btn>}
          {escalation !== null && (
            <Modal title="Escalate this style" subtitle={`${order.product} · ${order.id}`} onClose={() => !escalating && setEscalation(null)} size="sm">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ fontSize: 13, color: T.text, lineHeight: 1.5 }}>Tradio's master admins are told at once, in the app and by email. Say what is wrong and what you need.</div>
                <Textarea label="What needs attention? *" value={escalation} onChange={e => setEscalation(e.target.value)} rows={4} maxLength={1000} placeholder="e.g. The PP sample is two weeks late and we have not heard why" />
                <FlexRow justify="flex-end" gap={8}>
                  <Btn variant="secondary" disabled={escalating} onClick={() => setEscalation(null)}>Cancel</Btn>
                  <Btn disabled={escalating || !escalation.trim()} onClick={sendEscalation}>{escalating ? 'Sending…' : 'Escalate'}</Btn>
                </FlexRow>
              </div>
            </Modal>
          )}
          {caps.editOrders && <Btn variant="secondary" size="sm" onClick={() => setShowEdit(true)} icon={<Pencil size={13} />}>Edit Style</Btn>}
          {/* One place for where the style stands: status (every split at once), stage, and dropping it. */}
          <StyleStatusMenu order={order}
            canStatus={(order.assignments || []).length > 0 && order.assignments.every(a => canSetAssignmentStatus(currentUser, a))}
            canStage={caps.editOrders && currentUser.role !== 'manufacturer'} canDrop={caps.deleteOrders}
            onPromote={() => setPromoteOpen(true)} onDrop={() => setShowDelete(true)} />
        </FlexRow>

        {/* ── Style spec sheet — modelled on the paper swatch/trim card that
            pins to a sample garment: photo + tear line, then a ruled spec
            table (mono labels, like a measurement chart) and real colour
            chips instead of a loose grid of stats. ── */}
        <Card pad={false}>
          <div style={{ display: 'flex', flexWrap: 'wrap' }}>
            {/* Photo + tear line */}
            <div style={{ display: 'flex', flexShrink: 0 }}>
              <div style={{ width: gallery.length ? 'auto' : 128, padding: 18, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                {gallery.length > 0 ? <StyleGallery photos={gallery} index={galleryIdx} onIndex={setGalleryIdx} /> : (
                <div onClick={caps.uploadProductPhoto ? openProductPhotos : undefined} role={caps.uploadProductPhoto ? 'button' : undefined} tabIndex={caps.uploadProductPhoto ? 0 : undefined} onKeyDown={caps.uploadProductPhoto ? activateOnKey(openProductPhotos) : undefined}
                  title={caps.uploadProductPhoto ? 'Add product photos' : undefined}
                  style={{ width: 92, height: 92, borderRadius: 6, overflow: 'hidden', background: '#f8fafc', border: `1px solid ${T.border}`, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: caps.editOrders ? 'pointer' : 'default' }}>
                  {heroImgUrl ? (
                    <img src={heroImgUrl} alt={order.product} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    <ImageIcon size={22} color={T.textLight} />
                  )}
                </div>
                )}
                {unassigned
                  ? <span style={{ fontSize: 10, fontWeight: 800, color: T.textLight, background: '#f1f5f9', padding: '2px 8px', borderRadius: 999, letterSpacing: '0.06em' }}>TBD</span>
                  : <Badge status={overallStatus()} />}
              </div>
              <div style={{ width: 0, borderLeft: `1px dashed ${T.border}`, margin: '18px 0' }} />
            </div>

            {/* Spec sheet */}
            <div style={{ flex: '1 1 420px', padding: '18px 22px', minWidth: 300 }}>
              <h1 style={{ fontSize: 26, fontWeight: 800, color: T.info, margin: '0 0 10px', lineHeight: 1.15, letterSpacing: '-0.01em' }}>
                {order.product}
              </h1>
              {/* The style's names side by side: the customer's ID, the brand, Tradio's ID (and what a replen reorders), one label and
                  value style for all of them. */}
              {/* One style, several runs: the first order of it and each replen. Picking a run opens its plan, factory, size
                  breakup and papers; the style above stays the same. */}
              {runs.length > 1 && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 12px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 10, fontWeight: 700, color: T.textLight, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Run</span>
                  <select value={order.id} onChange={e => onOpenOrder?.(e.target.value)} aria-label="Run of this style"
                    style={{ fontFamily: 'inherit', fontSize: 13.5, fontWeight: 600, color: T.text, background: '#fff', border: `1px solid ${T.borderHover}`, borderRadius: 8, padding: '7px 10px', maxWidth: '100%', cursor: 'pointer' }}>
                    {runs.map(r => <option key={r.id} value={r.id}>{runLabel(r, masterOrders)}</option>)}
                  </select>
                  <span style={{ fontSize: 12, color: T.textMuted }}>{runs.length} runs of this style</span>
                </label>
              )}
              {caps.isAdmin && <ColourQuestions order={order} questions={unknownColours(order, runs)} onDone={() => Promise.all([refreshOrders(), refreshDocs()])} />}
              {(() => {
                const lbl = { display: 'block', fontSize: 10, fontWeight: 700, color: T.textLight, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 2 }
                const val = { fontSize: 14, fontWeight: 700, color: T.text, fontVariantNumeric: 'tabular-nums', letterSpacing: '0.01em', wordBreak: 'break-word' }
                const items = [
                  order.styleNumber && ['Customer Style ID', <span style={val}>{order.styleNumber}</span>],
                  order.brand && ['Brand', <span style={val}>{order.brand}</span>],
                  ['Tradio Style ID', <span style={val}>{order.id}</span>],
                  order.replenOf && runs.length < 2 && ['Replen of', onOpenOrder
                    ? <button onClick={() => onOpenOrder(order.replenOf)} style={{ ...val, background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', color: T.primaryDeep }}>{order.replenOf} <ArrowUpRight size={11} style={{ verticalAlign: -1 }} /></button>
                    : <span style={val}>{order.replenOf}</span>],
                ].filter(Boolean)
                return (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 28px', marginBottom: 4 }}>
                    {items.map(([label, value]) => <div key={label} style={{ minWidth: 0 }}><span style={lbl}>{label}</span>{value}</div>)}
                  </div>
                )
              })()}
              {currentUser?.role === 'buyer' ? <ProductLinkEditor key={order.id} order={order} /> : order.ecommerceLink && (
                /^https?:\/\//i.test(order.ecommerceLink)
                  ? <a href={order.ecommerceLink} target="_blank" rel="noopener noreferrer" style={{ display: 'block', marginTop: 4, fontSize: 11, fontWeight: 600, color: T.primaryDeep }}>{order.ecommerceLink} <ArrowUpRight size={11} style={{ verticalAlign: -1 }} /></a>
                  : <span style={{ display: 'block', marginTop: 4, fontSize: 11, color: T.textMuted }}>{order.ecommerceLink}</span>
              )}
              {order.techPackLink && (
                /^https?:\/\//i.test(order.techPackLink)
                  ? <a href={order.techPackLink} target="_blank" rel="noopener noreferrer" style={{ display: 'block', marginTop: 4, fontSize: 11, fontWeight: 600, color: T.primaryDeep }}>Tech pack: {order.techPackLink} <ArrowUpRight size={11} style={{ verticalAlign: -1 }} /></a>
                  : <span style={{ display: 'block', marginTop: 4, fontSize: 11, color: T.textMuted }}>Tech pack: {order.techPackLink}</span>
              )}

              {/* Ruled spec table */}
              <div className="grid-responsive-2" style={{ gap: 0, marginTop: 16, border: `1px solid ${T.border}`, borderRadius: 8, overflow: 'hidden' }}>
                {[
                  ['Category', order.category || '—'],
                  ['Season', order.season || '—'],
                  ['Buyer', order.buyerCompany ? `${order.buyerCompany}${order.buyerCode ? ` (${order.buyerCode})` : ''}` : '—'],
                  ['Quantity', order.totalQty ? `${order.totalQty.toLocaleString()} pcs` : 'Not set yet'],
                  // Promised: agreed with the customer. Expected: where the plan's Delivery step now lands.
                  ['Promised delivery', fmtDate(dueDates(order).promised)],
                  ['Expected delivery', <span key="exp" style={{ color: dueDates(order).slipped ? T.danger : undefined }}>{fmtDate(dueDates(order).expected)}</span>],
                  // A customer does not see the factories for now.
                  ...(currentUser?.role === 'buyer' ? [] : [['Factories', [...new Set((order.assignments || []).map(a => a.mfrCompany).filter(Boolean))].join(', ') || 'None yet']]),
                  ['Created', fmtDate(order.createdAt)],
                ].map(([label, value], i) => (
                  <div key={label} style={{ padding: '8px 12px', borderTop: i > 1 ? `1px solid ${T.border}` : 'none', borderLeft: i % 2 === 1 ? `1px solid ${T.border}` : 'none', background: i % 2 === 0 ? '#fbfcfe' : '#fff' }}>
                    <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 9, fontWeight: 700, color: T.textLight, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{label}</div>
                    <div style={{ fontSize: 14, fontWeight: 700, color: T.text, marginTop: 2 }}>{value}</div>
                  </div>
                ))}
              </div>

              {(order.colourways || []).length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 9, fontWeight: 700, color: T.textLight, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 7 }}>Colourways</div>
                  <FlexRow gap={8} style={{ flexWrap: 'wrap' }}>
                    {order.colourways.map(c => {
                      // The colour swatch, as always; a colourway with a photo also brings its slide up in the gallery.
                      const slide = gallery.findIndex(p => p.colourway === c.name)
                      const Tag = slide >= 0 ? 'button' : 'span'
                      return (
                        <Tag key={c.name} {...(slide >= 0 ? { onClick: () => setGalleryIdx(slide), title: `Show ${c.name} in the photos` } : {})}
                          style={{ display: 'inline-flex', alignItems: 'stretch', fontSize: 12, fontWeight: 700, color: T.text, background: '#fff', border: `1px solid ${slide >= 0 && slide === galleryIdx ? T.primaryDeep : T.border}`, borderRadius: 6, overflow: 'hidden', padding: 0, fontFamily: 'inherit', cursor: slide >= 0 ? 'pointer' : 'default' }}>
                          <span style={{ width: 8, background: swatchHex(c, resolveNamedColor), flexShrink: 0 }} />
                          <span style={{ padding: '5px 10px' }}>
                            {c.name}{c.code ? <span style={{ color: T.textLight, fontWeight: 500 }}> · {c.code}</span> : ''}
                          </span>
                        </Tag>
                      )
                    })}
                  </FlexRow>

                </div>
              )}

              {/* Pieces of each colour in each size, as the customer's order gives it. */}
              <SizeBreakupSection order={order} />

              {(order.fabricDetails || []).length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 9, fontWeight: 700, color: T.textLight, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 7 }}>Fabric</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {order.fabricDetails.map(fb => (
                      <div key={fb.name} style={{ fontSize: 12.5, color: T.text }}>
                        <span style={{ fontWeight: 700 }}>{fb.name}</span>
                        {[fb.composition, fb.gsm && `${fb.gsm} GSM`, fb.supplier].filter(Boolean).length > 0 && (
                          <span style={{ color: T.textMuted }}> - {[fb.composition, fb.gsm && `${fb.gsm} GSM`, fb.supplier].filter(Boolean).join(' · ')}</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </div>
          </div>
        </Card>

        {/* ── Documents & Assets — collapsed checklist; only the row you're
            working on expands, so 4 items cost 4 lines, not 4 dropzones. ── */}
        <Card>
          <FlexRow justify="space-between">
            <SectionLabel>Documents & Assets</SectionLabel>
            <span style={{ fontSize: 11, fontWeight: 700, color: pendingCount > 0 ? T.warning : T.successDeep }}>
              {pendingCount > 0 ? `${pendingCount} pending` : 'All uploaded'}
            </span>
          </FlexRow>
          <div className="grid-responsive-2" style={{ gap: 8, marginTop: 10, alignItems: 'start' }}>
            {checklist.map(item => {
              const isOpen = expandedDocKey === item.key
              return (
                // Spans both grid columns once open — a DocCard's action row
                // (View/Download/Edit/Delete) needs real width; squeezed into
                // one ~280px column it overlapped its own text instead of
                // wrapping cleanly.
                <div key={item.key} id={`doc-row-${item.key}`} style={{ gridColumn: isOpen ? '1 / -1' : undefined, border: `1px solid ${T.border}`, borderLeft: `4px solid ${item.uploaded ? '#16a34a' : '#f59e0b'}`, background: T.surface, borderRadius: 10, minWidth: 0, overflow: 'hidden' }}>
                  <div role="button" tabIndex={0} aria-expanded={isOpen}
                    onClick={() => setExpandedDocKey(isOpen ? null : item.key)} onKeyDown={activateOnKey(() => setExpandedDocKey(isOpen ? null : item.key))}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0 14px', minHeight: 56, cursor: 'pointer' }}>
                    {item.preview}
                    <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 800, color: '#0f172a' }}>{item.label}</span>
                    {docChip(item.uploaded, !item.uploaded ? 'Pending' : item.key === 'bom' && !item.doc ? (order.bom ? 'Checklist added' : 'From the style') : item.doc?.carriedFrom ? 'From the style' : 'Uploaded')}
                    <ChevronRight size={14} color="#475569" style={{ transform: isOpen ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s', flexShrink: 0 }} />
                  </div>
                  {isOpen && (
                    <div style={{ padding: 12, borderTop: `1px solid ${T.border}` }}>
                      {/* The checklist the coordinator ticks at the factory lives in this folder, above any BOM file. */}
                      {item.key === 'bom' && <BomSection order={order} inFolder styleFrom={bomFrom} styleFromName={bomFrom ? runName(bomFrom.id) : ''} />}
                      {/* The customer's blank FPT / GPT forms, to download, above this style's own reports. */}
                      {item.key === 'test_report' && <TestForms order={order} />}
                      {item.key === 'image' ? (
                        // Every product photo, its colourway, and the upload (the gallery shows exactly these).
                        <ProductPhotos order={order} canEdit={item.canUpload} />
                      ) : item.uploaded && item.doc ? (
                        (() => {
                          // One heading per step, the documents under it: the step is said once, not on every card.
                          const groups = []
                          for (const d of (item.docs || [item.doc])) {
                            const step = d.stageIndex != null ? stageNameForDoc(orders, d) : null
                            // A paper filed on another run of the style is listed under that run's name, after this run's own.
                            const key = d.carriedFrom ? `r${d.carriedFrom}` : d.stageIndex != null ? `s${d.stageIndex}` : 'product'
                            let g = groups.find(x => x.key === key)
                            if (!g) groups.push(g = { key, index: d.carriedFrom ? 1000 + groups.length : d.stageIndex ?? -1, label: d.carriedFrom ? `From ${runName(d.carriedFrom)}` : step || (d.stageIndex != null ? `Step ${d.stageIndex + 1}` : 'Uploaded to the product'), docs: [] })
                            g.docs.push(d)
                          }
                          groups.sort((a, b) => a.index - b.index)
                          return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                              {groups.map(g => (
                                <div key={g.key}>
                                  <FlexRow gap={8} style={{ marginBottom: 6 }}>
                                    <span style={{ fontSize: 11, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.07em' }}>{g.label}</span>
                                    <span style={{ fontSize: 10, fontWeight: 700, color: T.textMuted, background: '#f1f5f9', border: `1px solid ${T.border}`, borderRadius: 10, padding: '0 7px', lineHeight: '18px' }}>{g.docs.length}</span>
                                    <div style={{ flex: 1, height: 1, background: T.border }} />
                                  </FlexRow>
                                  {g.docs.map(d => <DocCard key={d.id} doc={d} users={users} onGetData={getDocData} stageName={g.label} compact />)}
                                </div>
                              ))}
                              {/* Garments measured with the quality module, under the sheets they were measured against. */}
                              {item.key === 'measurements' && <MeasuredSection order={order} factoryId={effectiveMid} inFolder />}
                              {item.canUpload && item.onFile && (
                                <div style={{ borderTop: `1px dashed ${T.border}`, paddingTop: 10 }}>
                                  <div style={{ fontSize: 11, fontWeight: 700, color: T.textMuted, marginBottom: 6 }}>Add a newer version (the earlier ones stay listed)</div>
                                  <FileUpload {...item.uploadProps} file={item.file} onFile={item.onFile} error={item.err} onError={item.onErr} />
                                  {item.key === 'measurements' && item.file && <div style={{ marginTop: 6 }}><MeasurementLabelSelect value={measurementLabel} onChange={setMeasurementLabel} /></div>}
                                  {item.file && <Btn size="sm" style={{ marginTop: 6 }} disabled={item.uploading || (item.key === 'measurements' && !measurementLabel)} onClick={item.onUpload}>{item.uploading ? 'Uploading...' : 'Upload'}</Btn>}
                                </div>
                              )}
                            </div>
                          )
                        })()
                      ) : !item.canUpload ? (
                        <div style={{ fontSize: 12, color: T.textMuted, padding: '4px 2px' }}>Not uploaded yet. {caps.isMfr ? 'The customer or Tradio uploads this.' : ''}</div>
                      ) : (
                        <>
                          <FileUpload {...item.uploadProps} file={item.file} onFile={item.onFile} error={item.err} onError={item.onErr} />
                          {item.key === 'measurements' && item.file && <div style={{ marginTop: 6 }}><MeasurementLabelSelect value={measurementLabel} onChange={setMeasurementLabel} /></div>}
                          {item.file && (
                            <Btn size="sm" style={{ marginTop: 6 }} disabled={item.uploading || (item.key === 'measurements' && !measurementLabel)} onClick={item.onUpload}>
                              {item.uploading ? 'Uploading…' : `Upload ${item.label}`}
                            </Btn>
                          )}
                        </>
                      )}
                      {item.key === 'measurements' && !(item.uploaded && item.doc) && <MeasuredSection order={order} factoryId={effectiveMid} />}
                    </div>
                  )}
                </div>
              )
            })}
            {/* The two folders are rows of this same grid: PO and Invoice (Tradio and the customer only) and Delivery
                documents (packing lists and the like, which the factory that ships also sees). */}
            {caps.seePoInvoice && folder(
              'po', 'PO and Invoice',
              poDocs,
              caps.uploadPoInvoice && <Btn size="sm" variant="secondary" onClick={() => openDocUpload('PO')} icon={<Paperclip size={12} />}>Upload</Btn>,
              'No purchase order or invoice yet.',
              order.masterOrderId ? 'Upload here for this style. A PO that covers the whole buy goes on the master order page and shows in every style.' : null,
            )}
            {(order.assignments?.length || 0) > 0 && folder(
              'delivery', 'Delivery documents',
              deliveryDocs,
              mayUploadDelivery && <Btn size="sm" variant="secondary" onClick={() => openStageDocUpload(effectiveMid, deliveryIdx)} icon={<Paperclip size={12} />}>Upload</Btn>,
              'No delivery documents yet. Packing lists and carton stickers go here.',
              !mayUploadDelivery && caps.uploadDeliveryDocs && deliveryIdx < 0 ? 'Open one manufacturer split to add delivery documents.' : null,
            )}
          </div>

          {/* Anything else uploaded to the order (cost sheet, RFQ, terms, ...) sits below the grid. */}
          {(() => {
            return (
              <div style={{ marginTop: otherDocs.length > 0 ? 12 : 0 }}>
                {otherDocs.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <FlexRow justify="space-between">
                      <span style={{ fontSize: 11, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Other Documents</span>
                      <Btn size="sm" variant="ghost" onClick={() => openDocUpload(orderDocTypes.find(t => !PO_INVOICE_DOC_TYPES.includes(t.v))?.v || 'cost_sheet')} icon={<Paperclip size={12} />}>Upload</Btn>
                    </FlexRow>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
                      {otherDocs.map(d => <DocCard key={d.id} doc={d} users={users} onGetData={getDocData} />)}
                    </div>
                  </div>
                )}
              </div>
            )
          })()}
        </Card>
      </div>
    )
  }

  // ── Unassigned style — no manufacturer/TNA yet. Same summary as the
  // assigned page, plus the one action that matters here.
  // The document and stage-evidence upload windows, in every view of the page (the buttons that open them are in all of them).
  const uploadModals = (
    <>
        {/* ── Doc Upload Modal ── */}
        {showUp && (
          <Modal title="Upload Order Document" onClose={() => { setShowUp(false); resetUpload() }} size="lg">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="form-grid-2">
                <Select label="Document Type" value={uf.type} onChange={e => setUf({ ...uf, type: e.target.value })}>
                  {orderDocTypes.map(t => <option key={t.v} value={t.v}>{t.l}</option>)}
                </Select>
                <Input label="Document Name" value={uf.name} onChange={e => setUf({ ...uf, name: e.target.value })} placeholder="Document title" />
              </div>
              <Input label="Issuing Authority" value={uf.issuer} onChange={e => setUf({ ...uf, issuer: e.target.value })} />
              <div className="form-grid-2">
                <Input label="Issue Date" type="date" value={uf.issueDate} onChange={e => setUf({ ...uf, issueDate: e.target.value })} />
                <Input label="Expiry Date (optional)" type="date" value={uf.expiryDate} onChange={e => setUf({ ...uf, expiryDate: e.target.value })} />
              </div>
              <Alert type="info">{COMMERCIAL_DOC_TYPES.includes(uf.type) ? 'Visible to Tradio and the customer only. Factories never see purchase orders, invoices, cost sheets or terms.' : 'Visible to Tradio, the customer and the manufacturers on this style.'}</Alert>
              <FileUpload file={fileData} onFile={f => { setFileData(f); setFileErr('') }} error={fileErr} onError={setFileErr} />
              <FlexRow justify="flex-end" gap={8}>
                <Btn variant="secondary" onClick={() => { setShowUp(false); resetUpload() }}>Cancel</Btn>
                <Btn disabled={!uf.name || !fileData || saving} onClick={submitDoc}>{saving ? 'Uploading…' : 'Upload Document'}</Btn>
              </FlexRow>
            </div>
          </Modal>
        )}

        {/* ── Stage Doc Upload Modal ── */}
        {showStageDocs && sdMfrId && (
          <Modal title="Upload Stage Evidence" subtitle={`${(order.assignments.find(a => String(a.mid) === String(sdMfrId))?.stages?.[sdStageIdx]?.name) || `Stage ${sdStageIdx + 1}`} - Evidence Documents`} onClose={() => setShowStageDocs(false)} size="lg">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <Alert type="info">
                Linked to the {(order.assignments.find(a => String(a.mid) === String(sdMfrId))?.stages?.[sdStageIdx]?.name) || `Stage ${sdStageIdx + 1}`} stage. Attach a file/link, or add SOP notes only - either is sufficient.
                {productDocForStep(order.assignments.find(a => String(a.mid) === String(sdMfrId))?.stages?.[sdStageIdx]?.name) && ` It is also filed under "${productDocForStep(order.assignments.find(a => String(a.mid) === String(sdMfrId))?.stages?.[sdStageIdx]?.name).label}" in this product's documents, so there is no need to upload it again.`}
              </Alert>
              {sdItems.map((item, idx) => (
                <div key={idx} style={{ border: `1px solid ${T.border}`, borderRadius: 10, padding: '14px 16px', background: '#f8fafc', position: 'relative' }}>
                  {sdItems.length > 1 && (
                    <button onClick={() => removeSdItem(idx)} style={{ position: 'absolute', top: 10, right: 10, background: '#fee2e2', border: 'none', borderRadius: 6, cursor: 'pointer', width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, color: T.danger }} aria-label="Close"><X size={12} /></button>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <Input label="Document Name *" value={item.name} onChange={e => updateSdItem(idx, { name: e.target.value, fileErr: '' })} placeholder={`e.g. ${(order.assignments.find(a => String(a.mid) === String(sdMfrId))?.stages?.[sdStageIdx]?.name) || `Stage ${sdStageIdx + 1}`} GRN - Batch ${idx + 1}`} />
                    <FileUpload file={item.file} onFile={f => updateSdItem(idx, { file: f, fileErr: '' })} error={item.fileErr} onError={err => updateSdItem(idx, { fileErr: err })} />
                    <Textarea
                      label="Notes (optional - text evidence)"
                      value={item.notes}
                      onChange={e => updateSdItem(idx, { notes: e.target.value, fileErr: '' })}
                      placeholder="Add SOP context, observations, or text-only stage evidence…"
                      rows={3}
                    />
                  </div>
                </div>
              ))}
              {sdErr && <div style={{ fontSize: 12, color: T.danger, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 5 }}><AlertTriangle size={12} /> {sdErr}</div>}
              <FlexRow justify="space-between" gap={8} style={{ flexWrap: 'wrap' }}>
                <Btn variant="secondary" size="sm" onClick={addSdItem} icon={<Plus size={12} />}>Add Another Document</Btn>
                <FlexRow gap={8}>
                  <Btn variant="secondary" onClick={() => setShowStageDocs(false)}>Cancel</Btn>
                  <Btn disabled={saving} onClick={submitStageDoc}>{saving ? 'Uploading…' : `Upload ${sdItems.length > 1 ? `${sdItems.length} Documents` : 'Evidence'}`}</Btn>
                </FlexRow>
              </FlexRow>
            </div>
          </Modal>
        )}
    </>
  )

  // The Move to production button sits in the summary header, which both the unassigned and the assigned pages render.
  // Save one split's plan as the customer's template (it replaces any saved before).
  const tplModal = tplSave && (
    <Modal title={`Save as ${order.buyerCompany || 'the customer'}'s ${order.replenOf ? 'replen plan' : 'template'}`} subtitle={`${tplSave.steps} steps from ${order.product}`} onClose={() => { if (!tplBusy) setTplSave(null) }} size="sm">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 13, color: T.textMuted }}>New plans for this customer can then start from it. Dates are kept relative to the plan's first day, and owners by role (the customer, the factory, a Tradio admin). {order.replenOf ? 'This style is a replen, so it is saved as the replen plan: other replens for this customer start from it, and the production plan is left as it is. ' : ''}It replaces any template saved before.</div>
        <FlexRow justify="flex-end" gap={8}>
          <Btn variant="secondary" disabled={tplBusy} onClick={() => setTplSave(null)}>Cancel</Btn>
          <Btn disabled={tplBusy} onClick={async () => {
            setTplBusy(true)
            try { await planTemplatesApi.save(order.buyerId, order.id, tplSave.mid); toast('Template saved', 'success'); setTplSave(null) }
            catch (e) { toast(typeof e === 'string' ? e : (e?.message || 'Could not save the template'), 'error') }
            finally { setTplBusy(false) }
          }}>{tplBusy ? 'Saving...' : 'Save template'}</Btn>
        </FlexRow>
      </div>
    </Modal>
  )

  const tplUseModal = tplUse && (
    <Modal title={`Use ${order.buyerCompany || 'the customer'}'s template`} subtitle={order.product} onClose={() => { if (!tplUseBusy) setTplUse(null) }} size="sm">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {!tplUseInfo ? <div style={{ fontSize: 13, color: T.textMuted }}>Looking up the template...</div>
          : !tplUseInfo.exists ? <div style={{ fontSize: 13, color: T.textMuted }}>{order.buyerCompany || 'This customer'} has no template saved yet. Open a production style with the right plan and use Save as template on it.</div>
          : <>
            <div style={{ fontSize: 13, color: T.textMuted }}>
              {tplUse.steps > 0
                ? `This plan's ${tplUse.steps} ${tplUse.steps === 1 ? 'step is' : 'steps are'} replaced with ${tplUseInfo.kind === 'replen' ? "the customer's replen plan's" : tplUseInfo.wanted === 'replen' ? "the production plan's (no replen plan is saved yet)" : "the template's"} ${tplUseInfo.stepCount} steps, all not started. The steps it has now are kept on the style under "Earlier plan", with their notes and documents.`
                : `The plan is filled with ${tplUseInfo.kind === 'replen' ? "the customer's replen plan's" : tplUseInfo.wanted === 'replen' ? "the production plan's (no replen plan is saved yet)" : "the template's"} ${tplUseInfo.stepCount} steps, all not started.`}
            </div>
            <Input label="Plan start date" type="date" value={tplUseStart} onChange={e => setTplUseStart(e.target.value)} hint="The template's steps are dated from this day." />
          </>}
        <FlexRow justify="flex-end" gap={8}>
          <Btn variant="secondary" disabled={tplUseBusy} onClick={() => setTplUse(null)}>Cancel</Btn>
          {tplUseInfo?.exists && <Btn disabled={tplUseBusy || !tplUseStart} onClick={async () => {
            setTplUseBusy(true)
            try { await startPlan(order.id, tplUse.mid, { from: 'template', startDate: tplUseStart, ...(tplUse.steps > 0 ? { replace: true } : {}) }); toast(tplUse.steps > 0 ? 'Plan replaced with the template' : 'Template applied', 'success'); setTplUse(null) }
            catch (e) { toast(typeof e === 'string' ? e : (e?.message || 'Could not use the template'), 'error') }
            finally { setTplUseBusy(false) }
          }}>{tplUseBusy ? 'Working...' : tplUse.steps > 0 ? 'Replace the plan' : 'Use template'}</Btn>}
        </FlexRow>
      </div>
    </Modal>
  )

  const hasSplits = (order.assignments || []).length > 0
  const customerName = order.buyerCompany || 'the customer'
  const promoteModal = promoteOpen && (
    <PromoteModal count={1} needsDate={!order.delivery && (order.assignments || []).length > 0} needsQty={!order.totalQty} busy={promoting || (hasSplits && !stdPlan)} onClose={() => setPromoteOpen(false)}
      askStart={hasSplits && !!stdPlan?.exists}
      planNote={!hasSplits || !stdPlan ? '' : stdPlan.exists
        ? `The plan is replaced with ${customerName}'s standard plan (${stdPlan.stepCount} steps), dated from the production start. The steps it has now are kept on the style under "Earlier plan".`
        : `${customerName} has no standard plan saved, so the style keeps the steps it has now. To set one, open a production style with the right plan and save it as the customer's template.`}
      onConfirm={async (date, qty, start) => {
        setPromoting(true)
        try {
          const moved = await editOrder(order.id, { phase: 'production', ...(order.delivery || !date ? {} : { delivery: date }), ...(qty ? { totalQty: qty } : {}), ...(start ? { productionStart: start } : {}) })
          toast(moved?.promotedPlan === 'standard' ? `Moved to production on ${customerName}'s standard plan` : moved?.promotedPlan === 'kept' ? `Moved to production. ${customerName} has no standard plan, so the steps were kept` : 'Moved to production', 'success')
          setPromoteOpen(false)
        }
        catch (e) { toast(typeof e === 'string' ? e : (e?.message || 'Could not move the style'), 'error') }
        finally { setPromoting(false) }
      }} />
  )

  if (caps.isCoord && !coordDetails && !qcView) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div><Btn variant="secondary" size="sm" onClick={onBack} icon={<ArrowLeft size={13} />}>{coordT('back', coordLang(currentUser))}</Btn></div>
        <CoordinatorOrderTop order={order} factoryId={effectiveMid || initialMid} onNextProduct={onBack} detailsOpen={false} onToggleDetails={() => setCoordDetails(true)} />
      </div>
    )
  }

  if ((order.assignments?.length || 0) === 0 && !qcView) {
    return (
      <div>
        {promoteModal}
        {tplModal}
        {tplUseModal}
        {uploadModals}
        {showEdit && (
          <EditOrderModal order={order} onClose={() => setShowEdit(false)}
            onSave={async (id, data) => { await editOrder(id, data); toast(`Style ${id} updated`, 'success'); setShowEdit(false) }} />
        )}
        {showDelete && (
          <DeleteOrderModal order={order} onClose={() => setShowDelete(false)}
            onConfirm={confirmDrop} />
        )}

        {renderSummary({ unassigned: true })}

        {!caps.assignManufacturers && (
          <div style={{ marginTop: 16 }}>
            <Card><SectionLabel>Manufacturer</SectionLabel>
              <div style={{ fontSize: 12, color: T.textMuted, marginTop: 6 }}>No manufacturer has been assigned to this style yet. Production starts once Tradio assigns one.</div>
            </Card>
          </div>
        )}
        {caps.assignManufacturers && <div style={{ marginTop: 16 }}>
          <Card>
            <SectionLabel>Add Manufacturer</SectionLabel>
            <div style={{ fontSize: 12, color: T.textMuted, margin: '6px 0 12px' }}>
              This style has no manufacturer yet. Once one is added, build its plan step by step or upload it as a CSV.
            </div>
            <div className="form-grid-2" style={{ gap: 12, alignItems: 'flex-end' }}>
              <Select label="Manufacturer *" value={newMfrId} onChange={e => setNewMfrId(e.target.value)}>
                <option value="">{mfrUsers.length ? 'Select manufacturer…' : 'No live manufacturer: mark one live in Partners'}</option>
                {mfrUsers.map(m => <option key={m.id} value={m.id}>{m.company} ({m.code})</option>)}
              </Select>
              <Input label="Quantity *" type="number" value={newMfrQty ?? String(order.totalQty || '')} onChange={e => setNewMfrQty(e.target.value)} />
              {!isPreProduction(order) && !order.delivery && (
                <Input label="Promised delivery date" type="date" value={newMfrDelivery} onChange={e => setNewMfrDelivery(e.target.value)} hint={pastDateNote(newMfrDelivery) || "Optional. The plan's Delivery step is dated with it."} />
              )}
            </div>
            <FlexRow justify="flex-end" style={{ marginTop: 12 }}>
              <Btn
                disabled={!newMfrId || !(Number(newMfrQty ?? order.totalQty) > 0) || addingMfr}
                onClick={async () => {
                  setAddingMfr(true)
                  try {
                    await addAssignment(order.id, { mfrId: newMfrId, qty: Math.floor(Number(newMfrQty ?? order.totalQty)), ...(newMfrDelivery ? { delivery: newMfrDelivery } : {}) })
                    toast('Manufacturer assigned', 'success')
                  } catch (e) {
                    toast(typeof e === 'string' ? e : (e?.message || 'Failed to add manufacturer'), 'error')
                  } finally { setAddingMfr(false) }
                }}
              >{addingMfr ? 'Adding…' : 'Add Manufacturer'}</Btn>
            </FlexRow>
          </Card>
        </div>}
      </div>
    )
  }

  // ── Assignment picker ──
  if (!effectiveMid && order.assignments?.length > 1 && !qcView) {
    return (
      <div>
        {uploadModals}
        <FlexRow style={{ marginBottom: 20 }} gap={12}>
          <Btn variant="secondary" size="sm" onClick={onBack} icon={<ArrowLeft size={13} />}>Back</Btn>
          <ProductThumb order={order} size="lg" />
          <div style={{ flex: 1 }}>
            <FlexRow gap={10}>
              <Mono style={{ fontSize: 15 }}>{order.id}</Mono>
              <Badge status={overallStatus()} />
            </FlexRow>
            <div style={{ fontSize: 13, color: T.textMuted, marginTop: 3 }}>
              {order.product}{order.styleNumber ? ` - ${order.styleNumber}` : ''} · {order.buyerCompany || '—'} · {order.totalQty ? `${order.totalQty.toLocaleString()} pcs` : 'quantity not set'}{dueText(order) ? ` · ${dueText(order)}` : ''}
            </div>
          </div>
          <Btn variant="secondary" onClick={() => setShowUp(true)} icon={<Paperclip size={13} />}>Upload Document</Btn>
        </FlexRow>
        <div style={{ marginBottom: 12, fontSize: 13, fontWeight: 600, color: T.textMuted }}>{currentUser?.role === 'buyer' ? 'Choose a production lot to see its plan:' : 'Select a manufacturer to manage that transaction:'}</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {order.assignments.map(a => {
            const stages = a.stages || []
            const { pct, done: completedStages } = planProgress(stages)
            const stageCnt = orderDocs.filter(d => d.stageIndex != null && String(d.mfrId || '') === String(a.mid)).length
            return (
              <div key={a.mid}
                onClick={() => setSelectedMid(String(a.mid))} role="button" tabIndex={0} onKeyDown={activateOnKey(() => setSelectedMid(String(a.mid)))}
                style={{ border: `1px solid ${a.status === 'Delayed' ? T.dangerBorder : a.status === 'On Hold' ? T.warningBorder : T.border}`, borderRadius: 12, padding: '16px 18px', cursor: 'pointer', background: a.status === 'Delayed' ? '#fff8f8' : a.status === 'On Hold' ? '#fefdf5' : T.surface, transition: 'all 0.15s' }}
                onMouseEnter={e => e.currentTarget.style.opacity = '0.85'}
                onMouseLeave={e => e.currentTarget.style.opacity = '1'}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                  <MfrProfileLink mfrId={a.mid} mfrName={a.mfrCompany || '—'} docs={docs} onGetData={getDocData} />
                  <span style={{ fontSize: 10, color: T.textLight, background: '#f1f5f9', padding: '1px 6px', borderRadius: 4 }}>{a.sub}</span>
                  <Badge status={a.status} />
                  {a.qty != null && <span style={{ marginLeft: 'auto', fontSize: 12, color: T.textMuted }}>{a.qty.toLocaleString()} pcs</span>}
                </div>
                <div style={{ height: 6, background: '#f1f5f9', borderRadius: 4, overflow: 'hidden', marginBottom: 6 }}>
                  <div style={{ height: 6, background: pct >= 100 ? T.success : T.primary, borderRadius: 4, width: `${pct}%`, transition: 'width 0.3s' }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: T.textMuted }}>
                  <span>{pct}% · {completedStages}/{stages.length} stages</span>
                  {stageCnt > 0 && <span style={{ color: '#1d4ed8' }}>{stageCnt} stage evidence file{stageCnt !== 1 ? 's' : ''}</span>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  const tabs = [
    { id: 'production', label: `Production` },
    { id: 'stage_evidence', label: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><ImageIcon size={13} /> Stage Evidence ({stageDocs.length})</span> },
    { id: 'compliance', label: `Compliance (${mfrDocs.length})` },
  ]

  return (
    <div>
      {promoteModal}
      {tplModal}
      {tplUseModal}
      {/* ── Edit Order Modal ── */}
      {showEdit && (
        <EditOrderModal
          order={order}
          onClose={() => setShowEdit(false)}
          onSave={async (id, data) => {
            await editOrder(id, data)
            toast(`Order ${id} updated`, 'success')
            setShowEdit(false)
          }}
        />
      )}

      {/* ── Delete Order Modal ── */}
      {showDelete && (
        <DeleteOrderModal
          order={order}
          onClose={() => setShowDelete(false)}
          onConfirm={confirmDrop}
        />
      )}

      {/* ── Status Override Modal ── */}
      {showSt && stTarget && (
        <Modal title="Override Assignment Status" subtitle="Admin override - permanently logged in audit trail" onClose={() => setShowSt(false)}>
          <Alert type="warning" style={{ marginBottom: 14 }}>All admin overrides are permanently logged with your name and timestamp.</Alert>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Select label="New Status" value={stStatus} onChange={e => setStStatus(e.target.value)}>
              {ORDER_STATUSES.filter(s => s !== 'Delayed' && (s !== 'Delivered' || stStatus === 'Delivered')).map(s => <option key={s}>{s}</option>)}
            </Select>
            <Textarea label="Reason for Override *" value={stNote} onChange={e => setStNote(e.target.value)} placeholder="Explain why this override is needed…" />
            <FlexRow justify="flex-end" gap={8}>
              <Btn variant="secondary" onClick={() => setShowSt(false)}>Cancel</Btn>
              <Btn disabled={!stNote.trim() || saving} onClick={submitStatusOverride}>{saving ? 'Saving…' : 'Override Status'}</Btn>
            </FlexRow>
          </div>
        </Modal>
      )}

      {/* ── Stage Override Modal ── */}
      {showStage && sgTarget && (
        <Modal title="Override Production Stage" subtitle="Master admin can force any stage as done, bypassing the materials-pending gate" size="lg" onClose={() => setShowStage(false)}>
          <Alert type="warning" style={{ marginBottom: 14 }}>Master-admin-only. Use this when a stage is marked done but isn't actually complete - it bypasses the materials-pending check and is logged in the audit trail. A mandatory comment is required.</Alert>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Select label="Stage" value={sgIndex} onChange={e => {
              const idx = parseInt(e.target.value)
              setSgIndex(idx)
              const asgn = order.assignments.find(a => String(a.mid) === String(sgTarget))
              setSgUnits(asgn?.stages?.[idx]?.unitsDone?.toString() || '0')
            }}>
              {(order.assignments.find(a => String(a.mid) === String(sgTarget))?.stages || []).map((s, i) => <option key={i} value={i}>{i + 1}. {s.name}</option>)}
            </Select>

            {currentStageData && (
              <div style={{ background: '#f8fafc', borderRadius: 10, border: `1px solid ${T.border}`, padding: '14px 16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: T.text }}>{currentStageData.name}</span>
                  <span style={{ fontSize: 12, color: T.textMuted }}>
                    Current: {currentStageData.unitsDone} / {currentStageData.totalUnits} units
                  </span>
                </div>
                <div style={{ height: 6, background: '#e2e8f0', borderRadius: 3, overflow: 'hidden', marginBottom: 6 }}>
                  <div style={{ height: 6, background: T.primary, borderRadius: 3, width: `${currentStageData.totalUnits > 0 ? (currentStageData.unitsDone / currentStageData.totalUnits) * 100 : 0}%`, transition: 'width 0.3s' }} />
                </div>
                {currentStageData.startDate && currentStageData.startDate !== 'NA' && (
                  <div style={{ fontSize: 11, color: T.textMuted }}>Start: {fmtDate(currentStageData.startDate)}</div>
                )}
                {effectiveEta(currentStageData) && (
                  <div style={{ fontSize: 11, color: T.textMuted }}>ETA: {fmtDate(effectiveEta(currentStageData))}</div>
                )}
                {currentStageData.note && (
                  <div style={{ fontSize: 11, color: T.textMuted, marginTop: 4 }}>Last note: {currentStageData.note}</div>
                )}
              </div>
            )}

            <Input
              label={`Set Units Done (max ${currentStageData?.totalUnits || 0})`}
              type="number"
              value={sgUnits}
              onChange={e => setSgUnits(e.target.value)}
              placeholder="0"
            />

            {/* Preview progress bar */}
            {currentStageData && (
              <div>
                <div style={{ fontSize: 11, color: T.textMuted, marginBottom: 4 }}>Preview: {sgUnits || 0} / {currentStageData.totalUnits} units ({currentStageData.totalUnits > 0 ? Math.round(((parseInt(sgUnits) || 0) / currentStageData.totalUnits) * 100) : 0}%)</div>
                <div style={{ height: 6, background: '#e2e8f0', borderRadius: 3, overflow: 'hidden' }}>
                  <div style={{ height: 6, background: T.success, borderRadius: 3, width: `${currentStageData.totalUnits > 0 ? Math.min(100, ((parseInt(sgUnits) || 0) / currentStageData.totalUnits) * 100) : 0}%`, transition: 'width 0.3s' }} />
                </div>
              </div>
            )}

            <Textarea label="Reason for Override *" value={sgNote} onChange={e => setSgNote(e.target.value)} placeholder="Explain why this stage override is needed…" />

            <Alert type="info">
              Updating a stage will automatically reset all subsequent stages to 0 (sequential production model).
            </Alert>

            <FlexRow justify="flex-end" gap={8}>
              <Btn variant="secondary" onClick={() => setShowStage(false)}>Cancel</Btn>
              <Btn disabled={!sgNote.trim() || saving} onClick={submitStageOverride}>{saving ? 'Saving…' : 'Override Stage'}</Btn>
            </FlexRow>
          </div>
        </Modal>
      )}

      {quickStage && (
        <QuickStageModal
          orderId={order.id} mfrId={quickStage.mfrId} stageIndex={quickStage.stageIndex}
          onClose={() => setQuickStage(null)} showOpenOrderLink={false}
        />
      )}

      {/* ── Stage Dates Adjustment Modal ── */}
      {showEta && etaTarget && (
        <Modal title="Bulk Edit Stages" subtitle="Update dates, responsible person, target quantity, and description for every stage at once, or mark a step not applicable" size="wide" onClose={() => setShowEta(false)}>
          <Alert type="info" style={{ marginBottom: 20 }}>Changes are logged in the audit trail.</Alert>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ background: '#f8fafc', borderRadius: 10, border: `1px solid ${T.border}`, padding: '12px 14px' }}>
              <div style={{ overflowX: 'auto' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 980 }}>
                {(order.assignments.find(a => String(a.mid) === String(etaTarget))?.stages || []).map((s, i, arr) => {
                  const marked = removeMarks.has(i)
                  const toggleMark = () => setRemoveMarks(prev => { const next = new Set(prev); next.has(i) ? next.delete(i) : next.add(i); return next })
                  return (
                  <div key={i} style={{ display: 'grid', gridTemplateColumns: BULK_EDIT_COLS, alignItems: 'center', gap: 8, paddingBottom: 12, borderBottom: i < arr.length - 1 ? `1px solid ${T.border}` : 'none' }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: marked ? T.textLight : T.text, textDecoration: marked ? 'line-through' : 'none', whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: 1.3 }}>{i + 1}. {s.name}</span>
                    {marked ? (
                      <span style={{ gridColumn: '2 / 8', fontSize: 12, color: T.textMuted }}>Not applicable: this step is removed from the plan when you save and shows as NA in the matrix.</span>
                    ) : (<>
                    <DateOrNA label={`${s.name} start date`} value={startValues[i]} onChange={v => setStartValues(prev => prev.map((x, j) => j === i ? v : x))} />
                    <DateOrNA label={`${s.name} end date`} value={etaValues[i]} onChange={v => setEtaValues(prev => prev.map((x, j) => j === i ? v : x))} />
                    <select
                      value={responsibleValues[i] || ''}
                      onChange={e => setResponsibleValues(prev => prev.map((v, j) => j === i ? e.target.value : v))}
                      style={{ minWidth: 0, border: `1px solid ${T.border}`, borderRadius: 6, padding: '5px 8px', fontSize: 12, fontFamily: 'inherit', color: responsibleValues[i] ? T.text : T.textLight, cursor: 'pointer' }}
                    >
                      <option value="">Unassigned</option>
                      {stepOwnerOptions(users, order, etaTarget, { isDelivery: !!s.isDelivery, currentId: responsibleValues[i] }).map(o => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      value={totalUnitsValues[i] || ''}
                      onChange={e => setTotalUnitsValues(prev => prev.map((v, j) => j === i ? e.target.value : v))}
                      placeholder="Target qty"
                      title="Target quantity for this stage - not every stage tracks the full order qty (e.g. Lab Dip Approval might target 3 dips, not 600 pieces)"
                      style={{ minWidth: 0, border: `1px solid ${T.border}`, borderRadius: 6, padding: '5px 8px', fontSize: 12, fontFamily: 'inherit' }}
                    />
                    <input
                      value={descriptionValues[i] || ''}
                      onChange={e => setDescriptionValues(prev => prev.map((v, j) => j === i ? e.target.value : v))}
                      placeholder="Description (optional)"
                      style={{ minWidth: 0, border: `1px solid ${T.border}`, borderRadius: 6, padding: '5px 8px', fontSize: 12, fontFamily: 'inherit' }}
                    />
                    <button
                      onClick={() => openStageDocUpload(etaTarget, i)}
                      title="Upload evidence document for this stage"
                      style={{ flexShrink: 0, background: '#fff', border: `1px solid ${T.border}`, borderRadius: 6, cursor: 'pointer', width: 30, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    ><Paperclip size={13} /></button>
                    </>)}
                    {s.isDelivery ? (
                      <span title="The Delivery step is mandatory" />
                    ) : (
                      <button
                        onClick={toggleMark}
                        disabled={!marked && removeMarks.size >= arr.filter(x => !x.isDelivery).length}
                        title={marked ? 'Keep this step' : 'Not applicable: remove this step from the plan'}
                        aria-label={marked ? `Keep ${s.name}` : `Mark ${s.name} not applicable`}
                        style={{ height: 30, background: marked ? '#fff' : '#fef2f2', border: `1px solid ${marked ? T.border : '#fecaca'}`, borderRadius: 6, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, fontSize: 11, fontWeight: 700, color: marked ? T.text : T.danger, fontFamily: 'inherit' }}
                      >{marked ? 'Undo' : <><Trash2 size={12} /> NA</>}</button>
                    )}
                  </div>
                  )
                })}
              </div>
              </div>
            </div>
            <FlexRow justify="flex-end" gap={8}>
              <Btn variant="secondary" onClick={() => setShowEta(false)}>Cancel</Btn>
              <Btn disabled={saving} onClick={submitEtaAdjust}>{saving ? 'Saving…' : removeMarks.size ? `Save and remove ${removeMarks.size} step${removeMarks.size > 1 ? 's' : ''}` : 'Save Changes'}</Btn>
            </FlexRow>
          </div>
        </Modal>
      )}

      {/* ── Change Manufacturer Modal ── */}
      {reassignMid && (() => {
        const a = order.assignments.find(x => String(x.mid) === String(reassignMid))
        if (!a) return null
        const taken = new Set(order.assignments.map(x => String(x.mid)))
        const choices = mfrUsers.filter(m => !taken.has(String(m.id)))
        const withProgress = (a.stages || []).filter(s => isStageDone(s) || (s.unitsDone || 0) > 0).length
        const qtyOk = Number.isInteger(Number(reassignQty)) && Number(reassignQty) >= 1
        const close = () => { if (!reassigning) setReassignMid(null) }
        const submit = async () => {
          setReassigning(true)
          try {
            const updated = await reassignAssignment(order.id, a.mid, { newMfrId: reassignTo, qty: Number(reassignQty) })
            // The split is addressed by its manufacturer, so keep this page pointed at it.
            if (selectedMid && String(selectedMid) === String(a.mid)) setSelectedMid(String(reassignTo))
            toast(`${a.sub} now belongs to ${updated?.assignments?.find(x => String(x.mid) === String(reassignTo))?.mfrCompany || 'the new manufacturer'}`, 'success')
            setReassignMid(null)
          } catch (e) {
            toast(typeof e === 'string' ? e : (e?.message || 'Could not change the manufacturer'), 'error')
          } finally { setReassigning(false) }
        }
        return (
          <Modal title="Change manufacturer" subtitle={`${order.product} · ${a.sub} · currently ${a.mfrCompany || 'unknown'}`} onClose={close}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <Alert type="info">
                The plan, progress, notes and documents stay with this split. Steps owned by {a.mfrCompany || 'the current manufacturer'} move to the new one, {a.mfrCompany || 'the current manufacturer'} loses access to this style, and the new manufacturer is told.
              </Alert>
              {withProgress > 0 && (
                <Alert type="warning">{withProgress} step{withProgress > 1 ? 's' : ''} already {withProgress > 1 ? 'have' : 'has'} progress recorded. It stays on the plan and carries over to the new manufacturer.</Alert>
              )}
              {choices.length === 0 ? (
                <div style={{ fontSize: 12, color: T.textMuted }}>There is no other live manufacturer to hand this split to. Add the manufacturer under User Setup, then mark it live in Partners.</div>
              ) : (
                <div className="form-grid-2" style={{ gap: 12, alignItems: 'flex-end' }}>
                  <Select label="New manufacturer *" value={reassignTo} onChange={e => setReassignTo(e.target.value)}>
                    <option value="">Select manufacturer…</option>
                    {choices.map(m => <option key={m.id} value={m.id}>{m.company} ({m.code})</option>)}
                  </Select>
                  <Input label="Quantity *" type="number" value={reassignQty} onChange={e => setReassignQty(e.target.value)} />
                </div>
              )}
              <FlexRow justify="flex-end" gap={8}>
                <Btn variant="secondary" disabled={reassigning} onClick={close}>Cancel</Btn>
                <Btn disabled={!reassignTo || !qtyOk || reassigning} onClick={submit}>{reassigning ? 'Changing…' : 'Change manufacturer'}</Btn>
              </FlexRow>
            </div>
          </Modal>
        )
      })()}

      {/* ── Apply Responsibility to Master Order prompt ── */}
      {showApplyAll && (
        <Modal
          title="Apply to other orders too?"
          subtitle="This order belongs to a master order with other line items - apply the same responsibility assignment(s) to their matching stages (by stage name)?"
          onClose={() => { setShowApplyAll(false); setPendingRespChanges([]) }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
            {pendingRespChanges.map((c, i) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, background: '#f8fafc', border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px' }}>
                <span style={{ color: T.text, fontWeight: 600 }}>{c.stageName}</span>
                <span style={{ color: T.textMuted }}>
                  {ownerCopyLabel(c.responsibleId ? { id: c.responsibleId, role: c.role } : null, id => responsibleUsers.find(u => u.id === id)?.name || responsibleUsers.find(u => u.id === id)?.company)}
                </span>
              </div>
            ))}
          </div>
          <FlexRow justify="flex-end" gap={8}>
            <Btn variant="secondary" disabled={saving} onClick={() => { setShowApplyAll(false); setPendingRespChanges([]) }}>Just This Order</Btn>
            <Btn disabled={saving} onClick={applyResponsibilityToMasterOrder}>{saving ? 'Applying…' : 'Apply to All Orders'}</Btn>
          </FlexRow>
        </Modal>
      )}

      {uploadModals}

      {/* ── Attach PO Document Modal ── */}
      {showMaterialPo && mpMfrId && (() => {
        const material = order.assignments.find(a => String(a.mid) === String(mpMfrId))?.stages?.[mpStageIdx]?.materials?.[mpLineIdx]
        return (
          <Modal title="Attach PO Document" subtitle={material?.name ? `${material.name} - attach the purchase order for this material line` : 'Attach a PO document for this material line'} onClose={() => setShowMaterialPo(false)}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <FileUpload file={mpFile} onFile={f => { setMpFile(f); setMpFileErr('') }} error={mpFileErr} onError={setMpFileErr} />
              <FlexRow justify="flex-end" gap={8}>
                <Btn variant="secondary" onClick={() => setShowMaterialPo(false)}>Cancel</Btn>
                <Btn disabled={!mpFile || saving} onClick={submitMaterialPo}>{saving ? 'Uploading…' : 'Attach PO'}</Btn>
              </FlexRow>
            </div>
          </Modal>
        )
      })()}

      {/* ── Inline document viewer ── */}
      {(viewerBlob || viewerLoading) && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.75)', zIndex: 2000, display: 'flex', flexDirection: 'column' }}
          onClick={e => e.target === e.currentTarget && closeViewer()}>
          <div style={{ height: 48, background: '#0f172a', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 16px', flexShrink: 0, gap: 12 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{viewerName}</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {viewerBlob && (
                <button onClick={() => { const a = document.createElement('a'); a.href = viewerBlob.url; a.download = viewerName; a.click() }}
                  style={{ background: '#1e293b', border: '1px solid #334155', color: '#e2e8f0', borderRadius: 7, padding: '0 12px', height: 32, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 6 }}><Download size={13} /> Download</button>
              )}
              <button onClick={closeViewer}
                style={{ background: '#ef4444', border: 'none', color: '#fff', borderRadius: 7, width: 32, height: 32, fontSize: 18, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'inherit' }} aria-label="Close"><X size={16} /></button>
            </div>
          </div>
          {viewerLoading && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, background: '#0f172a' }}>
              <div style={{ width: 40, height: 40, border: '3px solid #334155', borderTopColor: '#f97316', borderRadius: '50%', animation: 'tradio-spin 0.7s linear infinite' }} />
              <div style={{ fontSize: 13, fontWeight: 600, color: '#94a3b8' }}>Loading document…</div>
            </div>
          )}
          {viewerBlob && (
            viewerBlob.mimeType?.startsWith('image/') ? (
              <div style={{ flex: 1, overflow: 'auto', display: viewerLoading ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
                <img src={viewerBlob.url} alt={viewerName} onLoad={() => setViewerLoading(false)} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
              </div>
            ) : (
              <iframe src={viewerBlob.url} title={viewerName}
                sandbox="allow-scripts allow-popups"
                referrerPolicy="no-referrer"
                onLoad={() => setViewerLoading(false)}
                style={{ flex: 1, border: 'none', width: '100%', minHeight: 0, display: viewerLoading ? 'none' : 'block' }} />
            )
          )}
        </div>
      )}

      {renderSummary({ unassigned: false })}

      {/* ── Tabs ── (not on the QC Booking page, which shows the style without its plan) */}
      {!qcView && <Card pad={false} style={{ marginTop: 16 }}>
        <Tabs tabs={tabs} active={tab} onChange={setTab} />
        <div className="tab-panel" style={{ padding: '20px 22px' }}>

          {/* ── Production Tab ── */}
          {tab === 'production' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {order.assignments.filter(a => !effectiveMid || String(a.mid) === effectiveMid).map(a => {
                const stages = a.stages || []
                const { pct: overallPct, done: completedStages } = planProgress(stages)

                return (
                  <div key={a.sub} style={{ border: `1px solid ${a.status === 'Delayed' ? T.dangerBorder : a.status === 'On Hold' ? T.warningBorder : T.border}`, borderRadius: 12, overflow: 'hidden', background: a.status === 'Delayed' ? '#fff8f8' : a.status === 'On Hold' ? '#fefdf5' : T.surface }}>
                    {/* Assignment header */}
                    <div style={{ padding: '12px 16px', borderBottom: `1px solid ${T.border}`, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
                      <div>
                        <div style={{ fontSize: 14, fontWeight: 700, color: T.text }}>
                          <MfrProfileLink mfrId={a.mid} mfrName={a.mfrCompany || '—'} docs={docs} onGetData={getDocData} />
                          <span style={{ color: T.textLight, fontSize: 12 }}> ({a.sub})</span>
                        </div>
                        <div style={{ fontSize: 12, color: T.textMuted, marginTop: 2 }}>
                          {a.qty != null && `${a.qty.toLocaleString()} pcs · `}
                          {a.deliveredQty != null && (
                            <span style={{ fontWeight: 700, color: a.deliveredQty === a.qty ? T.textMuted : '#b45309' }}>
                              {`${a.deliveredQty.toLocaleString()} delivered${a.deliveredQty === a.qty ? '' : ` (${a.deliveredQty > a.qty ? '+' : ''}${(a.deliveredQty - a.qty).toLocaleString()})`} · `}
                            </span>
                          )}
                          {`Updated ${fmtDate(a.updatedAt)}`}
                        </div>
                      </div>
                      <FlexRow gap={8}>
                        <Badge status={a.status} />
                        {canSetAssignmentStatus(currentUser, a) && order.assignments.length > 1 && <Btn size="sm" variant="warning" onClick={() => openStatusOverride(a.mid, a.status)} icon={<Pencil size={12} />}>Status</Btn>}
                        {caps.overrideStage && (
                          <Btn size="sm" variant="outline" onClick={() => openStageOverride(a.mid)} icon={<ShieldAlert size={12} />}>Override</Btn>
                        )}
                        {caps.editPlan && <Btn size="sm" variant="secondary" onClick={() => openEtaAdjust(a.mid)} icon={<ClipboardEdit size={12} />}>Bulk Edit</Btn>}
                        {caps.assignManufacturers && a.status !== 'Delivered' && (
                          <Btn size="sm" variant="secondary" onClick={() => { setReassignMid(a.mid); setReassignTo(''); setReassignQty(String(a.qty || '')) }} icon={<ArrowLeftRight size={12} />}>Change Mfr</Btn>
                        )}
                        {caps.editPlan && <Btn size="sm" variant="secondary" onClick={() => setTnaCsvOpen(p => ({ ...p, [a.mid]: !p[a.mid] }))} icon={<FileSpreadsheet size={12} />}>Upload CSV</Btn>}
                        {caps.editPlan && stages.some(st => !st.isDelivery) && <Btn size="sm" variant="secondary" onClick={() => setTplSave({ mid: a.mid, steps: stages.filter(st => !st.isDelivery).length })} icon={<LayoutGrid size={12} />}>Save as template</Btn>}
                        {caps.editPlan && a.status !== 'Delivered' && <Btn size="sm" variant="secondary" onClick={() => setTplUse({ mid: a.mid, steps: stages.filter(st => !st.isDelivery).length })} icon={<LayoutGrid size={12} />}>Use template</Btn>}
                      </FlexRow>
                    </div>

                    {/* Overall progress */}
                    <div style={{ padding: '12px 18px', borderBottom: `1px solid ${T.border}`, background: '#f8fafc' }}>
                      <FlexRow justify="space-between" style={{ marginBottom: 6 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: T.text }}>Overall Progress</span>
                        <span style={{ fontSize: 12, color: T.textMuted }}>{completedStages}/{stages.length} stages · {overallPct}%</span>
                      </FlexRow>
                      <div style={{ height: 6, background: '#e2e8f0', borderRadius: 3, overflow: 'hidden' }}>
                        <div style={{ height: 6, background: overallPct === 100 ? T.success : T.primary, borderRadius: 3, width: `${overallPct}%`, transition: 'width 0.3s' }} />
                      </div>
                    </div>

                    {/* Bulk CSV import — always available, not just for an empty
                        plan, so more stages can be added to an existing TNA
                        the same way (appends after whatever's already there). */}
                    {tnaCsvOpen[a.mid] && (() => {
                      const csvRows = tnaCsvRows[a.mid] || []
                      const csvValid = csvRows.filter(r => r.errors.length === 0)
                      const csvInvalid = csvRows.filter(r => r.errors.length > 0)
                      return (
                        <Modal title="Upload CSV" subtitle={stages.length > 0 ? 'New steps go after the existing ones, before Delivery. A row with no owner gets the standard owner.' : 'Import a whole plan at once.'}
                          onClose={() => setTnaCsvOpen(p => ({ ...p, [a.mid]: false }))}>
                          <FlexRow gap={10} style={{ marginBottom: 10 }}>
                            <label style={{ display: 'inline-flex', alignItems: 'center', padding: '4px 10px', fontSize: 11, fontWeight: 700, color: T.text, background: '#f8fafc', border: `1px solid ${T.border}`, borderRadius: 8, cursor: 'pointer' }}>
                              Choose CSV file
                              <input type="file" accept=".csv" style={{ display: 'none' }}
                                onChange={e => { setTnaCsvErr(p => ({ ...p, [a.mid]: '' })); if (e.target.files[0]) parseTnaCsv(a.mid, e.target.files[0]) }} />
                            </label>
                            <button onClick={downloadTnaCsvTemplate} style={{ fontSize: 11, fontWeight: 700, color: T.primary, background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>Download template</button>
                          </FlexRow>
                          <div style={{ fontSize: 10, color: T.textLight, marginBottom: 8 }}>Columns: {TNA_CSV_HEADERS.join(', ')} - one row per stage, in order.</div>
                          {tnaCsvErr[a.mid] && <div style={{ fontSize: 11, color: T.danger, marginBottom: 8 }}><AlertTriangle size={12} style={{ verticalAlign: -2, marginRight: 4 }} /> {tnaCsvErr[a.mid]}</div>}
                          {csvRows.length > 0 && (
                            <div>
                              <div style={{ fontSize: 11, fontWeight: 700, color: T.text, marginBottom: 6 }}>
                                {csvValid.length} ready to import{csvInvalid.length > 0 ? `, ${csvInvalid.length} with errors` : ''}
                              </div>
                              <div style={{ maxHeight: 180, overflowY: 'auto', border: `1px solid ${T.border}`, borderRadius: 6, background: '#fff' }}>
                                {csvRows.map((r, i) => (
                                  <div key={i} style={{ padding: '6px 10px', fontSize: 11, borderTop: i > 0 ? `1px solid ${T.border}` : 'none', color: r.errors.length ? T.danger : T.text }}>
                                    Row {r.row}: {r.name || '(no name)'} {r.errors.length > 0 && `- ${r.errors.join(', ')}`}
                                    {!r.errors.length && r.warning && <span style={{ color: '#b45309' }}> - {r.warning}</span>}
                                  </div>
                                ))}
                              </div>
                              <FlexRow justify="flex-end" style={{ marginTop: 10 }}>
                                <Btn size="sm" disabled={csvValid.length === 0 || tnaCsvImporting === a.mid} onClick={() => importTnaCsv(a.mid)}>
                                  {tnaCsvImporting === a.mid ? 'Importing…' : `Import ${csvValid.length} Stage${csvValid.length !== 1 ? 's' : ''}`}
                                </Btn>
                              </FlexRow>
                            </div>
                          )}
                        </Modal>
                      )
                    })()}

                    {/* Stage timeline */}
                    <div className="split-body" style={{ padding: '14px 18px' }}>
                      {stages.length > 0 && <StageTimeline stages={stages} />}

                      {caps.editPlan
                        ? <>{!stages.some(s => !s.isDelivery) && <PlanStarter order={order} asgn={a} />}<AddStepBar key={a.mid} order={order} asgn={a} users={users} onInserted={index => remapStageKeys(a.mid, k => (k >= index ? k + 1 : k))} /></>
                        : stages.length === 0 && (
                          <div style={{ background: '#f8fafc', border: `1px dashed ${T.border}`, borderRadius: 10, padding: '14px 16px', marginBottom: 14, fontSize: 12, color: T.textMuted }}>
                            No production steps yet. Your Tradio coordinator sets up the plan.
                          </div>
                        )}

                      <PriorPlan asgn={a} docs={orderDocs} users={users} onGetData={getDocData} />

                      {/* TNA table — one row per step, the same shape as the plan
                          the team keeps in Excel: step, owner, planned vs revised
                          end date, slippage, state. Click a row to update it. */}
                      <div className="table-scroll tna-scroll" style={{ marginTop: 14 }}>
                        <table className="tna-table" style={{ width: '100%', borderCollapse: 'collapse', minWidth: 860 }}>
                          <thead>
                            <tr style={{ background: '#f8fafc' }}>
                              {['#', 'Step', 'Owner', 'Start', 'Planned', 'Revised', 'Δ', 'Actual', 'State', 'Progress', ''].map(h => (
                                <th key={h} style={{ padding: '8px 10px', textAlign: 'left', fontSize: 10, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', whiteSpace: 'nowrap' }}>{h}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                        {stages.map((s, i) => {
                          const pct = stagePct(s)
                          const done = isStageDone(s)
                          const isLate = stageIsOverdue(s)
                          const kind = stageKindOf(s)
                          const variance = stageVariance(s)
                          const etaStr = s.eta === 'NA' ? 'N/A' : (s.eta && s.eta === s.baselineEta) ? 'N/A' : s.eta ? fmtDate(s.eta) : '—'
                          const baseStr = s.baselineEta === 'NA' ? 'N/A' : s.baselineEta ? fmtDate(s.baselineEta) : '—'
                          const startStr = s.startDate === 'NA' ? 'N/A' : s.startDate ? fmtDate(s.startDate) : '—'
                          const rowKey = `${a.mid}:${i}`
                          const rowExpanded = expandedStage === rowKey
                          const stateTone = done ? { bg: T.successBg, fg: T.success, label: 'Done' }
                            : s.blocked ? { bg: T.dangerBg, fg: T.danger, label: 'Blocked' }
                            : isLate ? { bg: T.dangerBg, fg: T.danger, label: 'Late' }
                            : stageStatusOf(s) === 'in_progress' ? { bg: '#dbeafe', fg: '#1d4ed8', label: 'In progress' }
                            : { bg: '#f1f5f9', fg: T.textMuted, label: 'Upcoming' }
                          const receivedCount = (s.materials || []).filter(m => m.status === 'received').length
                          // Per-stage rights: a manufacturer on their own assignment, a customer only on a
                          // stage assigned to them, an admin everywhere (see caps.js).
                          const writable = canWriteStage(currentUser, a, s)
                          const canItems = caps.manageChecklist && canManageStepLists(currentUser, a, s)
                          return (
                            <Fragment key={i}>
                            <tr className="tna-row" onClick={() => openUpdateStage(a.mid, i)} role="button" tabIndex={0} onKeyDown={activateOnKey(() => openUpdateStage(a.mid, i))}
                              style={{ borderTop: `1px solid ${T.border}`, cursor: 'pointer', background: done ? T.successBg : (isLate || s.blocked) ? T.dangerBg : 'transparent' }}>
                              <td className="tna-num" style={{ padding: '8px 10px', fontSize: 10, color: T.textLight }}>{i + 1}</td>
                              <td className="tna-step" style={{ padding: '8px 10px', minWidth: 200 }}>
                                <div style={{ fontSize: 12, fontWeight: 600, color: T.text }}>{s.name}</div>
                                {s.description && <div style={{ fontSize: 10, color: T.textLight, fontStyle: 'italic' }}>{s.description}</div>}
                                <FlexRow gap={6} style={{ marginTop: 2, flexWrap: 'wrap' }}>
                                  {kind !== 'quantity' && <span style={{ fontSize: 9, fontWeight: 700, color: T.textLight, textTransform: 'uppercase' }}>{kind}</span>}
                                  {(s.materials || []).length > 0 && (
                                    <span style={{ fontSize: 9, fontWeight: 800, padding: '1px 5px', borderRadius: 3, background: receivedCount === s.materials.length ? T.successBg : T.warningBg, color: receivedCount === s.materials.length ? T.success : T.warning, display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                                      <Package size={9} /> {receivedCount}/{s.materials.length}
                                    </span>
                                  )}
                                  {(s.updates || []).length > 0 && <span style={{ fontSize: 9, color: T.textMuted, display: 'inline-flex', alignItems: 'center', gap: 2 }}><MessageCircle size={9} /> {s.updates.length}</span>}
                                </FlexRow>
                              </td>
                              <td className={`tna-meta${s.responsibleName ? '' : ' tna-empty'}`} data-label="Owner" style={{ padding: '8px 10px', fontSize: 11, color: T.textMuted, whiteSpace: 'nowrap' }}>
                                {s.responsibleName || '—'}
                                {s.responsibleRole === 'buyer' && <div style={{ fontSize: 9, color: T.textLight }}>buyer</div>}
                              </td>
                              <td className={`tna-meta${startStr.length < 4 ? ' tna-empty' : ''}`} data-label="Start" style={{ padding: '8px 10px', fontSize: 11, color: T.textMuted, whiteSpace: 'nowrap', fontFamily: "'JetBrains Mono',monospace" }}>{startStr}</td>
                              <td className={`tna-meta${baseStr.length < 4 ? ' tna-empty' : ''}`} data-label="Planned" style={{ padding: '8px 10px', fontSize: 11, color: T.textLight, whiteSpace: 'nowrap', fontFamily: "'JetBrains Mono',monospace" }}>{baseStr}</td>
                              <td className={`tna-meta${etaStr.length < 4 ? ' tna-empty' : ''}`} data-label="Revised" style={{ padding: '8px 10px', fontSize: 11, fontWeight: isLate ? 700 : 500, color: isLate ? T.danger : T.text, whiteSpace: 'nowrap', fontFamily: "'JetBrains Mono',monospace" }}>{etaStr}</td>
                              <td className={`tna-meta${variance == null || variance === 0 ? ' tna-empty' : ''}`} style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                                {variance == null || variance === 0
                                  ? <span style={{ fontSize: 10, color: T.textLight }}>—</span>
                                  : <span style={{ fontSize: 10, fontWeight: 800, color: variance > 0 ? T.danger : T.success }}>{variance > 0 ? '+' : ''}{variance}d</span>}
                              </td>
                              <td className={`tna-meta${s.actualEnd ? '' : ' tna-empty'}`} data-label="Actual" style={{ padding: '8px 10px', fontSize: 11, color: T.textMuted, whiteSpace: 'nowrap', fontFamily: "'JetBrains Mono',monospace" }}>
                                {s.actualEnd ? fmtDate(s.actualEnd) : '—'}
                                {(() => {
                                  const av = stageActualVariance(s)
                                  return av != null && av !== 0 ? (
                                    <span style={{ marginLeft: 4, fontWeight: 800, color: av > 0 ? T.danger : T.success }}>
                                      {av > 0 ? '+' : ''}{av}d
                                    </span>
                                  ) : null
                                })()}
                              </td>
                              <td className="tna-state" style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                                <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 4, background: stateTone.bg, color: stateTone.fg }}>{stateTone.label}</span>
                              </td>
                              <td className="tna-progress" style={{ padding: '8px 10px', minWidth: 120 }}>
                                <div style={{ fontSize: 10, color: T.textMuted, marginBottom: 3 }}>{stageProgressLabel(s)}</div>
                                <div style={{ height: 4, background: '#e2e8f0', borderRadius: 2, overflow: 'hidden' }}>
                                  <div style={{ height: 4, background: done ? T.success : isLate ? T.danger : T.primary, borderRadius: 2, width: `${pct}%` }} />
                                </div>
                              </td>
                              <td className="tna-more" style={{ padding: '8px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                {caps.editPlan && !s.isDelivery && (
                                  <span style={{ display: 'inline-flex', gap: 2, marginRight: 6, verticalAlign: 'middle' }}>
                                    {[['up', i === 0, ChevronUp], ['down', !stages[i + 1] || !!stages[i + 1].isDelivery, ChevronDown]].map(([dir, off, Icon]) => (
                                      <button key={dir} type="button" title={`Move ${dir}`} aria-label={`Move ${s.name} ${dir}`} disabled={off || movingStage}
                                        onClick={e => { e.stopPropagation(); doMoveStage(a.mid, i, dir) }} onKeyDown={e => e.stopPropagation()}
                                        style={{ width: 22, height: 22, borderRadius: 5, border: `1px solid ${T.border}`, background: '#fff', cursor: off ? 'default' : 'pointer', opacity: off ? 0.35 : 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
                                        <Icon size={12} color={T.textMuted} />
                                      </button>
                                    ))}
                                  </span>
                                )}
                                <button className="tna-expand-btn" aria-label={rowExpanded ? `Hide ${s.name} updates` : `Show ${s.name} updates`} onClick={e => { e.stopPropagation(); setExpandedStage(rowExpanded ? null : rowKey) }} onKeyDown={e => e.stopPropagation()}
                                  style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2 }}>
                                  <span style={{ color: T.textMuted, display: 'inline-flex', transition: 'transform 0.15s', transform: rowExpanded ? 'rotate(90deg)' : 'rotate(0deg)' }}><ChevronRight size={14} /></span>
                                </button>
                              </td>
                            </tr>
                            {rowExpanded && (
                              <tr className="tna-detail">
                                <td colSpan={11} style={{ padding: 0, background: '#f8fafc', borderTop: `1px solid ${T.border}` }}>
                                <div onClick={e => e.stopPropagation()} style={{ padding: '12px 16px', cursor: 'default' }}>
                                  {s.blocked && s.blockedReason && (
                                    <div style={{ fontSize: 11, color: T.danger, background: T.dangerBg, borderRadius: 5, padding: '5px 9px', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 5 }}><AlertTriangle size={11} /> {s.blockedReason}</div>
                                  )}

                                  {kind === 'checklist' && (
                                    <>
                                      <div style={{ fontSize: 10, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>
                                        Checklist ({s.itemsDone || 0}/{s.itemsTotal || 0})
                                      </div>
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 12 }}>
                                        {(s.items || []).length === 0 && (
                                          <FlexRow gap={6}>
                                            <div style={{ fontSize: 11, color: T.textLight }}>No items yet.</div>
                                            {canItems && (order.colourways || []).length > 0 && (
                                              <Btn size="sm" variant="secondary" onClick={() => generateItemsFromColourways(a.mid, i, s.name)}>
                                                + One per colourway ({order.colourways.length})
                                              </Btn>
                                            )}
                                          </FlexRow>
                                        )}
                                        {(s.items || []).map((it, ii) => {
                                          const itemVariance = it.plannedDate && it.dueDate && it.plannedDate !== 'NA' && it.dueDate !== 'NA'
                                            ? dayNumber(it.dueDate) - dayNumber(it.plannedDate) : null
                                          return (
                                          <FlexRow key={ii} gap={8} style={{ background: '#fff', borderRadius: 6, padding: '5px 9px', border: `1px solid ${T.border}` }}>
                                            <button
                                              onClick={canItems ? () => toggleStageItem(a.mid, i, ii, it.status) : undefined}
                                              disabled={!canItems}
                                              title={canItems ? (it.status === 'done' ? 'Mark pending' : 'Mark done') : undefined}
                                              style={{ cursor: 'pointer', border: `1px solid ${it.status === 'done' ? T.success : T.border}`, background: it.status === 'done' ? T.success : '#fff', color: '#fff', borderRadius: 4, width: 18, height: 18, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                            >{it.status === 'done' ? <Check size={11} strokeWidth={3} /> : ''}</button>
                                            <span style={{ flex: 1, fontSize: 11, color: T.text, textDecoration: it.status === 'done' ? 'line-through' : 'none' }}>{it.name}</span>
                                            {it.dueDate && (
                                              <span style={{ fontSize: 9, color: T.textLight, fontFamily: "'JetBrains Mono',monospace", whiteSpace: 'nowrap' }} title={`Planned ${it.plannedDate === 'NA' ? 'N/A' : it.plannedDate ? fmtDate(it.plannedDate) : '—'}`}>
                                                {it.dueDate === 'NA' ? 'N/A' : fmtDate(it.dueDate)}{itemVariance != null && itemVariance !== 0 ? ` (${itemVariance > 0 ? '+' : ''}${itemVariance}d)` : ''}
                                              </span>
                                            )}
                                            {it.doneDate && (
                                              <span style={{ fontSize: 10, fontWeight: 700, color: T.success, fontFamily: "'JetBrains Mono',monospace", whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 2 }} title="Actual completion date">
                                                <Check size={10} strokeWidth={3} /> {fmtDate(it.doneDate)}
                                              </span>
                                            )}
                                            {canItems && <button onClick={() => removeChecklistItem(a.mid, i, ii)} title="Remove"
                                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: T.textLight, display: 'flex' }}><X size={12} /></button>}
                                          </FlexRow>
                                          )
                                        })}
                                      </div>
                                    </>
                                  )}

                                  <div style={{ fontSize: 10, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Updates</div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
                                    {(s.updates || []).length === 0 && <div style={{ fontSize: 11, color: T.textLight }}>No updates yet.</div>}
                                    {(s.updates || []).map((u, ui) => (
                                      <div key={ui} style={{ background: '#fff', borderRadius: 6, padding: '6px 10px', border: `1px solid ${T.border}` }}>
                                        <div style={{ fontSize: 11, color: T.text }}>{u.text}</div>
                                        <div style={{ fontSize: 9, color: T.textLight, marginTop: 2 }}>{u.byUserName || 'Someone'} · {fmtDate(u.at)}{u.fromFloor ? ' · from the factory floor' : ''}{u.aiRead ? ' · read by AI' : ''}{u.internal ? ' · not shown to the customer yet' : ''}</div>
{u.aiRead && u.original && <div style={{ fontSize: 10, color: T.textMuted, marginTop: 3, fontStyle: 'italic' }}>His words: {u.original}</div>}
                                      </div>
                                    ))}
                                  </div>
                                  {writable && <FlexRow gap={6}>
                                    <input
                                      value={updateDrafts[rowKey] || ''}
                                      onChange={e => setUpdateDrafts(d => ({ ...d, [rowKey]: e.target.value }))}
                                      onKeyDown={e => { if (e.key === 'Enter') submitStageUpdateNote(a.mid, i) }}
                                      placeholder="Add a progress update…"
                                      style={{ flex: 1, border: `1px solid ${T.border}`, borderRadius: 6, padding: '6px 8px', fontSize: 11, fontFamily: 'inherit' }}
                                    />
                                    <Btn size="sm" disabled={!(updateDrafts[rowKey] || '').trim()} onClick={() => submitStageUpdateNote(a.mid, i)}>Post</Btn>
                                  </FlexRow>}

                                  <div style={{ fontSize: 10, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.04em', margin: '12px 0 6px' }}>Materials / PO</div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                    {(s.materials || []).length === 0 && <div style={{ fontSize: 11, color: T.textLight }}>No materials tracked for this stage.</div>}
                                    {(s.materials || []).map((m, mi) => {
                                      const statusStyle = m.status === 'received' ? { bg: T.successBg, c: T.success, border: T.successBorder }
                                        : m.status === 'ordered' ? { bg: T.warningBg, c: T.warning, border: T.warningBorder }
                                        : { bg: '#f1f5f9', c: T.textMuted, border: T.border }
                                      return (
                                        <div key={mi} style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#fff', borderRadius: 6, padding: '6px 10px', border: `1px solid ${T.border}` }}>
                                          <div style={{ flex: 1, minWidth: 0 }}>
                                            <div style={{ fontSize: 11, fontWeight: 600, color: T.text }}>{m.name} - {m.requiredQty}{m.unit ? ` ${m.unit}` : ''}</div>
                                            <div style={{ fontSize: 10, color: T.textLight }}>{[m.supplier, m.poNumber, m.expectedDate].filter(Boolean).join(' · ') || '—'}</div>
                                          </div>
                                          <span style={{ fontSize: 9, fontWeight: 700, padding: '2px 8px', borderRadius: 10, background: statusStyle.bg, color: statusStyle.c, border: `1px solid ${statusStyle.border}`, whiteSpace: 'nowrap' }}>
                                            {m.status}
                                          </span>
                                        </div>
                                      )
                                    })}
                                  </div>
                                </div>
                                </td>
                              </tr>
                            )}
                            </Fragment>
                          )
                        })}
                          </tbody>
                        </table>
                      </div>

                      {a.note && (
                        <div style={{ marginTop: 12, background: '#f8fafc', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: T.textMuted, border: `1px solid ${T.border}`, display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                          <MessageCircle size={13} style={{ flexShrink: 0, marginTop: 2 }} /> {a.note}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {tab === 'stage_evidence' && (
            <div>
              {stageDocs.length === 0 ? (
                <EmptyState icon={<ImageIcon size={30} color={T.textLight} />} title="No stage evidence" desc="Images and docs uploaded for each production stage will appear here" />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {(selectedAsgn?.stages || []).map((s, i) => {
                    const sDocs = stageDocs.filter(d => d.stageIndex === i)
                    if (sDocs.length === 0) return null
                    const pct = s.totalUnits > 0 ? Math.round((s.unitsDone / s.totalUnits) * 100) : 0
                    const done = pct >= 100
                    return (
                      <div key={i} style={{ border: `1px solid ${done ? T.successBorder : T.border}`, borderRadius: 12, overflow: 'hidden' }}>
                        <div style={{ padding: '10px 16px', background: done ? T.successBg : '#f8fafc', borderBottom: `1px solid ${done ? T.successBorder : T.border}`, display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div style={{ width: 26, height: 26, borderRadius: '50%', background: done ? T.success : T.primary, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 800, flexShrink: 0 }}>
                            {done ? <Check size={12} strokeWidth={3} /> : i + 1}
                          </div>
                          <span style={{ fontSize: 13, fontWeight: 700, color: done ? T.success : T.text }}>{s.name}</span>
                          <span style={{ fontSize: 11, color: T.textMuted }}>{pct}%</span>
                          <FlexRow gap={8} style={{ marginLeft: 'auto' }}>
                            <span style={{ fontSize: 11, fontWeight: 700, color: '#1d4ed8', background: '#dbeafe', padding: '2px 8px', borderRadius: 10 }}>{sDocs.length} file{sDocs.length !== 1 ? 's' : ''}</span>
                            {caps.uploadStageEvidence && canWriteStage(currentUser, selectedAsgn, s) && <Btn size="sm" variant="outline" style={{ fontSize: 10 }} onClick={() => openStageDocUpload(effectiveMid, i)} icon={<Paperclip size={10} />}>Add</Btn>}
                          </FlexRow>
                        </div>
                        <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {sDocs.map(d => <DocCard key={d.id} doc={d} users={users} onGetData={getDocData} stageName={s.name} />)}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* ── Compliance Tab ── */}
          {tab === 'compliance' && (
            <div>
              <SectionLabel>Manufacturer Compliance Certificates</SectionLabel>
              {mfrDocs.length === 0 ? (
                <Alert type="info">No compliance certificates uploaded by manufacturers for this order.</Alert>
              ) : (
                mfrDocs.map(d => {
                  const asgn = order.assignments.find(a => String(a.mid) === String(d.mfrId))
                  return <DocCard key={d.id} doc={{ ...d, name: `${d.name} - ${asgn?.mfrCompany || '—'}` }} users={users} onGetData={getDocData} />
                })
              )}
            </div>
          )}

        </div>
      </Card>}
    </div>
  )
}

function InfoRow({ label, value, mono, badge }) {
  return (
    <div>
      <div style={{ fontSize: 10, fontWeight: 800, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>{label}</div>
      {badge ? (
        <Badge status={value} />
      ) : mono ? (
        <Mono style={{ fontSize: 13 }}>{value}</Mono>
      ) : (
        <div style={{ fontSize: 14, fontWeight: 600, color: T.text }}>{value}</div>
      )}
    </div>
  )
}

import axios from 'axios'

// Token is primarily an httpOnly cookie (set by the backend) — not accessible via JS.
// setStoredToken stores the user's ID (not the token) as a cross-tab sentinel so tabs
// can detect when a different user logs in and clear their stale session state.
const SENTINEL_KEY = 'tradio_session'
export const getStoredToken = () => localStorage.getItem(SENTINEL_KEY)
export const setStoredToken = (userId) => userId
  ? localStorage.setItem(SENTINEL_KEY, userId)
  : localStorage.removeItem(SENTINEL_KEY)

// Fallback auth token — stored, but NOT currently sent. It was meant to travel as an
// Authorization header when the cross-site cookie doesn't survive (iOS WebKit), but any
// custom header forces a CORS preflight, and Catalyst AppSail's edge answers preflight
// OPTIONS itself with no CORS headers (see the text/plain comment below) — so attaching
// this header doesn't fall back gracefully, it hard-blocks EVERY request for EVERYONE,
// not just iOS. Confirmed live: identical fetch with vs without the header goes from a
// normal 401 to a network-level "Failed to fetch". Left in place (unused) for whichever
// preflight-safe delivery mechanism (e.g. a query param, at the cost of the token
// appearing in server logs/history) replaces this — do not wire this back up as a
// request header without first confirming AppSail's preflight handling has changed.
const AUTH_TOKEN_KEY = 'tradio_auth_token'
export const getAuthToken = () => localStorage.getItem(AUTH_TOKEN_KEY)
export const setAuthToken = (token) => token
  ? localStorage.setItem(AUTH_TOKEN_KEY, token)
  : localStorage.removeItem(AUTH_TOKEN_KEY)

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  timeout: 30000,
  withCredentials: true, // sends the httpOnly cookie automatically
  // Sent as text/plain (a CORS-simple content type) so browsers skip the OPTIONS
  // preflight — Catalyst AppSail's edge doesn't add CORS headers to preflight
  // responses, which blocks the real request. Body is still JSON underneath.
  // Custom headers (e.g. Authorization) would force a preflight too — don't add any.
  headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
  transformRequest: [data => JSON.stringify(data)],
})

api.interceptors.response.use(
  r => r.data,
  err => {
    const url = err.config?.url || ''
    if (err.response?.status === 401 && !url.includes('/auth/')) {
      const hadSession = getStoredToken() !== null
      setStoredToken(null)
      setAuthToken(null)
      // Only reload if we had an active session — avoids reload loops on first page load
      if (hadSession) window.location.reload()
    }
    // An Error (not a bare string) so every `catch (err) { ... err?.message ... }`
    // call site actually gets the backend's real reason instead of silently
    // falling back to a generic message — a bare string has no .message.
    // The server's own code and extra fields ride along (code, distanceM, ...), for the screens that word a refusal themselves.
    const failure = new Error(err.response?.data?.error || 'Request failed')
    if (err.response?.data && typeof err.response.data === 'object') { failure.code = err.response.data.code; failure.data = err.response.data }
    return Promise.reject(failure)
  }
)

export const authApi = {
  login: (email, password) => api.post('/auth/login', { email, password }),
  me: () => api.get('/auth/me'),
  logout: () => api.post('/auth/logout'),
  changePassword: (currentPassword, newPassword) => api.post('/auth/change-password', { currentPassword, newPassword }),
  forgotPassword: email => api.post('/auth/forgot-password', { email }),
  resetPassword: (token, password) => api.post('/auth/reset-password', { token, password }),
  setLanguage: language => api.post('/auth/language', { language }),
}

export const ordersApi = {
  list: () => api.get('/orders'),
  get: id => api.get(`/orders/${id}`),
  create: data => api.post('/orders', data),
  update: (id, data) => api.post(`/orders/${id}`, data),
  // The customer's own style: its product photos (Tradio uses update).
  setPhotos: (id, photos) => api.post(`/orders/${id}/photos`, { photos }),
  setProductLink: (id, ecommerceLink) => api.post(`/orders/${id}/product-link`, { ecommerceLink }),
  setSizeBreakup: (id, breakup) => api.post(`/orders/${id}/size-breakup`, breakup),
  // The bill of materials checklist: its items (Tradio), its pictures, and a tick on an item at a factory.
  setBom: (id, items) => api.post(`/orders/${id}/bom`, { items }),
  bomImages: id => api.get(`/orders/${id}/bom/images`),
  // A colour name the style did not have: { colour, sameAs } (the same colour renamed) or { colour, isNew: true }.
  resolveColour: (id, body) => api.post(`/orders/${id}/colours/resolve`, body),
  checkBomItem: (id, itemId, mfrId, checked) => api.post(`/orders/${id}/bom/${itemId}/check`, { mfrId, checked }),
  // A photo of the item as seen at the factory (a data URL), or null to take it away.
  setBomEvidence: (id, itemId, mfrId, photo) => api.post(`/orders/${id}/bom/${itemId}/evidence`, { mfrId, photo }),
  // `reason` is optional and is kept, with a full copy of the style, in the dropped record.
  delete: (id, reason) => api.post(`/orders/${id}/delete`, reason ? { reason } : {}),
  updateAssignment: (orderId, mfrId, status, note) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}`, { status, note }),
  // Adds a manufacturer to a style that has none yet (or a second split) —
  // starts with an empty stage list; TNA is built separately afterward.
  addAssignment: (orderId, { mfrId, qty, sub, delivery }) =>
    api.post(`/orders/${orderId}/assignments`, { mfrId, qty, sub, ...(delivery ? { delivery } : {}) }),
  // Records how many pieces were actually delivered for a split (a whole number, or null to clear).
  setDeliveredQty: (orderId, mfrId, deliveredQty) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/delivered-qty`, { deliveredQty }),
  // Hands one manufacturer split to a different manufacturer: { newMfrId, qty? }. Plan and progress stay.
  reassignAssignment: (orderId, mfrId, data) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/reassign`, data),
  updateStage: (orderId, mfrId, stageIndex, data) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}`, data),
  updateStageDates: (orderId, mfrId, stageIndex, dates) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/eta`, dates),
  // One atomic write for many stages — replaces looping updateStageDates per row.
  // `stages` is [{index, status?, eta?, startDate?, responsibleId?, totalUnits?,
  // description?, kind?, blocked?, blockedReason?}].
  bulkUpdateStages: (orderId, mfrId, stages) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/bulk`, { stages }),
  addStageItem: (orderId, mfrId, stageIndex, data) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/items`, data),
  updateStageItem: (orderId, mfrId, stageIndex, lineIndex, data) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/items/${lineIndex}`, data),
  removeStageItem: (orderId, mfrId, stageIndex, lineIndex) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/items/${lineIndex}/delete`),
  escalate: (id, reason) =>
    api.post(`/orders/${id}/escalate`, { reason }),
  addStageUpdate: (orderId, mfrId, stageIndex, text) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/updates`, { text }),
  addStageMaterial: (orderId, mfrId, stageIndex, data) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/materials`, data),
  updateStageMaterial: (orderId, mfrId, stageIndex, lineIndex, data) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/materials/${lineIndex}`, data),
  removeStageMaterial: (orderId, mfrId, stageIndex, lineIndex) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/materials/${lineIndex}/delete`),
  removeStage: (orderId, mfrId, stageIndex) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/delete`),
  // Inserts a new stage into an already-created order's plan (admin only).
  // `data` is {index?, name, kind?, totalUnits?, startDate, eta, description?,
  // responsibleId?, status?, actualEnd?} — index omitted appends to the end.
  insertStage: (orderId, mfrId, data) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/insert`, data),
  // Fill an empty plan: { from: 'style', fromOrderId } or { from: 'template', startDate }.
  startPlan: (orderId, mfrId, data) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/start-plan`, data),
  // Move one step up or down the plan ('up' | 'down'); Delivery stays last.
  moveStage: (orderId, mfrId, stageIndex, direction) =>
    api.post(`/orders/${orderId}/assignments/${mfrId}/stages/${stageIndex}/move`, { direction }),
}

export const documentsApi = {
  list: () => api.get('/documents'),
  getData: id => api.get(`/documents/${id}/data`),
  upload: data => api.post('/documents', data),
  update: (id, data) => api.post(`/documents/${id}`, data),
  versions: id => api.get(`/documents/${id}/versions`),
  fileInto: (id, orderId) => api.post(`/documents/${id}/file`, { orderId }),
  remove: id => api.post(`/documents/${id}/delete`),
  // Master admin only: mark a measurement sheet as its style's Locked Measurement, or clear it.
  lock: (id, locked) => api.post(`/documents/${id}/lock`, { locked }),
  checkCertExpiry: () => api.post('/documents/cert-expiry-check'),
}

export const usersApi = {
  list: () => api.get('/users'),
  create: data => api.post('/users', data),
  update: (id, data) => api.post(`/users/${id}`, data),
  toggle: id => api.post(`/users/${id}/toggle`),
  resetPassword: id => api.post(`/users/${id}/reset-password`),
}

export const notificationsApi = {
  list: () => api.get('/notifications'),
  create: data => api.post('/notifications', data),
  markAllRead: () => api.post('/notifications/mark-all-read'),
  markOneRead: id => api.post(`/notifications/${id}/read`),
}

export const auditApi = {
  list: (params) => api.get('/audit', { params }),
}

export const ribbonsApi = {
  list: () => api.get('/ribbons'),
  listAll: () => api.get('/ribbons/all'),
  create: data => api.post('/ribbons', data),
  update: (id, data) => api.post(`/ribbons/${id}`, data),
  remove: id => api.post(`/ribbons/${id}/delete`),
}

export const actionItemsApi = {
  list: () => api.get('/action-items'),
  create: data => api.post('/action-items', data),
  update: (id, data) => api.post(`/action-items/${id}`, data),
  addUpdate: (id, text) => api.post(`/action-items/${id}/updates`, { text }),
}

// Spreadsheets of styles (Excel or CSV): upload, preview every row, then create. Admin only.
export const styleImportsApi = {
  upload: (filename, data) => api.post('/style-imports', { filename, data }, { timeout: 60000 }),
  preview: (id, masterOrderId, defaultPhase) => api.post(`/style-imports/${id}/preview`, { masterOrderId, ...(defaultPhase ? { defaultPhase } : {}) }, { timeout: 60000 }),
  commit: (id, masterOrderId, skipInvalid, defaultPhase) => api.post(`/style-imports/${id}/commit`, { masterOrderId, ...(skipInvalid ? { skipInvalid: true } : {}), ...(defaultPhase ? { defaultPhase } : {}) }, { timeout: 120000 }),
}

// What a customer asks to add (a sheet of styles, a replen) waits here for a master admin.
export const styleRequestsApi = {
  list: status => api.get('/style-requests', { params: status ? { status } : undefined }),
  // A customer's replen of several styles, or its new styles from the guided form: { kind: 'replen' | 'npd', items }.
  create: (kind, items) => api.post('/style-requests', { kind, items }, { timeout: 60000 }),
  // Tradio's Add replen: created at once under the master order chosen (no review).
  directReplen: (masterOrderId, items) => api.post('/style-requests/direct-replen', { masterOrderId, items }, { timeout: 120000 }),
  // The master order is the master admin's to choose at review: the preview checks a sheet against it, approval uses it.
  preview: (id, masterOrderId) => api.post(`/style-requests/${id}/preview`, masterOrderId ? { masterOrderId } : {}, { timeout: 60000 }),
  approve: (id, masterOrderId) => api.post(`/style-requests/${id}/approve`, masterOrderId ? { masterOrderId } : {}, { timeout: 120000 }),
  decline: (id, reason) => api.post(`/style-requests/${id}/decline`, reason ? { reason } : {}),
  cancel: id => api.post(`/style-requests/${id}/cancel`, {}),
}

export const assistantApi = {
  // A broad question can fan out into several tool calls, each its own
  // Anthropic round-trip (up to MAX_TOOL_LOOP_ITERATIONS server-side) — this
  // routinely takes longer than the client's default 30s timeout, so it gets
  // its own generous override rather than raising the default for every
  // other (much faster) endpoint.
  chat: (messages) => api.post('/assistant/chat', { messages }, { timeout: 120000 }),
}

// The quality module: a garment measured against the style's measurement sheet.
// A customer's SOP: one PDF per customer that says how its orders are made. Asked for by style (the server finds the
// customer) or by customer; Tradio admins save it.
// A customer's blank test forms (FPT / GPT requisition forms, protocols), listed in a style's Test Reports folder.
export const testFormsApi = {
  list: orderId => api.get('/test-forms', { params: { orderId } }),
  file: id => api.get(`/test-forms/${id}/file`, { timeout: 60000 }),
  add: body => api.post('/test-forms', body, { timeout: 120000 }),
  remove: id => api.post(`/test-forms/${id}/delete`),
}

// QC booking (admins): a final inspection booked with the customer's QA team; the form and email draft come back as files.
export const qcBookingsApi = {
  prefill: orderIds => api.get('/qc-bookings/prefill', { params: { orderIds: orderIds.join(',') } }),
  list: () => api.get('/qc-bookings'),
  create: body => api.post('/qc-bookings', body),
  files: id => api.get(`/qc-bookings/${id}/files`, { timeout: 60000 }),
  cancel: id => api.post(`/qc-bookings/${id}/cancel`),
}

export const sopsApi = {
  get: orderId => api.get('/sops', { params: { orderId } }),
  file: (orderId, lang = 'en') => api.get('/sops/file', { params: { orderId, ...(lang === 'hi' ? { lang } : {}) }, timeout: 60000 }),
  ask: (orderId, question, lang) => api.post('/sops/ask', { orderId, question, lang }, { timeout: 90000 }),
  save: (buyerId, body) => api.post(`/sops/${buyerId}`, body, { timeout: 120000 }),
}

export const measurementsApi = {
  spec: orderId => api.get('/measurements/spec', { params: { orderId } }),
  read: (orderId, tab, size, transcript) => api.post('/measurements/read', { orderId, tab, size, transcript }, { timeout: 60000 }),
  // A photo (up to three) of the paper he wrote the measurements on, read against the sheet's points.
  readPhoto: (orderId, tab, size, photos) => api.post('/measurements/read-photo', { orderId, tab, size, photos }, { timeout: 90000 }),
  save: body => api.post('/measurements', body, { timeout: 60000 }),
  // Saved as he goes: one unfinished session per style, factory, stage and size. No points discards it.
  saveDraft: body => api.post('/measurements/draft', body),
  list: orderId => api.get('/measurements', { params: { orderId } }),
  release: id => api.post(`/measurements/${id}/release`),
}

export const voiceApi = {
  // `terms`: names the speaker is likely to say (a client, a product, its colours, its steps), so they are heard right.
  transcribe: (audioDataUrl, terms) => api.post('/voice/transcribe', { audioDataUrl, ...(terms?.length ? { terms } : {}) }, { timeout: 30000 }),
  speak: (text, languageCode) => api.post('/voice/speak', { text, languageCode }, { timeout: 30000 }),
}

// A customer's saved production plan (one per customer).
export const planTemplatesApi = {
  // `orderId`: the plan that style takes (a replen run takes the customer's replen plan).
  get: (buyerId, orderId) => api.get(`/plan-templates/${buyerId}`, orderId ? { params: { orderId } } : undefined),
  save: (buyerId, fromOrderId, fromMfrId) => api.post(`/plan-templates/${buyerId}`, { fromOrderId, fromMfrId }),
}

export const masterOrdersApi = {
  list: () => api.get('/master-orders'),
  create: data => api.post('/master-orders', data),
  update: (id, data) => api.post(`/master-orders/${id}`, data),
  delete: (id, reason) => api.post(`/master-orders/${id}/delete`, reason ? { reason } : {}),
  dropped: id => api.get(`/master-orders/${id}/dropped`),
}

// Permanent record of dropped styles and master orders (admin only).
export const droppedApi = {
  list: params => api.get('/dropped', { params }),
  get: id => api.get(`/dropped/${id}`),
}

// The Partner Directory: Tradio's internal sourcing CRM (admin only; the server refuses everyone else).
export const partnerDirectoryApi = {
  list: params => api.get('/manufacturers', { params }),
  facets: () => api.get('/manufacturers/facets'),
  get: id => api.get(`/manufacturers/${id}`),
  create: data => api.post('/manufacturers', data),
  update: (id, data) => api.post(`/manufacturers/${id}`, data),
  remove: id => api.post(`/manufacturers/${id}/delete`),
  // The uploaded tile, fetched by the page itself (an <img> cannot carry the session); lists never carry image bytes.
  image: id => api.get(`/manufacturers/${id}/image`),
  // `thumb` is the small copy for the grid. thumbs() fetches many at once; `v` changes only when a tile does, so the browser may cache it.
  setImage: (id, image, thumb) => api.post(`/manufacturers/${id}/image`, { image, ...(thumb ? { thumb } : {}) }),
  thumbs: (ids, v) => api.get('/manufacturers/thumbs', { params: { ids: ids.join(','), v } }),
  csvPreview: csv => api.post('/manufacturers/csv/preview', { csv }, { timeout: 60000 }),
  importRows: data => api.post('/manufacturers/import', data, { timeout: 90000 }),
}

// SANDBOX ONLY, TEMPORARY (see backend/src/routes/viewAs.js)
export const viewAsApi = {
  options: () => api.get('/auth/view-as/options'),
  start: userId => api.post('/auth/view-as', { userId }),
  exit: () => api.post('/auth/view-as/exit'),
}

export const inboundApi = {
  upload: data => api.post('/inbound/upload', data, { timeout: 90000 }),
}

export const reviewApi = {
  queue: () => api.get('/review/queue'),
  approve: id => api.post(`/review/${id}/approve`, {}),
  correct: (id, body) => api.post(`/review/${id}/correct`, body),
  reject: id => api.post(`/review/${id}/reject`, {}),
  // Authenticated image fetch as a Blob (an <img src> can't carry our auth).
  media: id => api.get(`/review/${id}/media`, { responseType: 'blob' }),
}

// Factory visits: a coordinator's check-in and check-out, and the admins' list of them.
export const visitsApi = {
  mine: () => api.get('/visits/mine'),
  // Today's work at each of his factories: steps from the plan, open action items, yesterday's updates.
  work: () => api.get('/visits/work'),
  checkIn: (factoryId, point) => api.post('/visits/check-in', { factoryId, ...point }),
  checkOut: (id, point) => api.post(`/visits/${id}/check-out`, point),
  list: (params = {}) => api.get('/visits', { params }),
}

// Updates from the factory floor: a coordinator sends them, an account manager (any admin) acts on them.
export const fieldUpdatesApi = {
  send: data => api.post('/field-updates', data, { timeout: 90000 }),   // photos on mobile data take a while
  mine: () => api.get('/field-updates/mine'),
  list: (params = {}) => api.get('/field-updates', { params }),
  count: () => api.get('/field-updates/count'),
  move: (id, stageIndex) => api.post(`/field-updates/${id}/move`, { stageIndex }),
  action: (id, applied) => api.post(`/field-updates/${id}/action`, applied ? { applied } : {}),
  dismiss: id => api.post(`/field-updates/${id}/dismiss`),
  reopen: id => api.post(`/field-updates/${id}/reopen`),
  release: (id, photoIds) => api.post(`/field-updates/${id}/release`, { photoIds }),
}

export const floorApi = {
  feed: () => api.get('/floor/feed'),
}

export default api

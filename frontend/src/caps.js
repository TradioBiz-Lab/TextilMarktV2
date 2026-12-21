// What each role may do in the shared screens (Dashboard, Orders, Order detail,
// Documents, Reports, Action Items, Kriyaa). These mirror the server's rules
// exactly (backend/src/routes/orders.js, documents.js); the server is still the
// real gate, this just keeps the UI from offering buttons that would be refused.
//
//   admin        everything (master admin additionally: stage override, user setup)
//   manufacturer works their own assignment: progress, notes, materials, checklist,
//                evidence; cannot create/edit/delete orders or move planned dates
//   buyer        read-only, except a stage assigned to them (usually an approval):
//                they may post notes on it and set its status
//   coordinator  Tradio's Ops & QC coordinator: checks in and out at his allocated factories and reads the styles
//                made there (read only: no control on these screens is his), and sends updates on a step from
//                the floor, which an admin acts on
//                (the server refuses every request not on its list, backend/src/lib/coordinator.js)
export function capsFor(user) {
  const role = user?.role
  const isAdmin = role === 'admin'
  const isMaster = isAdmin && user?.adminType === 'master'
  const isMfr = role === 'manufacturer'
  const isBuyer = role === 'buyer'
  const isCoord = role === 'coordinator'
  return {
    role, isAdmin, isMaster, isMfr, isBuyer, isCoord,
    // Order lifecycle
    createOrders: isAdmin, editOrders: isAdmin, deleteOrders: isAdmin, assignManufacturers: isAdmin,
    // Planning (dates, stages, TNA import) is the coordinator's
    editPlan: isAdmin, overrideStage: isMaster,
    // A factory moves the revised end date of a step on its own split; nothing else in the plan (Ankit, 11 Dec 2026).
    editRevisedEnd: isAdmin || isMfr,
    // A factory has no Action Items tab for now: its pending steps on styles in production are on its dashboard (Ankit, 11 Dec 2026).
    seeActionItems: !isMfr,
    // Shipping the daily work
    manageMaterials: isAdmin || isMfr, manageChecklist: isAdmin || isMfr,
    uploadStageEvidence: isAdmin || isMfr,
    uploadProductPhoto: isAdmin || isBuyer,   // a customer on its own styles (POST /orders/:id/photos)
    uploadReferenceDocs: isAdmin || isBuyer,   // tech pack, measurements, pattern, lab dip
    // The customer's PO and Tradio's invoice: Tradio and the customer only, never a factory (the server enforces it).
    seePoInvoice: !isMfr && !isCoord,   // a coordinator sees what a factory sees: no commercial papers
    uploadPoInvoice: isAdmin || isBuyer,        // the customer uploads its PO; only Tradio issues invoices (uploadInvoices)
    uploadInvoices: isAdmin,
    uploadDeliveryDocs: isAdmin || isMfr,       // packing lists, carton stickers: Tradio and the factory that ships
    submitRequirement: isBuyer,
    // Reorder a production style as a replen, and import a sheet of NPD/Replen styles: Tradio and the customer (its own styles only; the server enforces it).
    orderReplen: isAdmin || isBuyer, importStyles: isAdmin || isBuyer,
    // The size breakup (pieces per colour and size): Tradio on any style, a customer on its own. A factory reads it.
    editSizeBreakup: isAdmin || isBuyer,
    // The quality module: measuring a garment against the style's sheet (Tradio, the factory, a coordinator); Tradio shares a record with the customer.
    recordMeasurements: isAdmin || isMfr || isCoord, shareMeasurements: isAdmin,
    // The bill of materials checklist: Tradio writes the list; Tradio and a coordinator (checked in at the factory) tick it.
    editBom: isAdmin, checkBom: isAdmin || isCoord,
    escalate: isBuyer,   // a customer raises a style with Tradio's master admins (in-app and email)
    manageCertificates: isMfr,
    // Admin-only surfaces
    seeStyleRequests: isMaster /* the review queue for what customers ask to add: master admins decide it (the server enforces it) */,
    seeUsers: isAdmin, seeAudit: isAdmin, seePartners: isAdmin /* the Partner Directory: Tradio's sourcing CRM, admins only (the server enforces it) */, seeReviewQueue: false /* retired until the WhatsApp integration; set to isAdmin to bring it back */, seeRibbonsAdmin: isAdmin, seeBuyerRequests: isAdmin,
    // Factory visits: a coordinator checks in and out; admins read who was where and when.
    checkInAtFactories: isCoord, seeVisits: isAdmin,
    // QC Booking: Tradio books a final inspection with the customer's QA team (Ankit, 21 Dec 2026; the server enforces it).
    seeQcBooking: isAdmin,
    // Updates from the floor: a coordinator sends them (photos, voice, words on a step); admins read and act on them.
    sendFieldUpdates: isCoord, seeFieldUpdates: isAdmin,
  }
}

/** May this user write to this stage of this assignment (progress, status, notes)? */
export function canWriteStage(user, asgn, stage) {
  if (!user) return false
  if (user.role === 'admin') return true
  if (user.role === 'manufacturer') return String(asgn?.mid) === String(user.id)
  // A buyer never writes the Delivery step: it decides when a split counts as delivered (server rule too).
  if (user.role === 'buyer') return !stage?.isDelivery && !!stage?.responsibleId && String(stage.responsibleId) === String(user.id)
  return false
}

/**
 * May this user manage a step's materials and checklist items? Tradio on any step (Tradio buys fabric too); a factory
 * only on the steps assigned to it, the same rule the server applies.
 */
export function canManageStepLists(user, asgn, stage) {
  if (user?.role === 'admin') return true
  return user?.role === 'manufacturer' && String(asgn?.mid) === String(user.id) && !!stage?.responsibleId && String(stage.responsibleId) === String(user.id)
}

/** May this user change this assignment's overall status (Processing / On Hold / Delayed / Delivered)? */
export function canSetAssignmentStatus(user, asgn) {
  if (user?.role === 'admin') return true
  return user?.role === 'manufacturer' && String(asgn?.mid) === String(user.id)
}

/** May this user edit or delete this master order (its name and season)? Tradio staff, as for orders. */
export function canEditMasterOrder(user, mo) {
  return !!mo && capsFor(user).editOrders
}

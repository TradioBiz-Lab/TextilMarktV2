# Tradio — MongoDB Schema Reference

> **Database:** MongoDB Atlas (Mongoose 8)
> **Connection env var:** `MONGO_DB_URI`

---

## Collections Overview

| Collection     | Purpose                                                | ID Type          |
|-----------------|--------------------------------------------------------|------------------|
| `users`         | All portal users (admin / buyer / manufacturer / coordinator) | ObjectId   |
| `orders`        | Purchase orders with embedded assignment + stage data  | String (custom)  |
| `masterorders`  | Groups of related orders for the same buyer/season     | String (custom)  |
| `documents`     | Files / certs / stage-evidence linked to orders or MFRs| ObjectId         |
| `notifications` | In-app alerts per user                                  | ObjectId         |
| `auditlogs`     | Immutable action trail (admin-visible)                  | ObjectId         |
| `ribbons`       | Admin-published banner alerts                           | ObjectId         |
| `inboundmessages` | Raw factory messages (photo, voice, text) and what the AI did with them | ObjectId |
| `droppedrecords` | Permanent record of every dropped style and deleted master order, with a full copy | ObjectId |
| `manufacturers` | Partner Directory: Tradio's internal sourcing CRM of manufacturers and suppliers (admin only) | ObjectId |
| `stylerequests` | A customer's request to add styles (a sheet, or a replen) waiting for a master admin to approve or decline | ObjectId |
| `styleimportuploads` | A sheet of styles (Excel or CSV) waiting to be previewed and created; removed after an hour | String (`imp_` + 16 hex) |
| `factoryvisits` | An Ops & QC coordinator's check-in and check-out at a factory, with where the phone was | ObjectId |
| `fieldupdates`  | A coordinator's update on a step from the factory floor (words, photos, a voice note), for an admin to act on | ObjectId |

---

## 1. `users`

Stores every portal account across all three roles.

```
{
  _id          ObjectId          auto
  email        String            unique, lowercase, required
  passwordHash String            bcrypt hash, required
  role         String            enum: ["admin", "buyer", "manufacturer", "coordinator"]
  assignedFactories [ObjectId]   coordinator only: the manufacturer accounts (users) he may check in at and whose styles he sees.
                                 Absent on every other role. Set by a master admin in User Setup
  adminType    String | null     enum: ["master", "user"] — only for role=admin
  company      String            required
  name         String            required
  phone        String | null
  whatsappNumber String | null    Zero Entry Capture: identifies a manufacturer on inbound WhatsApp messages (matched on the last 10 digits). Legacy users have no such field; treat undefined as null
  language     String            default: "hi" - preferred language for replies. Legacy users have no such field; treat undefined as "hi"
  code         String            max 5 chars, uppercase — company code (e.g. "ZAR", "TPR")
  isActive     Boolean           default: true
  mustChangePw       Boolean     default: false — force password change on next login
  passwordChangedAt  Date | null — JWTs issued before this are invalidated
  resetTokenHash     String | null  sha256 of the emailed self-service reset token (POST /api/auth/forgot-password);
                                    the token itself is never stored. Cleared when used
  resetTokenExpires  Date | null    30 minutes after the request; an expired token does nothing
  createdAt    Date              auto (timestamps)
  updatedAt    Date              auto (timestamps)
}
```

**Indexes:**
- `{ email: 1 }` — unique
- `{ role: 1, isActive: 1 }` — role-based list queries
- `{ code: 1 }` — unique, **partial** (only for `role` in `["buyer", "manufacturer"]`) —
  admins all share `code: "TRD"` and are excluded from the uniqueness constraint

**Rules:**
- `adminType` must be `null` for `buyer` and `manufacturer` roles
- Master admin (`adminType: "master"`) cannot be deactivated
- `code` is always `"TRD"` for admin and coordinator users (Tradio's own people); for buyers/manufacturers it must
  be unique (used to build order IDs)
- **A coordinator (Ops & QC) is fail-closed.** `requireAuth` refuses every request that is not on the list in
  `backend/src/lib/coordinator.js` (reads included), because most routes let an unknown role through as if it were
  an admin. He checks in and out at his allocated factories, reads the styles made there (never commercial papers,
  never another factory's split) and sends updates from the floor. His sign-in lasts 30 days and renews when the app
  opens; it ends at once when the account is switched off or its password reset. `language` (`hi` / `en`) is the
  language of his screens

---

## 2. `orders`

Purchase orders with manufacturer splits embedded as a sub-document array, each with its
own dynamic production-stage tracker.
Uses a human-readable custom string `_id` for traceability.

```
{
  _id           String            custom — format: {BUYER}-{MFR}-{CAT}-{SEASON}-{SEQ}
                                  e.g. "ZAR-TPR-TSHRT-SS26-001"
  masterOrderId String | null     → masterorders._id, optional grouping
  buyerId       ObjectId → users  required
  product       String            required (e.g. "Classic T-Shirt"), max 300 chars
  styleNumber   String            default: "", max 60 chars, optional. Shown as "Customer Style ID": the
                                  customer's own code for the style, distinct from the generated _id
                                  (shown as "Tradio Style ID")
  category      String            free-text (trimmed) — NOT enum-restricted server-side;
                                  frontend suggests: TSHRT, JEANS, BEDSH, SHIRT, DRESS,
                                  JACKET, POLO, SHORTS, HOODIE
  season        String            the customer's own season code (users.seasons, else SS26..SS28);
                                  checked by lib/seasons.js, not a schema enum
  phase         String            development | replen | production (default; styles from before the field are
                                  production). Development (New Product Development) and Replen (a reorder of an
                                  existing style) behave the same: no Delivery step, no delivery date or quantity
                                  needed yet; moving to production asks for them (lib/phases.js)
  totalQty      Number | null     min: 1. Required, except for a style in New Product Development or Replen with no
                                  manufacturer yet; it must be given before moving to production
  delivery      Date | null       the expected delivery date, optional: at creation, with the first
                                  manufacturer or later. A plan's Delivery step is dated with it; made
                                  without one it is undated (NA) and takes the date once it is given
  photos        [{image, colourway}] max 12 - the style's product photos, in order. `image` is an
                                  uploaded JPEG/PNG/WebP (data URL, under 1MB) or an http(s) link;
                                  `colourway` is one of `colourways[].name` or "". The first photo is
                                  the main one: writing `photos` also sets imageDataUrl / imageUrl.
  colourways    [{name, code}]    (each also has `origin`: '' | 'carried' | 'new', what Tradio said about a colour name a replen
                                  brought that the style did not have: the same colour renamed, or a new one needing a lab dip;
                                  set by POST /api/orders/:id/colours/resolve and kept across edits)
                                  max 40 — the colours this style is made in. `code` optionally
                                  carries a Pantone TPX/TCX reference. Held at order level so
                                  per-colour stages (dyeing, lab dips, FPT/GPT) generate their
                                  checklist items from one list instead of the names being
                                  retyped per step. A qty-per-colour-per-size grid is
                                  deliberately out of scope.
  ecommerceLink String            default: "", max 2000 chars — optional public product-page URL. An Amazon
                                  product link is saved short, https://www.amazon.<site>/dp/<ASIN> (lib/links.js)
  techPackLink  String            default: "", max 2000 chars — optional web link to the tech pack
                                  when it lives online (an uploaded tech pack is a `documents` entry)
  brand         String            default: "", max 60 — the customer's own brand the style is for
                                  (a customer can sell several, e.g. Cocoblu's FYLTR). Free text.
  replenOf      String            default: null — for a replen ordered from a style in production
                                  (POST /api/orders/:id/replen): the id of the style it reorders
  callout       String            default: "", max 500 chars — order-level risk/escalation
                                  note, e.g. "delayed a week — lab dip submission slipped"
  assignments   [Assignment]      embedded array, one entry per manufacturer split — MAY be
                                  empty: the creation wizard leaves a new style "unassigned"
                                  (no manufacturer, no stages) until an admin adds a
                                  manufacturer from the Style Detail page (POST
                                  /:orderId/assignments), which starts that assignment with
                                  stages: [] — TNA is then built via /stages/insert (one at a
                                  time) or /stages/bulk (CSV import) after that.
  createdAt     Date              auto
  updatedAt     Date              auto
}
```

### `sizeBreakup` (pieces per colour and size)

```
sizeBreakup: {
  sizes     [String]   the style's own sizes, in order ("28", "30", ... or "S", "M", ...); 1 to 24, each up to 12 characters
  rows      [{ colour: String, qty: [Number] }]   one row per colour; qty lines up with sizes; whole pieces, zero or more
  updatedBy ObjectId   who last saved it
  updatedAt Date
} | null               null (or absent) when the style has none yet
```

The pieces of each colour in each size, as the customer's order gives it (Cocoblu sends this grid with every purchase
order). Quantities only: no prices, barcodes or Amazon IDs. Rules are in `backend/src/lib/sizeBreakup.js`. Set with
`POST /api/orders/:id/size-breakup` by Tradio on any style, or by a customer on its own; an empty grid clears it. A
factory reads it and cannot write it. Every viewer of the style is sent it (`enrichOrder`), with its `total`. Its total
is not forced to match `totalQty`: the page says so when they differ. A row's colour need not be one of `colourways`;
a style with no colours has one unnamed row. The customer (or Tradio) and each factory on the style are notified of a
change, and it is audited as `Size Breakup Updated`.

### Embedded: `assignments`

```
{
  _id       ObjectId            auto (sub-document _id)
  mfrId     ObjectId → users    required — manufacturer assigned
  qty       Number              required, min: 1
  deliveredQty Number           pieces actually delivered, default null (= not recorded); often differs from qty,
                                recorded via POST .../delivered-qty by Tradio or the split's factory, never rewrites qty
  onHoldSince  Date | null       the day this split was put On Hold; a new reason on the same hold keeps it, leaving
                                On Hold clears it. A style on hold for over 30 days counts as settled, and a master
                                order whose styles are all delivered or settled lists last (`masterOrderComplete`,
                                frontend/src/constants.js). The screens call the `replen` stage Pre-Production.
  status    String              enum (see Order Status Values below), default: "Processing"
  sub       String              split label — "M1", "M2", … (unique per order)
  note      String              latest free-text note, default: ""
  stages    [Stage]             embedded array — dynamic count, see below
  updatedAt Date                last status/stage change, default: now
}
```

**Order Status Values** (order-level overlay — does NOT reset stage progress):
`Processing` | `On Hold` | `Delayed` | `Delivered`

**The Delivery step.** Every plan ends in a stage with `isDelivery: true` (named "Delivery", kind
`milestone`, target 1, planned for the order's promised `delivery` date, which is the one date it
needs). It is added automatically when an order is created, when a manufacturer is added to a
style, and by `backend/src/db/addDeliveryStep.js` for older plans. Rules, all enforced server-side:
- it is always last: a step inserted at or after it lands in front of it, a second one is rejected,
  and a plan that names a Delivery step anywhere but last is rejected at creation
- it cannot be deleted
- closing it (`status: done`, single or bulk route) sets that manufacturer split's `status` to
  `Delivered`; reopening it sets a `Delivered` split back to `Processing`. A manual `Delayed` or
  `On Hold` is left alone while the step moves between open states
- factory messages (Zero Entry Capture) never close it on their own; they go to the review queue
- a plan with no flagged step (created before this feature, until migrated) behaves as before,
  with the status set by hand

> ⚠️ This is a flat 4-value enum (`ORDER_STATUS_VALUES` in `backend/src/models/Order.js`),
> **not** the 8-step flow (`Order Confirmed → ... → Delivered`) referenced in some legacy
> frontend constants (`STATUS_FLOW` in `frontend/src/constants.js`). The legacy flow is
> unused by the current schema/API — don't validate against it.

### Embedded: `stages` (per assignment)

Dynamic array — count and names are set per-order at creation time (admin can define
custom stage names, or fall back to the default 12):

```
DEFAULT_STAGE_NAMES = [
  "Lab Dip Approval", "PP Sample",
  "Material Sourcing", "Knitting", "Dyeing", "Processing",
  "Cutting", "Stitching", "Finishing", "Packing", "QC", "Dispatch",
]
```

```
{
  name:       String   required — stage display name
  unitsDone:  Number   default: 0, min: 0 — cannot exceed totalUnits
  totalUnits: Number   required, min: 0 — target quantity for this stage; defaults to the
                       assignment's qty but is independently editable (not every stage
                       tracks the full order qty, e.g. "Lab Dip Approval" might target
                       3 dips, not 600 pieces)
  startDate:  String | null   ISO date string or "NA" — required at creation (planned start)
  eta:        String | null   ISO date string or "NA", or null. The CURRENT (revised) end
                       date — null until it's explicitly revised (see below); this is the
                       one that moves.
  baselineEta: String | null  ISO date string or "NA" — required at creation (the one end
                       date the admin/CSV actually supplies goes here, not into `eta`). The
                       originally planned end date, frozen. See below.
  actualEnd:  String | null   when the stage actually finished. Auto-stamped/cleared
                       alongside `status` (never hand-edited) — see below.
  stageDate:  String | null   date set by manufacturer when working this stage (actual, not planned)
  note:       String   default: "" — latest free-text note for this stage
  description: String  default: "", max 1000 chars — static description of what this
                       stage involves, separate from `note` (the transient last-update note)
  responsibleId: ObjectId | null → users   admin, manufacturer, OR buyer accountable for this stage
  kind:       String | null   enum: ["milestone","checklist","quantity"]. null on documents
                       predating the field — read via stageKindOf(), which resolves null to
                       "quantity" (exactly the old behaviour).
  status:     String | null   enum: ["not_started","in_progress","done"]. null on legacy
                       documents — read via deriveStageStatus(), never raw.
  blocked:       Boolean  default: false — orthogonal to status; a stage can be in_progress
                       AND blocked (two colourways dyeing, the third awaiting a sample)
  blockedReason: String   default: "", max 300 chars
  isDelivery    Boolean   default: false. True on the mandatory last step of every plan (see "The Delivery
                          step" below). False on every stage that predates it
  updates:    [StageUpdate]   embedded array — ticket-style progress log, see below
  materials:  [StageMaterial] embedded array — procurement checklist, see below
  items:      [StageItem]     embedded array — the stage's own deliverables, see below
}
```

**Required at creation:** the admin/CSV still supplies exactly one end date per stage — it
must be an explicit date or the literal `"NA"`, never blank — enforced in
`validateAndCreateOrder` (`backend/src/routes/orders.js`). That single submitted date is
written into `baselineEta` only; `eta` itself starts `null` and is set for the first time
only when the stage's schedule is explicitly revised (the `/eta` route or `/stages/bulk`) —
the `/stages/insert` route applies the same `eta: null, baselineEta: <submitted>` split for a
stage added later. When `startDate` and the submitted end date are both real (non-`"NA"`)
dates, `startDate` must be on or before it. There is deliberately **no cross-stage date
rule** — overlapping windows are legal and expected.

**Stage kinds.** Most real TNA steps are milestones: of the 16 steps in a Cocoblu plan only
Production counts garments. `kind` selects how a stage measures done:

| kind | progress is | `totalUnits` default at creation |
|---|---|---|
| `milestone` | `status` alone | 1 |
| `checklist` | `items[]` — N discrete deliverables | 1 |
| `quantity` | `unitsDone / totalUnits` | the assignment's qty |

**The units mirror.** `status` and `unitsDone` are always written together and can never
disagree. For `quantity` stages units are authoritative and status is derived; for the other
two, status is authoritative and `unitsDone` is set to `totalUnits` when done, else 0. This is
load-bearing: five frontend surfaces find the active stage with `unitsDone < totalUnits`, and
the mirror lets them keep working unchanged across a frontend/backend version skew (Slate
auto-deploys on push, AppSail does not). `totalUnits` must never be 0 on a non-quantity stage —
`0 < 0` is false, which would read as permanently complete.

**Baseline vs revised end date.** `eta` is the live date; `baselineEta` is what was originally
planned, so slippage (`etaVarianceDays`, computed in `enrichOrder`, never stored) is
measurable. `baselineEta` is set at creation from the one date the admin/CSV supplies; `eta`
itself starts `null` and is only ever written by an explicit revision (`/eta`, `/stages/bulk`,
or a master-only direct override). For stages predating this split (created before this
behavior existed, or predating the `baselineEta` field entirely) it is captured **lazily**:
the `/eta` and bulk routes write the *pre-update* `eta` into `baselineEta` the first time the
date changes. A read-time `baselineEta ?? eta` fallback alone would be wrong — it moves with
`eta` and pins variance at zero forever. Those stages honestly report 0 days of slippage until
their first revision; the original baseline is genuinely gone and is not invented.

**`effectiveEta`.** Because `eta` is routinely `null` for any stage that hasn't been revised
yet, every consumer that does overdue detection, sorting, or delivery-risk/variance math reads
through a shared `effectiveEta(stage)` helper instead of raw `stage.eta`: it returns `eta` if
that's a real date, else `baselineEta` if that's real, else `null`. Backend:
`backend/src/lib/stageMath.js` (also used internally by `stageEtaVarianceDays` in
`backend/src/models/Order.js`, and by the `/eta` route's own start-vs-end ordering check).
Frontend: `frontend/src/constants.js`. Sites that intentionally show the raw, possibly-blank
`eta` as distinct from `baselineEta` — e.g. a "Revised" column sitting next to a separate
"Planned" column, or a tooltip's `Planned: X → Revised: Y` line — deliberately do NOT use
`effectiveEta` and keep reading `stage.eta` directly, since showing blank/NA there is the
correct signal that no revision has happened.

**Actual end date.** `actualEnd` is set the moment a stage's derived `status` reaches `"done"`
(`deriveActualEnd()` in `Order.js`) and cleared back to `null` on reopen — the same
auto-stamp/clear shape already used for `items[].doneDate`. It answers the Excel sheet's
"Actual End Date" column: when a step *really* finished, as distinct from `eta` (when it's due).
Written at the same three call sites as `status`/`unitsDone`: the general stage-update route,
the bulk route, and the `/eta` route's kind-flip branch. Legacy stages read `null` — honest,
since there's no way to know when a pre-existing "done" stage actually closed.

**Checklist full-close gate.** A `checklist`-kind stage cannot have its `status` set to `"done"`
while any of its own `items[]` is still `"pending"` — rejected with a 400 naming how many are
left. No override (unlike the materials gate): this is the stage agreeing with its own
checklist, not an external PO dependency. `milestone` and `quantity` kinds are unaffected.

**Legacy documents are normalized on read, not migrated.** Every order read is `.lean()`, so
Mongoose never applies schema defaults to documents written before a field existed — they come
back `undefined`. `enrichOrder()` is the single serialization point and resolves them there.
Consequence: **a new stage field that isn't added to `enrichOrder` is invisible to the
frontend.**

### Collection: `measurementsessions` (the quality module)

One garment measured against the style's measurement sheet (`routes/measurements.js`, `lib/measurementSheet.js`).

```
{
  orderId: String → orders, mfrId: ObjectId → users (the factory), by: ObjectId → users, byName, byRole
  status: "draft" | "final"
  stage: "fit" | "pp" | "inline" | "final", size: String
  sourceDocumentId: ObjectId → documents (the style's sheet: its Locked Measurement, else the newest), sourceTab: String
  method: "voice" | "photo" | "typed", transcript: String
  points: [{ name, spec (number or text), tol, measured, diff, ok (null = not judged) }]
  measuredCount, outOfTolerance: Number
  resultDocumentId: ObjectId → documents, releasedAt, releasedBy, at
}
```

- A `draft` is a garment still being measured: the page saves it as he goes (`POST /api/measurements/draft`), there is
  one per style, factory, stage and size (a partial unique index), anyone who may record there resumes it on any
  device, it has no workbook, and sending no values deletes it. Finishing (`POST /api/measurements`) turns the same
  record `final`. A final session is never deleted. The customer never sees a draft.
- Values get in three ways: spoken (`POST /api/measurements/read`, a transcript read by AI), a photo of his
  handwritten paper (`POST /api/measurements/read-photo`, up to three photos read by AI; the photo is not kept), or
  typed. Both readers only fill the page for him to check; nothing is saved until the page saves.
- The sheet is read from the workbook each time (tabs, sizes, points, tolerance); nothing about it is stored.
- Saving makes the workbook for that step only: ONE tab, the tab measured against, in the sheet's own format (headings,
  every size, comments, pictures), named for the step (`FIT`, `PP`, `INLINE QC`, `FINAL QC`) with its "SAMPLE STAGE"
  heading saying the step. The sheet's own review column gets "ok" or the difference, a "<SIZE> MEASURED" column holds
  the value (a free column of the table; a column cannot be inserted because the size cells are linked formulas), cells
  outside tolerance are red, and review notes from an earlier review are cleared. Another size measured at the same
  step, factory and tab is added to that step's last workbook; a different step always starts from the sheet.
- The copy is a `measurements` Document with `measurementSessionId`, label `fit_approval` / `pp_approval` / `inline_qc` / `final_qc`,
  `internal: true` until an admin releases the session (`POST /api/measurements/:id/release`). It is never the spec.
- Who records: an admin, a factory on its own split, a coordinator at an allocated factory (no check-in needed).

### Embedded: `bom` (the bill of materials checklist)

```
bom: null | {
  items: [{
    id: String            short random id, kept across edits
    section, name, description, perPiece, forOrder: String   (no prices)
    vendor, vendorContact: String   the nominated vendor and how to reach them (lines of people, numbers, email;
                                    80 / 400 characters). Contacts only, no terms. Never sent to the customer.
    hasImage: Boolean     its picture is in `bomimages` (orderId + itemId)
    checks: [{ mfrId: ObjectId → users, by: ObjectId → users, byName: String, at: Date }]   one per factory
    evidence: [{ mfrId, docId: ObjectId → documents, by, byName, at }]   an optional photo, one per factory
  }],
  updatedBy: ObjectId → users, updatedAt: Date
}
```

- Tradio writes the list (`POST /api/orders/:id/bom`); an item that keeps its `id` keeps its ticks and picture.
- A tick means "seen at this factory" (`POST /api/orders/:id/bom/:itemId/check { mfrId, checked }`): a coordinator at one
  of his factories while checked in there (409 `CHECK_IN_FIRST` otherwise), or an admin. One tick per item per factory.
- An optional photo of the item at the factory (`POST /api/orders/:id/bom/:itemId/evidence { mfrId, photo }`, same people
  and rule as a tick; `photo: null` removes it): a Document of type `bom_evidence` with `bomItemId`, `internal: true`, kept
  in the file store like the other floor photos. A new photo replaces the last; adding one also ticks the item.
- Everyone on the style reads the items. A factory or coordinator is sent only its own factories' ticks; a customer none.
- A line's picture is a shared record: `items[].pictureId` → collection `trimpictures`
  `{ hash (SHA-256 of the bytes, unique), mimeType, size, dataUrl | storage: { driver, bucket, key } }`. The same picture
  put on another style finds the record by its hash, so a label on ten styles is one file, kept through the file store
  (`lib/fileStore.js`, key `trims/<hash>.<ext>`; Stratus on Live). `GET /api/orders/:id/bom/images` returns a style's
  pictures by item id as data URLs (`lib/trimPictures.js`); `pictureId` is never sent to the browser. Taking a picture
  off a line only clears the pointer: the file stays for the styles that still show it.
- Collection `bomimages` (`{ orderId, itemId, dataUrl }`) is where pictures were kept before, one copy per style. A row
  is moved to `trimpictures` the first time that style's pictures are read on the server, and removed. A picture loaded
  by `scripts/setBom.mjs` sits in `trimpictures.dataUrl` until its first read, when the server moves it to the driver.

### Embedded: `stages[].updates`

```
{
  text:   String    required, max 1000 chars
  byUser: ObjectId → users   required
  at:     Date      default: now
}
```

A coordinator's update from the factory floor (section 16) adds an entry with two more fields: `fieldUpdateId`
(ObjectId, ref `fieldupdates`) and `internal` (Boolean). While `internal` is true the entry is not sent to a customer
(`enrichOrder` drops it for a buyer); an admin's release clears it. The API marks such entries `fromFloor: true`.
Once the AI has read the update, `text` becomes its plain English reading, `aiRead` is true and `original` keeps his
own words (sent to Tradio and the factory, never to a customer). With no reading the entry stays as he sent it.

### Embedded: `stages[].materials`

Raw-material/trim procurement checklist for a stage — any stage may have zero or more
lines (not tied to a specific stage name). **Gating rule:** if a stage has 1+ material
lines, `unitsDone` cannot be advanced past its current value while any line's `status`
isn't `"received"` — enforced in the general stage-update route
(`backend/src/routes/orders.js`), applying uniformly to manufacturer updates and admin
Stage Override alike. Stages with an empty `materials[]` are unaffected.

```
{
  name:         String   required, max 200 chars — e.g. "Main fabric — Cotton Spandex"
  requiredQty:  Number   required, min: 0
  unit:         String   default: "" — e.g. "m", "pcs", "kg"
  supplier:     String   default: "" — free text, no separate Supplier collection
  poNumber:     String   default: ""
  expectedDate: String | null   ISO date string or "NA"
  status:       String   enum: ["pending","ordered","received"], default: "pending"
  orderedQty:   Number   default: 0, min: 0
  receivedQty:  Number   default: 0, min: 0
  note:         String   default: ""
}
```

### Embedded: `stages[].items`

The deliverables a `checklist` stage produces — a step is often several things finishing on
different days ("three lab dips, not submitted together"; "Dyeing started: Peacot, Brown,
Olivine to follow"). Distinct from `materials`, which are procurement and **gate** the stage;
items **are** the stage's own work and gate nothing.

```
{
  name:      String   required, max 200 chars — e.g. "Lab Dip — Peacot"
  colourway: String   default: "" — matches an order.colourways[].name when per-colour
  status:    String   enum: ["pending","done"], default: "pending"
  plannedDate: String | null   the originally planned due date, frozen. Same
                       lazy-backfill pattern as stage.baselineEta vs stage.eta — captured
                       on the items-update route the first time `dueDate` is revised.
  dueDate:   String | null   ISO date string or "NA" — the CURRENT (revised) due date
  doneDate:  String | null   stamped automatically when status flips to "done" — this
                       item's "actual" date
  note:      String   default: ""
}
```

Max 60 items per stage. `POST …/items` with `{ fromColourways: true }` fans out one line per
`order.colourways`, so the same colour names aren't retyped on every per-colour step.
`enrichOrder` additionally emits `itemsDone` / `itemsTotal`.

**Who can manage `updates` / `materials` / `items`:** any admin, or the stage's own
`responsibleId`. Manufacturers may only act within their own assignment. **Buyers are denied
outright on all three** — an explicit check, not a side effect of their never being
`responsibleId`, which is no longer true (see the carve-out below).

**Buyer carve-out (narrow, deliberate).** BRD §3 says buyers never write stage fields. One
exception: a buyer who is a stage's `responsibleId` may set that stage's `status`, `blocked`
and `blockedReason` — nothing else. Real TNA plans assign the approval steps (lab dip, FPT/PP/
GPT, final inspection) to the buyer, roughly a third of the plan. Dates, units, notes,
responsibility, materials, items and order status all remain forbidden, on every route.

**Stages are independent.** There is no sequential reset. The previous rule zeroed `unitsDone`
*and* `note` on every later stage on every write — including note-only saves and master
overrides — destroying typed work to maintain a property nothing read, and it is wrong for the
domain: real TNA steps overlap (FPT/PP/GPT samples run concurrently; PP approval starts before
FPT approval closes). Completing a stage while an earlier one is still open now returns a
**non-blocking `warnings[]`** on the response instead.

**Indexes:**
- `{ buyerId: 1, createdAt: -1 }` — buyer order list
- `{ "assignments.mfrId": 1, createdAt: -1 }` — manufacturer order list

**Visibility rule:** manufacturers only ever see their **own** assignment entry —
`enrichOrder()` in `routes/orders.js` filters out other manufacturers' qty/status/notes/stages.

---

## 3. `masterorders`

Optional grouping of related orders for the same buyer (e.g. one season's full program).

```
{
  _id       String            custom — format: MO-{BuyerCode}-{Season}-{NNN}
  buyerId   ObjectId → users  required
  orderName String            required, trim, max 200 chars
  season    String            the customer's own season code (see orders.season)
  poNumber  String            default "", max 60 - the customer's own PO number for this buy
  poDate    Date | null       the customer's PO date
  shipBy    Date | null       when the customer needs the buy shipped (each style's own delivery
                              date is set when its manufacturer is added)
  notes     String            default "", max 2000
  currency  String            default "", a 3-letter code (INR, USD, ...)
  price     Number | null     min 0, at most 2 decimals - the order value
  paymentTerms String         default "", max 200
  incoterm  String            default "", one of EXW FCA FAS FOB CFR CIF CPT CIP DAP DPU DDP
  shipTo    String            default "", max 500 - where the goods ship to
  createdBy ObjectId → users  required — admin who created it
  createdAt Date              auto
  updatedAt Date              auto
}
```

**Indexes:**
- `{ buyerId: 1, createdAt: -1 }`

**Notes:**
- An `order.masterOrderId` referencing a master order must belong to the **same buyer**
  (enforced at order-creation time).
- A manufacturer lists only the master orders its own orders belong to, read-only. It gets `shipBy` but
  never the customer's `poNumber`, `poDate`, `notes`, `price`, `currency` or `paymentTerms` (they come back blank), the same rule that keeps
  the PO file from factories.

---

## 4. `documents`

Uploaded files, certificates, and production-stage evidence. A document belongs to a
manufacturer, an order, or both — or is stage-evidence tied to a specific stage index.

```
{
  _id         ObjectId            auto
  type        String              enum — see Document Types below
  name        String              required, trim — display name

  mfrId       ObjectId → users    nullable — manufacturer the doc/cert belongs to
  orderId     String → orders     nullable — order the document belongs to
  masterOrderId String → masterorders nullable — set for a file that belongs to a whole master
                                  order (e.g. the customer PO attached at creation). Admin-only

  issueDate   Date                default: now
  expiryDate  Date | null         for certs that expire

  uploadedBy  ObjectId → users    required
  issuer      String | null       issuing authority (e.g. "BSCI Global")
  version     Number              document version, default: 1
  isActive    Boolean             soft-delete flag, default: true
  versionOf   ObjectId → documents nullable - set on an earlier version: replacing a document's file or link
                                  copies the old one into its own record (isActive false, versionOf = the live
                                  document). It opens under the same rules as the live one, while that is live
  replacedAt  Date | null         when that earlier version was replaced
  replacedByUser ObjectId → users nullable - who replaced it
  filedAt     Date | null         a requirement the customer sent in without a style, once Tradio filed it into one of
                                  that customer's styles (POST /api/documents/:id/file sets orderId too)
  filedBy     ObjectId → users    nullable - who filed it

  stageIndex  Number | null       min: 0 — index into the relevant assignment's stages[],
                                  null for non-stage documents
  materialLineIndex Number | null min: 0 — index into stages[stageIndex].materials[],
                                  set only for PO document attachments on a specific
                                  materials/PO checklist line; requires stageIndex
  notes       String | null       free-text context, esp. for text-only stage evidence
  sourceMessageId ObjectId → inboundmessages  nullable, default null - set when this evidence was created from an inbound factory message (type floor_evidence). Rejecting that message soft-deletes (isActive=false) every document carrying its id

  dataUrl     String | null       base64 data URL (inline file)
  externalUrl String | null       external link (e.g. Zoho/Drive share URL)
  fileName    String | null       original file name
  fileSize    Number | null       bytes
  mimeType    String | null       e.g. "application/pdf"

  createdAt   Date                auto (= uploadedAt)
  updatedAt   Date                auto
}
```

**Measurement sheets** (`type: 'measurements'`) carry `measurementLabel` (customer_submission | fit_approval | pp_approval), required on
every new upload. `locked` / `lockedBy` / `lockedAt` mark the style's **Locked Measurement**: only a master admin sets or clears it
(`POST /api/documents/:id/lock`), a style has at most one (locking another sheet moves it), it needs a label, and while it is
set the sheet cannot be replaced, relabelled or deleted by anyone. A replaced file's earlier copy is never locked.


> For non-stage documents, exactly one of `dataUrl` / `externalUrl` is set. Stage-evidence
> documents (`stageIndex != null`) may have neither if `notes` alone captures the evidence.

**Document Types** (`type` enum):
- General: `PO`, `tech_pack`, `cost_sheet`, `RFQ`, `terms`. `buyer_order` is the old name for the
  customer's PO: old records read back as `PO`, and an upload sent with it is saved as `PO`
- Commercial (`PO`, `invoice`, `cost_sheet`, `terms`): Tradio and the customer only. In the Tradio portal a
  factory never lists, opens or uploads them
- Certifications: `compliance_cert`, `factory_audit`, `chemical_cert`,
  `environmental_cert`, `insurance`
- Style reference: `measurements`, `bom` (bill of materials: fabric, trims, labels, packing; no prices, so a factory
  and a coordinator read it), `pattern`, `lab_dip`, `test_report`
- Manufacturer profile: `mfr_profile`
- Stage evidence: `material_po`, `knitting_grn`, `knitting_qc`, `dyeing_grn`, `dyeing_qc`,
  `processing_grn`, `processing_qc`, `cutting_qc`, `stitching_qc`, `final_qc`, `packing_qc`,
  `dispatch_docs`
- Auto-captured: `floor_evidence` (photo, voice note or challan from a factory message; attaches to any stage)

The frontend offers evidence types per stage from `STAGE_DOC_TYPES` in `frontend/src/constants.js`, keyed by position in the 12-step default plan. Stored documents are matched to a stage by `orderId` + `stageIndex` only, never by type.

**Indexes:**
- `{ mfrId: 1, isActive: 1 }` — manufacturer cert queries
- `{ orderId: 1, isActive: 1 }` — order document queries
- `{ masterOrderId: 1 }` — files attached to a master order
- `{ versionOf: 1 }` (partial, set rows only): a document's earlier versions (`GET /api/documents/:id/versions`)
- `{ expiryDate: 1 }` — expiry alert cron jobs
- `{ uploadedBy: 1 }` — audit queries
- `{ createdAt: -1 }` — list sort (avoids in-memory sort on Atlas)

**Visibility rules:**
| Role         | Can see                                                              |
|--------------|------------------------------------------------------------------------|
| Admin        | All active documents                                                    |
| Buyer        | Docs for their orders and master orders + certs of manufacturers assigned to those orders|
| Manufacturer | Their own certs + docs for orders they are assigned to                 |

**A coordinator's files (section 16).** Four more fields, absent or false on every other document:
`fieldUpdateId` (ObjectId, ref `fieldupdates`), `internal` (Boolean: kept from the customer until an admin releases the
update), `tradioOnly` (Boolean: the voice recording, kept from the factory and the customer for good) and
`storage: { driver, bucket, key }` (set when the file's bytes are kept outside the database by `lib/fileStore.js`;
`dataUrl` is then null and `GET /api/documents/:id/data` fetches the bytes after its usual access checks). Only
`routes/fieldUpdates.js` writes through the file store; `FILE_STORE` names the driver and defaults to `mongo` (the
database, as before); `stratus` with `STRATUS_BUCKET` keeps them in Zoho Catalyst's file storage (docs/RUNBOOK.md
section 9). A coordinator reads the documents of the styles at his factories like a factory does: nothing in
`HIDDEN_FROM_FACTORIES`, nothing of another factory.

---

## 5. `notifications`

Per-user in-app alerts. Never deleted — only marked as read.

```
{
  _id     ObjectId            auto
  toUser  ObjectId → users    required — recipient
  type    String              enum: ["status", "order", "alert"]
  msg     String              required — display text
  orderId String → orders     nullable — associated order (if any)
  isRead  Boolean             default: false
  createdAt Date              auto
  updatedAt Date              auto
}
```

**Indexes:**
- `{ toUser: 1, isRead: 1 }` — unread count queries
- `{ toUser: 1, createdAt: -1 }` — notification feed
- `{ type: 1, createdAt: -1 }` — cert-expiry duplicate-alert check

**Notification types:**
| Type     | Triggered by                                      |
|----------|-----------------------------------------------------|
| `order`  | New order assigned to a manufacturer or buyer       |
| `status` | Assignment status or stage progress changed         |
| `alert`  | Certificate expiring within 30 days, or escalation  |

---

## 6. `auditlogs`

Immutable chronological record of all admin-visible actions. Records are never updated or
deleted.

```
{
  _id       ObjectId            auto
  byUser    ObjectId → users    nullable — who performed the action (null for
                                 unauthenticated events, e.g. failed login by unknown email)
  action    String              required — e.g. "Order Created", "Status Updated",
                                 "Stage Updated", "ETA Adjusted", "Login Failed"
  detail    String              required — human-readable description
  viewAsBy  ObjectId → users    nullable — the master admin who really acted, when the entry
                                 was written during a "view as" session (byUser is then the
                                 viewed user). Stamped automatically by a model hook from the
                                 request context; detail also gets "[done by NAME using view as]"
  fromScript Boolean            default false — written by a one-off script that changed the
                                 database directly; kept, but not listed by GET /api/audit
  createdAt Date                auto
  updatedAt Date                auto
}
```

**Indexes:**
- `{ byUser: 1 }` — per-user action history
- `{ createdAt: -1 }` — chronological feed

---

## 7. `ribbons`

Admin-published banner alerts shown to buyers/manufacturers (or everyone).

```
{
  _id            ObjectId            auto
  message        String              required, max 160 chars
  type           String              enum: ["urgent", "warning", "info"], default: "info"
  audience       String              enum: ["all", "buyer", "manufacturer"], required
  targetUserIds  [ObjectId → users]  optional — restrict to specific users
  isActive       Boolean             default: true
  expiresAt      Date | null         optional auto-expiry
  createdBy      ObjectId → users    required — admin who created it
  createdAt      Date                auto
  updatedAt      Date                auto
}
```

**Indexes:**
- `{ isActive: 1, audience: 1 }`

---

## 8. `actionitems`

Admin-only task tracker. An admin creates an item, assigns it to another admin,
optionally links it to a customer (buyer) and/or a specific order/TNA stage, sets
priority and an ETA, and logs timestamped free-text progress updates until closing it.
Never shown to buyers or manufacturers.

```
{
  _id         ObjectId            auto
  title       String              required, max 200 chars
  detail      String              default: ""
  assigneeId  ObjectId → users    required — must be an active admin
  createdBy   ObjectId → users    required
  buyerId     ObjectId → users    nullable — customer this item relates to; null = "Internal"
  orderId     String → orders    nullable — set when lifted from a TNA stage
  stageName   String | null       which stage, when lifted from TNA
  source      String              enum: ["custom", "tna"], default: "custom"
  priority    String              enum: ["high", "medium", "low"], default: "medium"
  eta         Date | null         due date
  status      String              enum: ["open", "done"], default: "open"
  updates     [Update]            chronological progress log (see below)
  closedAt    Date | null         set when status becomes "done", cleared on reopen
  createdAt   Date                auto
  updatedAt   Date                auto
}
```

**Embedded: `updates`**
```
{
  text    String              required, max 1000 chars
  byUser  ObjectId → users    required
  at      Date                default: now
}
```

**Indexes:**
- `{ assigneeId: 1, status: 1 }` — "my open items"
- `{ buyerId: 1, status: 1 }` — per-customer grouping

---

## 9. `inboundmessages`

Zero Entry Capture. One document per message received from a factory, via the WhatsApp
webhook (`POST /api/inbound/webhook/:provider`, shared-secret gated) or the web upload
(`POST /api/inbound/upload`). Kept forever as the audit trail; the pipeline only moves it
between states, never deletes it.

```
{
  _id          ObjectId
  factoryId    ObjectId → users    nullable - the manufacturer, matched by number or set by the web channel
  senderNumber String | null
  channel      String              enum: ["whatsapp", "web"]
  type         String              enum: ["image", "audio", "document", "text"]
  dataUrl      String | null       base64 media
  mimeType     String | null
  rawText      String              caption, text body or transcript
  parsed       Mixed | null        the model's extracted JSON
  confidence   Number | null       0..1; below 0.8 goes to the review queue
  orderId      String | null       matched order
  stageApplied String | null
  state        String              enum: ["new", "auto_applied", "needs_review", "applied", "rejected"], default "new"
  reviewReason String
  hasDefect    Boolean
  changes[]    { orderId, mfrId, stageIndex, stageName, before, after }  - snapshot so a rejection can revert exactly what the AI changed
  reviewedBy   ObjectId → users | null
  reviewedAt   Date | null
  receivedAt   Date                default: now
  createdAt, updatedAt             auto
}
```

**Indexes:** `{ state: 1, createdAt: 1 }`, `{ orderId: 1, createdAt: -1 }`, `{ factoryId: 1, createdAt: -1 }`

An update never moves a stage backwards. The collection is created empty on first connect;
no migration is needed.

---

## 10. `droppedrecords`

Dropping a style (`POST /api/orders/:id/delete`) or deleting an empty master order
(`POST /api/master-orders/:id/delete`) first writes one of these, then removes the live
document, so nothing is ever lost silently. If the record can't be written, nothing is
removed. Nothing in the app updates or deletes these. Admin-only read access via
`GET /api/dropped` (a list without the snapshot, optional `?kind=` and `?masterOrderId=`) and
`GET /api/dropped/:id` (the full record).

```
{
  _id            ObjectId
  kind           String              enum: ["style", "master_order"]
  refId          String              the dropped order's or master order's own _id
  label          String              e.g. "Slim Fit Jeans (JNS-01)", or the master order's name
  masterOrderId  String | null       the master order a style was dropped from
  buyerId        ObjectId → users | null
  buyerCompany   String
  snapshot       Mixed               the whole document as it was: stages, assignments, colourways, photo
  documentIds    [ObjectId → documents]  documents attached to a dropped style. They are NOT removed
                                     or hidden; they stay in the Documents tab, and this lists them
  reason         String              optional, max 500 chars
  droppedBy      ObjectId → users
  droppedByName  String
  droppedAt      Date
  createdAt, updatedAt               auto
}
```

**Indexes:** `{ droppedAt: -1 }`, `{ masterOrderId: 1, droppedAt: -1 }`, `{ refId: 1 }`

Action items and notifications that mention a dropped style's order ID are left as they were.

Master orders can be edited with `POST /api/master-orders/:id` (admin only): `orderName`, `season`,
`poNumber`, `poDate`, `shipBy`, `notes`, `currency`, `price`, `paymentTerms`, `incoterm` and `shipTo` (`""` or null clears one). Sending `id: 'auto'` on create lets the
server number it; a number that belonged to a deleted master order is never given out again. The id, buyer and creator never change, and the styles under it keep
their own season.

---

## 11. `plantemplates`

A customer's standard production plan, saved from a real style's plan (Save as template on the style page) so a
new plan for that customer can start from it. One per customer.

```
{
  buyerId       ObjectId → users  required, unique
  steps         [{ name, kind, startOffset, endOffset, owner, adminId, description, fixedUnits }]
                startOffset/endOffset: days from the plan's first day (null = NA). owner: 'buyer' |
                'manufacturer' | 'admin' | null, mapped onto the new style's customer, its split's factory, or the
                named admin. fixedUnits: a quantity target that is not the split quantity (3 lab dips)
  sourceOrderId String            the style it was saved from
  savedBy       ObjectId → users
  savedByName   String
}
```

Applied with `POST /api/orders/:id/assignments/:mfrId/stages/start-plan` `{ from: 'template', startDate }`; the
same route with `{ from: 'style', fromOrderId }` copies a sibling style's plan in the same master order on its
own dates. Either one only fills an empty plan (nothing but the Delivery step).

`users.seasons` ([String], customers only): the customer's own season codes (e.g. H1, H2), set in User Setup.
Empty means the standard SS/FW list.

---


**Two per customer at most (since Dec 2026):** `kind: 'production' | 'replen'`, unique on `{ buyerId, kind }`. A record with no
`kind` is the production plan. The plan of a replen (`Order.replenOf` set) is saved as the replen plan and a replen run is
given it (`planTemplateFor`), falling back to the production plan when none is saved. A database from before this still has
the unique index `buyerId_1`: drop it by hand (`db.plantemplates.dropIndex('buyerId_1')`), or saving the second plan answers 409.

## 12. `manufacturers` (the Partner Directory, shown as "Partners")

Tradio's internal sourcing CRM: garment manufacturers, fabric suppliers, trims suppliers and the other partners
Tradio may source from. **Admin only, enforced on the server for every endpoint** (`routes/manufacturers.js` guards
the whole router with `requireAuth` + `requireAdmin`, and Kriyaa's `listManufacturers` tool is admin-only too). It is
strategically sensitive: nothing here is returned by an order, document, notification or audit route that a buyer or
manufacturer can reach. It is not the same as a manufacturer-role `users` record; the two are only joined through
`linkedUserId`, and linking changes nothing about what that user can see.

```
{
  name              String   required, unique case-insensitive (collation index name_ci_unique), spaces collapsed
  legalName         String
  type              enum     garment_manufacturer | fabric_supplier | trims_supplier | dyer_processor | trader |
                             buying_house | unknown   required
  categories        [enum]   athleisure | indian | western | fusion | home_textiles. What the partner makes
                             for; a factory can be in several (default empty). Words like "activewear" or
                             "indo-western" are accepted on input and stored as the five values
  cluster           enum     ludhiana | ncr | jaipur | kolkata | tiruppur | other   (optional). Noida and Delhi are one
                             NCR; the old values noida_ncr and delhi_ncr are still accepted on input and mean ncr
  city, address, pincode    String

  -- garment manufacturers only (the form hides them for other types) --
  products          [String] legacy and no longer written by the UI, CSV import or seed: generic garments are what
                             `categories` already says. Still stored, searched and filterable through the API
  machines          { flatlock, coverstitch, overlock, singleNeedle }  Number, 0 = unknown (the breakdown)
  machineCount      Number   total machines in the unit, a sense of capacity; null = not recorded (the UI shows the sum of
                             the breakdown when this is empty). Filter minMachines leaves out partners with none; sort=machines
                             puts the biggest first and not recorded last
  moqPerStyleColour Number   a CLAIM until verification.gstVerified or .sampleApproved is set (the UI tags it
                             "self-reported")
  moqNote           String   the partner's own wording ("100 pcs/style")
  fabrics           [String] fabric experience: poly_spandex, cotton_lycra ...
  -- fabric suppliers / trims suppliers --
  fabricTypes       [String]
  trimCategories    [String]

  priceIndication   String
  leadTimeDays      Number
  contacts          [{ name, role, phone, email, whatsapp }]
  website, gstin, udyam, mcaCin   String
  verification      { score (0-100, null = not assessed), gstVerified, udyamVerified, referencesChecked,
                      videoWalkthrough, sampleApproved, siteVisited (Boolean), lastCheckedAt }
                    lastCheckedAt is stamped by the server whenever a verification field changes
  status            enum     new | contacted | qualified | pilot | live | rejected | off_scope   (default new). One
                             pipeline: Live is its last stage and means Tradio has orders with this manufacturer now. It needs
                             a platform account (linkedUserId), so a partner cannot be created or imported as Live. There is no
                             separate Onboarded or On platform: both are Live
  priority          enum     A | B | C | D   (default C). Not shown or edited in the UI for now: partners are ranked by
                             verification score. The field and API filter remain
  source            String   where the lead came from, with the capture date
  keywords          [String] lower-case search words. Where a product is named it is a SPECIALISED one (sports bras,
                             leggings, thermals, socks, innerwear, tracksuits, kidswear); the CSV "products" column and
                             the seed both feed keywords
  brands            [String] the brands this manufacturer works with, as typed (Tradio's own customers, Cocoblu ...); kept
                             for scoring later. Filterable (exact brand, any capitalisation) and found by search
  notes             String
  isActive          Boolean  false = archived: kept on file, out of the default list
  isLive            Boolean  derived from status === 'live' by the model's hooks (never set directly), so lists put live
                             partners first. Only a live manufacturer can be given a style or a split: the server refuses
                             assignments to any other (lib/liveManufacturers.js: creating a style, adding a manufacturer,
                             reassigning a split). Live partners sort first in the directory
  imageUrl          String   an http(s) link to the tile
  imageData         String   an uploaded tile as a data URL (JPEG/PNG/WebP, under 600KB, shrunk to ~640px by the
                             browser). select:false, so list and detail reads never carry image bytes; the page
                             fetches it from GET /api/manufacturers/:id/image
  thumbData         String   a ~360px copy (under 100KB, select:false) for the card grid, fetched for up to 60 partners
                             at a time by GET /api/manufacturers/thumbs?ids=...&v=... (cacheable by the browser). Kept inline like style photos
                             because the app has no separate file store for images
  imageUploadedAt   Date
  logoUrl           String   link only
  linkedUserId      ObjectId → users   set only by scripts/syncPlatformManufacturers.mjs
  createdBy, updatedBy      ObjectId → users
  createdAt, updatedAt      Date
}
```

The tiles are generated drawings, never photos of a partner's premises.

Indexes: unique case-insensitive `name`; `categories`; one text index over `name, city, products, fabrics, fabricTypes,
trimCategories, keywords, notes` (weighted); `{ type, cluster, status }`; sparse `linkedUserId`.

API (`/api/manufacturers`, GET and POST only like the rest of the API): `GET /` (filters `search, type, category (any of a comma list), brand, cluster,
status, priority, product, fabric, minScore, maxScore, minMachines, verifiedOnly, onPlatform, live, includeInactive, sort (relevance, score, priority, updated, name, machines), limit,
skip`; a search tries the text index first and falls back to a regex over name, city, products, fabrics, fabric
types, trim categories and keywords for partial words), `GET /facets`, `GET /:id`, `GET /:id/image`, `GET /thumbs`, `POST /`,
`POST /:id`, `POST /:id/delete`, `POST /:id/image`, `POST /csv/preview`, `POST /import` (`{ rows, mapping?,
dryRun?, defaultType? }`, de-duplicated case-insensitively on name against the directory and within the file).
Every mutation writes an `auditlogs` entry (`Partner Created`, `Partner Updated`, `Partner Verification Updated`,
`Partner Image Updated`, `Partner Deleted`, `Partners Imported`).

Scripts (`backend/scripts/`, dry run unless `--apply`, run with `node --env-file=.env.sandbox`; they never read
`backend/.env` and refuse any database that is not local or `*_sandbox` unless `CONFIRM_DB=<name>` is set):
`importManufacturers.mjs` (plans, then with --apply writes, from three research spreadsheets: creates new partners, merges into
existing ones by filling blanks and adding contacts, keywords and brands without replacing anything a person entered, takes the out-of-scope
entries off the active list with an audit entry, and appends new partners to `reports/partners_needing_images.md`), `uploadPartnerTiles.mjs` (attaches a folder of generated tiles, named as that report asks, shrinking each to 640px with macOS `sips`), `syncPlatformManufacturers.mjs` (a record for every active manufacturer-role
user, idempotent on `linkedUserId`), `setPartnerBrands.mjs` (fills brands from the Cocoblu vendor file and the platform manufacturers' customers), `partnersImageReport.mjs` (`--all` lists every active partner, to redo the tiles), `uploadPartnerTiles.mjs --replace` swaps tiles already attached.

**Location.** `geo: { lat, lng, mapsUrl, setBy, setAt }`: where the unit is, read from a pasted full Google Maps link
or "lat, lng" (`lib/geo.js` `parseMapsLocation`; a short `maps.app.goo.gl` link is refused, and the server never
fetches a pasted link). `mapsUrl` is always built from the coordinates. The API takes it as `mapsLocation` on create
and update (an empty value clears it) and returns `geo` or null. A coordinator's check-in is measured against it
(section 15). A new manufacturer account can be given one in User Setup.

---

## 13. `styleimportuploads` (sheets of styles to import)

Created by `POST /api/style-imports` (Tradio, or a customer for its own master orders; a customer's sheet is then copied into a `stylerequests` entry when it sends it), read by the preview and commit routes of the same router, and by
Kriyaa's `preview_style_import` / `create_styles_from_import` tools, which call those routes over loopback. A MongoDB TTL
index on `createdAt` removes each upload an hour after it is made, so nothing here is permanent.

```
_id         String      "imp_" + 16 hex characters (the id Kriyaa is given in the attached-sheet line)
userId      ObjectId    the admin who uploaded it; nobody else can preview or create from it
filename    String      max 200
data        Buffer      the .xlsx or .csv bytes, max 8MB
committing  Boolean     true while a create is running, so a double click or repeated call cannot create twice
createdAt   Date        TTL: 3600 seconds
```

What a sheet may contain (`lib/styleImport.js`): required per row are Brand, Style No, Description, a picture (floating over
the row in Excel, or a web address in the Image column), Fabric and Stage (NPD or Replen); a replen also needs its Amazon
link. Optional: Category (guessed from the description when blank, and flagged as a guess), Tech pack link, Quantity,
Colours. Factory, cost and price columns are ignored and never stored. A row whose style number is already in the master
order is skipped, never duplicated. Styles are created as `development` or `replen`, with no manufacturer and no plan.

---

## 14. `stylerequests` (the review queue for what customers add)

A customer cannot create styles directly. Its sheet of NPD/Replen styles (`routes/styleImports.js`) or its replen of a style
in production (`POST /api/orders/:id/replen`) becomes one of these, and a master admin approves or declines it from the Style
Requests page (`routes/styleRequests.js`). Only approval creates styles, with the same code Tradio's own import and replen use.
Tradio's own admins are not queued: they create at once.

```
kind          String      import | replen | npd
status        String      pending | processing (only while an approval runs) | approved | declined | cancelled
buyerId       ObjectId    the customer the styles belong to
requestedBy   ObjectId    the customer user who sent it
masterOrderId String      the master order the styles go under: chosen by the master admin at approval (a replen defaults
                          to the one its styles share)
items         [Mixed]     replen: { sourceOrderId, colours[], quantity?, ecommerceLink, techPackLink, delivery, note, docIds[] }
                          npd: { product ("New product (colours)"), colours[], quantity?, delivery, techPackLink, docIds[] }; requests
                          sent before 4 Nov 2026 carry { product, styleNumber, category, brand, totalQty?, colourways[], fabricDetails[],
                          links, photos[], photoCount, docIds[] } and are still approved as sent. docIds are Documents with no style yet
                          and styleRequestId set.
-- import
filename, data (Buffer, select:false), uploadId, skipInvalid (create the valid rows only), summary { total, ok, errors, exists }
-- replen
sourceOrderId, product, styleNumber, quantity, note
-- decision
decidedBy, decidedAt, decisionNote (max 300, shown to the customer), createdOrderIds[], failedCount
```

The sheet is read again at approval (a style that has appeared since is skipped; if nothing is left, the request stays in
the queue), and the sheet bytes are dropped once the request is decided. A customer can cancel its own waiting request.
Customers and master admins are notified at each step.

---

## 15. `factoryvisits` (a coordinator's visits to factories)

One document per visit. Written only by `routes/visits.js`. Never deleted.

```
{
  _id            ObjectId
  coordinatorId  ObjectId  ref users (role coordinator)
  factoryId      ObjectId  ref users (role manufacturer); must be one of his assignedFactories at check-in
  checkIn        { at, deviceAt, lat, lng, accuracy, distanceM }   required
  checkOut       same shape | null
  closedBy       "coordinator" | "auto" | null     null = still open
  createdAt, updatedAt
}
```

- `at` is the server's clock (the trusted time); `deviceAt` is what the phone said. `lat` / `lng` are required: a tap
  with no location is refused (`LOCATION_REQUIRED`). `accuracy` is the phone's own estimate in metres.
- `distanceM` is the distance from the factory's pin (`manufacturers.geo`), null when the factory has none. A point
  further than 300 m plus its accuracy is "away from factory". A check-in from away is refused (403 `NOT_AT_FACTORY`,
  audit `Factory Check In Refused`) and no visit is made; a check-out is taken from anywhere and shown to admins as away.
  A factory with no pin cannot be measured against, so its check-in is let through.
- One open visit per coordinator (a partial unique index on `coordinatorId` where `closedBy` is null).
- A visit still open after midnight in India is closed with `closedBy: "auto"` and no `checkOut`: no time is invented.

**Indexes:** `{ coordinatorId: 1, 'checkIn.at': -1 }`, `{ factoryId: 1, 'checkIn.at': -1 }`, `one_open_visit`.

---

## 16. `fieldupdates` (updates from the factory floor)

What a coordinator reports on one step of one style while checked in at its factory. Written by
`routes/fieldUpdates.js`. It never changes the plan: an admin reads it on the Field Updates page and changes the step
through the ordinary stage routes. Never deleted.

```
{
  _id            ObjectId
  coordinatorId  ObjectId  ref users
  visitId        ObjectId  ref factoryvisits (the visit he was on)
  factoryId      ObjectId  ref users (the split's manufacturer)
  orderId        String    ref orders
  buyerId        ObjectId  ref users (the style's customer, for filters and the release notice)
  stageIndex     Number    the step, by position in that split's plan
  stageName      String    its name when sent (or after a move)
  movedFromStageIndex Number | null   the step he first picked, when an admin moved the update
  text           String    max 2000; typed, or written from what he said
  viaVoice       Boolean   the text began as speech
  language       String | null
  at, deviceAt   Date      server time, phone time
  lat, lng, accuracy  Number | null   where the phone was, when it would say (not required)
  ai             { state: "off" | "pending" | "done" | "failed", summary, suggestedStageIndex, units,
                   statusHint: "started" | "finished" | null, result: "pass" | "fail" | null,
                   issues: [String], colours: [{ name, note }], confidence, at }
  state          "new" | "actioned" | "dismissed"
  actionedBy, actionedAt, applied: [String]     what the admin confirmed, in words
  releasedAt, releasedBy                        set when an admin shows it to the customer
  createdAt, updatedAt
}
```

- Its photos and voice note are `documents` (type `floor_evidence`, the step's `stageIndex`, `mfrId` the split) with
  `fieldUpdateId` set and `internal: true`. His words are also pushed onto the step's `updates[]` with `fieldUpdateId`
  and `internal: true`.
- **Who sees it.** Tradio, and the factory it is about (its own split, as for any step evidence). The customer sees
  nothing until an admin releases it (`POST /api/field-updates/:id/release`), which clears `internal` on the note and
  on the photos the admin picked, and only then notifies the customer. The voice recording is `tradioOnly`: never the
  factory's, never the customer's.
- `ai` holds suggestions only. With no `ANTHROPIC_API_KEY` the state is `off` and the update is whole without them.
- He must have an open visit at that factory to send one (`CHECK_IN_FIRST`).

**Indexes:** `{ state: 1, createdAt: -1 }`, `{ orderId: 1, createdAt: -1 }`, `{ coordinatorId: 1, createdAt: -1 }`.

---

## 17. `testforms` (a customer's blank test forms)

A customer's blank forms for testing: the lab's FPT / GPT requisition form, testing protocols. Kept once per customer and
listed at the top of the Test Reports (FPT/GPT) folder of every one of its styles, to download. Seen by whoever may open the
customer's SOP (Tradio, the factories making its styles, their coordinators, the customer); Tradio's admins add and remove
them (`routes/testForms.js`, `/api/test-forms`).

| Field | Type | Notes |
|---|---|---|
| `buyerId` | ObjectId -> users | The customer. Indexed. |
| `name` | String | Shown name; the file name without its extension when none is given. |
| `fileName` | String | Excel, Word or PDF (`.xlsx .xls .docx .doc .pdf`); the type is taken from the name. |
| `mimeType` | String | Set by the server from the extension. |
| `fileSize` | Number | Bytes, 8 MB at most. |
| `dataUrl` / `storage` | String / `{ driver, bucket, key }` | The file, in the database or the file store (`lib/fileStore.js`, Stratus on Live). |
| `uploadedBy`, `uploadedByName` | ObjectId, String | Who added it. |
| `createdAt`, `updatedAt` | Date | Timestamps. |

## 18. `qcbookings` (final inspections booked with a customer's QA team)

A final inspection (FI) Tradio books with the customer's QA team, from the QC Booking tab (`routes/qcBookings.js`,
`/api/qc-bookings`, Tradio admins only). The app fills the customer's Inspection Request form from
`backend/src/assets/inspection-request-form.xlsx` (the Neo Brands form for Cocoblu; other customers get the same layout
with their own name and no logo) and writes an .eml draft with the form attached (`lib/qcBooking.js`). Nothing is emailed.
Never deleted: a cancelled booking keeps its record.

| Field | Type | Notes |
|---|---|---|
| `buyerId` | ObjectId -> users | The customer. All styles of one booking belong to it. |
| `slotDate`, `slotTime` | String | `YYYY-MM-DD` and `HH:MM` (24 hour), the slot asked for. |
| `lines[]` | Array | One per style and factory, as sent: `orderId`, `mfrId`, `factoryName`, `factoryAddress`, `factoryPhone`, `poNumber`, `styleNumber`, `description`, `orderQty`, `offeredQty`, `ppSample`, `fpt`, `gpt`, `trimCard`, `bkStatus`, `remarks`. Style and factory facts are read by the server; the rest is what the admin typed. |
| `to`, `cc` | [String] | Addresses on the draft. |
| `subject`, `body` | String | The draft's subject and words. |
| `status` | `booked` / `cancelled` | |
| `createdBy`, `createdByName` | ObjectId, String | Who booked. |
| `cancelledAt`, `cancelledByName` | Date, String | Set on cancel. |
| `createdAt`, `updatedAt` | Date | Timestamps. |

`qcbookingcontacts`: one per customer (`buyerId`, unique), its saved `to` and `cc` for the next booking. Each booking saves
its own list back, without the factories' addresses (those are added per booking).

## Relationships Diagram

```
users ──────────────────────────────────────────────────────────────────┐
  │                                                                       │
  │ (buyerId)        (mfrId in assignments[])      (createdBy)          │
  ▼                  ▼                              ▼                    │
orders ────────── assignments[] ── stages[]     masterorders             │
  │  ▲                                               │                    │
  │  └────────────── (masterOrderId) ────────────────┘                   │
  │ (orderId, mfrId, stageIndex)        (uploadedBy)                     │
  ▼                                      ▼                                │
documents ◄────────────────────────────────────────────────────────────┘

notifications → toUser (users), orderId (orders)
auditlogs     → byUser (users)
ribbons       → createdBy (users), targetUserIds[] (users)
manufacturers → linkedUserId (users, optional), createdBy / updatedBy (users)   [admin-only data]
```

---

## Seeding

Run once after setting up your Atlas cluster:

```bash
node src/db/seed.js
```

This clears all collections and inserts the full demo dataset.

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is
A B2B textile/apparel order-tracking portal ("Tradio"). Four roles: **admin** (master/user),
**buyer**, **manufacturer** and **coordinator** (Tradio's Ops & QC person on the factory floor). The first three
collaborate on purchase orders that are split across manufacturers and tracked stage-by-stage through production;
the coordinator visits factories, reads the styles made there and reports what he sees.

## Commands

There is no root `package.json` — `frontend/` and `backend/` are independent npm projects, run
from their own directories.

```bash
# Backend (Express API), from backend/
npm install
npm run dev     # node --watch src/app.js — auto-restarts on file change
npm start       # node src/app.js — no watch, used in production (Procfile/AppSail)
npm test        # node tests/run.mjs: node's built-in runner over every tests/**/*.test.js (works on Node 20,
                # which cannot expand that pattern itself); `npm test -- tests/x.test.js` runs one file
npm run test:watch

# Frontend (React + Vite), from frontend/
npm install
npm run dev      # vite dev server, default port 5173
npm run build    # vite build → frontend/dist
npm run preview  # serve the production build locally
```

No lint/format tooling (ESLint/Prettier) is configured in either package — don't assume `npm run lint` exists.

**Node 20** everywhere: AppSail's managed runtimes stop at 20 (`backend/app-config.json` `stack: node20`), `.nvmrc`
says 20, both `package.json` files require `>=20.19.0` (mongodb-memory-server's floor), and CI runs every suite on
20 and 22. `GET /api/health` reports the running Node major as `node`.

**Deploying, rolling back and backups are in `docs/RUNBOOK.md`.** Backend first, then push `main` for the frontend;
tag what went live (`live-YYYY-MM-DD-N`). The tech foundation programme's plan is `docs/FOUNDATION_PLAN.md`.

Backend requires a `.env` in `backend/` with at minimum `JWT_SECRET` and `MONGO_DB_URI` (see
`REQUIRED_ENV` in `backend/src/app.js`); `FRONTEND_URL` is additionally required when
`NODE_ENV=production`. The frontend dev server proxies to the backend via `VITE_API_URL`
(defaults to `/api`).

## Current stack
- **Frontend**: React 18 + Vite (no router lib — view state lives in `App.jsx` / `AppProvider`).
- **Backend**: Express 4 + Mongoose 8.
- **Database**: MongoDB Atlas (Mumbai / `ap-south-1` region).
- **Auth**: custom JWT (httpOnly cookie `tradio_token`) + bcrypt. No third-party auth provider.
- **Email**: Resend (optional — silently skipped if `RESEND_API_KEY` unset).
- **Hosting**: migrated from Vercel/Render to **Zoho Catalyst** (India DC) — frontend on
  **Slate** (GitHub-connected, auto-deploy on push to `main`), backend on **AppSail**
  (manual deploy only — see Architecture notes below). See `docs/MIGRATION_PLAN.md`
  (closed/historical) for the full migration write-up.

## Repo layout
```
backend/src/
  app.js              # Express bootstrap, security middleware, route mounting
  db/index.js         # Mongoose connect + model re-exports
  middleware/auth.js  # requireAuth / requireAdmin / requireMaster / sanitizeBody
  middleware/asyncErrors.js # forwards rejected async handlers to the error handler
  models/             # User, Order, Document, Notification, AuditLog, Ribbon, MasterOrder,
                       # ActionItem, DroppedRecord, InboundMessage, Manufacturer (Partner Directory), StyleImportUpload, StyleRequest
  routes/             # visits (coordinator check-in), fieldUpdates (updates from the floor), auth, viewAs, orders, documents, users, notifications, audit, ribbons,
                       # masterOrders, signup, actionItems, assistant (Kriyaa), voice, inbound,
                       # review, floor, dropped, manufacturers (Partner Directory, admin only), styleImports (Excel/CSV style import), styleRequests (review queue for customer requests, master admin)
  lib/                # email, stageMath, notify, redact, dropRecord, sarvam, ai/, inbound/,
                       # partners (validation, query), partnerImport (CSV + bulk import),
                       # partnerSeed (spreadsheet mapping), partnerImagePrompts, styleImport (read + check a sheet of styles), links
backend/scripts/      # one-off admin tools; dry run unless --apply, never read backend/.env:
                       # importManufacturers, syncPlatformManufacturers, partnersImageReport, uploadPartnerTiles
frontend/src/
  App.jsx             # top-level view router (hand-rolled, no react-router)
  context.jsx         # AppProvider — single global data/actions store
  api.js              # axios client + per-resource API wrappers
  components/Shell.jsx # sidebar/nav shell shared across all three roles
  components/ui.jsx   # shared UI primitives (Btn, Modal, Card, DocCard/PDF viewer, etc.)
  constants.js        # T theme object (design tokens), STATUS_FLOW, DEFAULT_STAGE_NAMES
  pages/admin/...      # the screens ALL roles use (Dashboard, Orders, Order detail, Documents, ...)
  pages/admin/Partner*.jsx, Partners*.jsx  # Partner Directory (admin only): list, detail, form, CSV import
  pages/admin/StyleImportModal.jsx, components/KriyaaAttach.jsx, styleImport.js  # Import styles window; Kriyaa's paperclip; pure helpers
  pages/shared/...     # Reports, Action Items
  partners.js         # Partner Directory constants and pure helpers (tabs, score tone, MOQ claim rule, list query)
  components/Partner*.jsx, TagInput.jsx  # partner card, shared badges/tile/copy chip, tag input
  pages/buyer/BuyerSubmitReq.jsx  # customer-only 'Submit Requirement'
  caps.js              # what each role may do in the shared screens (mirrors the server rules)
docs/SCHEMA.md         # MongoDB schema reference (kept in sync with models/)
docs/MIGRATION_PLAN.md # Zoho Catalyst migration plan and status
```

## Architecture notes

- **Icons come from `frontend/src/icons.jsx` only** (Phosphor under the hood). Never import an
  icon library directly or use emoji/text glyphs (✓ ⚠ × and so on) as icons in the UI. The wrapper
  keeps the old `size` / `strokeWidth` / `fill` props, picks a weight automatically (bold when tiny,
  fill when a `fill` colour is given), and accepts `weight="duotone"` for large decorative icons.
  To use a new icon, add one line to `icons.jsx`; to change the whole look or swap the library,
  change that one file.

- **One portal for every role.** Customers, manufacturers and admins see the same six tabs
  (Dashboard, Action Items, Kriyaa, Orders, Documents, Reports) and the same screens; admins
  also get Review Queue, Audit Log and User Setup. The server returns only the signed-in
  user's own data, and `frontend/src/caps.js` decides which controls each role gets (it mirrors
  the server's rules in `routes/orders.js` and `routes/documents.js`; the server is still the
  real gate). When adding a button to a shared screen, gate it with `capsFor(user)` /
  `canWriteStage(...)` instead of assuming the viewer is an admin. Kriyaa is open to every
  role with a role-scoped toolset (`toolsFor` in `routes/assistant.js`).

- **The Ops & QC coordinator is fail-closed, and changes nothing on the plan.** `requireAuth` refuses a coordinator
  every request that is not on the list in `backend/src/lib/coordinator.js` (`COORDINATOR_ALLOWED`, reads included),
  because most routes deny buyers, scope manufacturers and let any other role through as if it were an admin. **To give
  a coordinator anything new, add a line to that list first**, then scope the route to `req.user.factoryIds` (his
  allocated factories, read fresh from the database on every request). What he has: check-in and check-out at a factory
  (`routes/visits.js`, `FactoryVisit`; location required, the server's clock is the time); the styles at his factories,
  read only, with only those factories' splits and no commercial papers (`viewerSplits` in `lib/coordinator.js`, and
  the coordinator branches in routes/orders.js, documents.js, masterOrders.js, floor.js); and updates from the floor on
  a step (`routes/fieldUpdates.js`, `FieldUpdate`: words, photos, a voice note), sent only while checked in there. An
  update never moves a step: an admin reads it on the Field Updates page with the AI's suggestions
  (`extractFieldUpdate` in `lib/ai/extract.js`; off without a key) and confirms through the ordinary stage routes. It is
  internal until an admin releases it to the customer; the voice recording is Tradio's alone. His phone screens are in
  `frontend/src/pages/coordinator/` and `components/CoordinatorOrderTop.jsx`, in Hindi and English
  (`frontend/src/coordinatorText.js`: add a key in both, a test checks it). His sign-in lasts 30 days
  (`sessionFor` in routes/auth.js). A factory's location is `geo` on its Partner Directory record (`lib/geo.js`).
  Speech to text (Kriyaa's microphone and his spoken update) is `lib/speechToText.js`: ElevenLabs Scribe v3 when
  `ELEVENLABS_API_KEY` is set, else Sarvam (`VOICE_STT` chooses when both are); reading replies aloud is Sarvam only.
  ElevenLabs is called directly, not through its SDK (122 MB, uploaded with every deploy). A spoken update sends the
  style's own names as key terms (`spokenTerms` in `frontend/src/capture.js`), so a client or colour is spelt right.
  The key was made by ElevenLabs' onboarding tool into `backend/.env.local` (git-ignored; `loadEnv.js` reads it after `.env`).
  A coordinator's files, BOM pictures and a customer's SOP PDFs (English and its Hindi copy, `routes/sops.js`; one still
  in the database moves across the first time it is opened) go through `lib/fileStore.js` (`FILE_STORE`, default the database). `FILE_STORE=stratus` with
  `STRATUS_BUCKET` keeps them in Zoho Stratus (`lib/stratusDriver.js`, the `zcatalyst-sdk-node` package, loaded on first
  use). That SDK works only on AppSail, from headers Catalyst adds to each request, so it cannot run locally or in tests
  (they use `setCatalystSdk`); it is proven on a server with `POST /api/field-updates/storage/check` (master admin)
  before it is switched on: docs/RUNBOOK.md section 9. The newer `@zcatalyst/*` packages need Node 22; AppSail is Node 20. The app is installable (`frontend/public/manifest.webmanifest`); there
  is no service worker.

- **The Partner Directory is admin-only sourcing data.** `routes/manufacturers.js` guards its whole router with
  `requireAuth` + `requireAdmin`; `caps.seePartners` only hides the nav item. Kriyaa's `listManufacturers` tool is in
  `ADMIN_ONLY_TOOLS` and re-validates its filters with `parsePartnerQuery` before building the loopback URL. Nothing
  partner-shaped may be added to an order, document, notification or audit response a buyer or manufacturer can read.
  A MOQ is a claim until `verification.gstVerified` or `sampleApproved` (`moqVerified` in `frontend/src/partners.js`).
  Search (`findPartners` in `lib/partners.js`) ranks in memory, not by a text index: every word must be found somewhere in
  the record (name, place, products, fabrics, keywords, brands, contacts, GSTIN, address, notes), part of a word is enough,
  and spelling variants match (tirupur/Tiruppur, oekotex/oeko-tex); when nothing has every word the nearest are returned
  with `mode: 'any'`. The top bar's search asks it too, for admins. Kriyaa has `listManufacturers` (search) and
  `getManufacturer` (one partner's whole profile, by name; no ids). There is no certifications field: they are keywords
  (gots, sedex ...) plus dated blocks in the notes, which the detail page reads into a profile (`readNotes` in
  `frontend/src/partners.js`; `backend/scripts/enrichPartners.mjs` writes those blocks).
  Partner tiles are generated images, never scraped photos. **Live gate:** a manufacturer can be given a style (created,
  added or reassigned) only when its directory record has the status Live (`status: 'live'`, `lib/liveManufacturers.js`); a new
  manufacturer account gets a Pilot record automatically, and Tradio sets it to Live on the partner's page. See docs/SCHEMA.md `manufacturers`.

- **Importing styles from a sheet.** `routes/styleImports.js` (Tradio for any master order, a customer for its own only; a
  customer's "create" only sends the sheet to the review queue below): upload an .xlsx or .csv (kept an hour in
  `StyleImportUpload`), preview every row, then create. `lib/styleImport.js` is pure and reads Excel straight from the zip
  with JSZip (exceljs is a dev-only dependency and crashes on workbooks with absolute part paths, like the Cocoblu one);
  pictures float over cells, so each is matched to the row its middle sits on. The reader is hardened against crafted files:
  entries are inflated with a running byte count (a zip's own size claims are not trusted), elements are scanned in one forward
  pass (`elements()`; no lazy regex over the whole part), and row numbers are capped at Excel's limit. Keep it that way: a few-KB
  workbook used to stall the server for every user. The same code runs for preview and commit,
  rows already in the master order are skipped, and styles are made as NPD or Replen with no manufacturer or plan. A sheet
  with no Stage column is fine in the Order replen and New product windows: they send `defaultPhase` (replen / development). Factory,
  cost and price columns are ignored on purpose. Kriyaa reaches it through `preview_style_import` and
  `create_styles_from_import` (admins only; the admin attaches the file with the paperclip; the message then starts with an
  `[Attached style sheet ...]` line, see `frontend/src/styleImport.js`); creating needs the admin's confirmation.
- **Replens.** Only a delivered style can be reordered (`replenEligible` in constants.js, enforced by the server's `replenEligible` in
  routes/orders.js; on hold or still in production, no). Expected delivery dates must be real days, today or later (IST).
  One window for both roles (`components/ReplenRequestModal.jsx`): tick several styles, each folded until opened, with colours,
  quantity, links and expected delivery date (measurement sheets go on the style page later). A customer's "Order replen" sends a request for review; Tradio's
  "Add replen" picks the master order (or makes one) and creates them at once (`POST /api/style-requests/direct-replen`). The
  copy is made by `createReplenFrom` (same master order unless another is given, `replenOf` set, no factory).
- **The review queue for customers.** A customer never creates a style directly, and never picks a master order. Its home page
  has two ways in (`components/CustomerActions.jsx`): Order replen (tick several styles in production, each with colours,
  quantity, links and expected delivery date; or a tab to send a sheet) and New product development
  (`components/NpdRequestModal.jsx`: per new style only its own style no., colours, quantity (optional), expected delivery date and tech pack
  link, all but the quantity required; it is called "New product (colours)" until Tradio names it; or the same Import tab, where
  NPD rows need the Tech pack link). Each becomes a `StyleRequest` (kinds import, replen, npd); files go up first with no
  style and `styleRequestId` set. These requests become
  `StyleRequest` entries that a master admin approves or declines on the Style Requests page (`routes/styleRequests.js`,
  master admin only; the customer sees and can cancel its own). The master admin chooses the master order on approval (or
  makes one there); approval creates the styles with `createRows` / `createReplenFrom` / `validateAndCreateOrder`, the same
  code Tradio's own paths use, re-checks a sheet first, and moves the request's files onto the new styles. The full Create Style form and
  master orders stay with Tradio.
- **Blank test forms.** A customer's blank FPT / GPT forms and testing protocols (`TestForm`, `routes/testForms.js`, Ankit
  11 Dec 2026) are kept once per customer and listed under "Blank forms" at the top of every one of its styles' Test Reports
  folder (`components/TestForms.jsx`), to download. Readers are the SOP's (`maySee` in routes/sops.js); Tradio's admins add
  and remove them there. Excel, Word or PDF, through the file store.
- **QC Booking** (Ankit, 21 Dec 2026). An admin-only tab (`pages/admin/QcBookingPage.jsx`, `routes/qcBookings.js`, `QcBooking`):
  pick styles of one customer, see what the inspector will check (Locked Measurement, size breakup, Final QC measurements, FPT
  and GPT reports; the style itself is `AdminOrderDetail` with `qcView`, which hides the plan), choose a date and time, and
  submit. The booking is saved and an .eml draft downloads with the customer's Inspection Request form attached
  (`lib/qcBooking.js`, template in `backend/src/assets/`). The app sends no email. To and CC are saved per customer.
- **Size breakup.** A style's pieces per colour and size (`Order.sizeBreakup`, rules in `lib/sizeBreakup.js`, the grid and
  its editor in `components/SizeBreakup.jsx`, pure helpers in `frontend/src/sizeBreakup.js`). Sizes are typed per style, so
  there is no fixed list. Tradio sets it on any style and a customer on its own (`POST /api/orders/:id/size-breakup`,
  `caps.editSizeBreakup`); a factory only reads it. Quantities only, by Ankit's choice: no prices, barcodes or Amazon IDs.
  Its total is told against the style's quantity, never forced to match.
- **Customers on their style page** paste the product link themselves (`POST /api/orders/:id/product-link`,
  `components/ProductLinkEditor.jsx`); a measurement sheet they upload starts as Customer Submission, and uploaded reference
  files keep their own file names. Notifications are shown with style names, not IDs (`frontend/src/notifText.js`).
- **Search in the top bar.** `components/GlobalSearch.jsx` over `search.js` (pure, tested): searches the orders and master orders
  already in the app store (so each role finds only its own) by customer, master order name / ID / PO number, product, Tradio
  style ID and the customer's style ID, including just its last digits. Enter opens the best match: a style's page or a master
  order's page. "/" or Ctrl/Cmd+K focuses it.
- **Measurement sheets** carry a label (Customer Submission / Fit Approval / PP Approval, required on upload). Only a master
  admin locks one as the style's Locked Measurement (`POST /api/documents/:id/lock`); a locked sheet cannot be replaced,
  relabelled or deleted. See docs/SCHEMA.md `documents`.
- **No router library.** `App.jsx` holds the current view in state and switch-renders the right
  page component per role; navigation is done by calling a passed-down `onNavigate(view, params)`
  function, not by URL. When adding a new page/view, wire it into this switch rather than
  reaching for a routing library.
  Back (the in-app button and the browser's) walks a real history stack in `App.jsx`. A screen's filters, search, tabs and
  open groups go in `useNavState` (`frontend/src/navState.js`) instead of `useState`, so Back returns to it as it was left;
  scroll position is restored by App.jsx. A new screen opens at the top. Use it for anything a person would be annoyed to lose.
- **Single global store.** `frontend/src/context.jsx`'s `AppProvider` holds all fetched data
  (orders, users, documents, notifications, etc.) and all mutating actions (`createOrder`,
  `updateStage`, ...) in one React Context — there's no per-feature store. New mutations
  typically get added here, calling into `api.js`, then updating local state optimistically or
  via refetch.
- **Server-side role filtering is load-bearing.** `enrichOrder` in `backend/src/routes/orders.js`
  strips out other manufacturers' assignment data before a manufacturer-role response is sent —
  this is the actual security boundary for cross-tenant data, not a frontend-only concern.
  Buyers are blocked server-side from writing order status/stage fields (BRD §3).
  Every route that returns an order must go through `enrichFor(order, req)`, never a bare
  `enrichOrder(order)`, or a manufacturer's write response leaks every other split.
  Manufacturers also cannot write plan fields (`eta`, `startDate`, `totalUnits`, `kind`,
  `responsibleId`, `description`); `PLAN_ONLY_STAGE_KEYS` in `routes/orders.js` is the gate. One exception (Ankit, 11 Dec 2026): a manufacturer may move a step's revised end date (`eta`) on its own split, through the `/eta` route only and nothing else in that request (`etaRouteAccess`); Tradio's admins are notified.
  Two factories on one style must not see each other's work: a manufacturer's file on a style is always filed under its own
  split (`mfrId` is forced in `routes/documents.js`), and the floor feed (`routes/floor.js`) shows a factory only its own messages.
  **A customer is never told which factory makes its styles** (Ankit, 4 Nov 2026): `enrichOrder(..., { forBuyer })` sends a
  buyer "Tradio production" (or "Production lot N") instead of the factory's name, people and split quantities, and a factory's
  upload reads as Tradio's (`forViewer` in routes/documents.js). Every order response to a buyer must go through it.
- **Kriyaa tool input is untrusted.** IDs from the model are validated against strict shapes
  before they go into a loopback URL, and request bodies are rebuilt from an allowlist
  (`stageTarget` / `pick` in `routes/assistant.js`). Don't interpolate tool input into a path.
  Closing or reopening a Delivery step, and any `override`, also need a human confirmation the
  server can see (`adminConfirmed` in `routes/assistant.js`): Kriyaa must have asked, and the admin's
  own latest message must agree. A flag passed by the model cannot stand in for it.
- **Notifications and the audit log are written by the server only.** `lib/notify.js` creates
  cross-user notifications inside the order, document and assignment routes (buyer, plus all
  admins when a manufacturer is the one acting; never the actor). The browser never creates
  notifications or audit entries, so a new mutating route should call `notify` / `AuditLog.create`
  itself. The Audit Log page re-reads on open and loads older entries on demand. A change made by a one-off script
  straight in the database writes its entry with `fromScript: true`: kept as the record, never listed on the Audit Log
  page (Ankit, 11 Dec 2026).
- **Async route errors reach the error handler.** `middleware/asyncErrors.js` patches Express 4
  so a rejected async handler calls `next(err)` instead of hanging the request.
- **CORS preflight workaround.** `frontend/src/api.js` sends all requests as
  `Content-Type: text/plain;charset=UTF-8` (still JSON-encoded) rather than
  `application/json`, and `backend/src/app.js`'s `express.json()` is configured to parse both
  types. This exists because Catalyst AppSail's edge answers `OPTIONS` preflight requests itself
  with no CORS headers before they reach Express — sending a CORS-"simple" content type skips
  the preflight entirely. Don't revert this without re-confirming the platform bug is fixed.
- **`trust proxy` is 1, and that is verified.** AppSail's edge is the single proxy hop: with 1,
  `req.ip` is the real client and a forged `X-Forwarded-For` cannot change it (measured on the hosted
  sandbox). Rate limits rely on this; don't change it unless another proxy is added in front.
- **Catalyst PORT handling.** `backend/src/app.js` reads `X_ZOHO_CATALYST_LISTEN_PORT` before
  falling back to `PORT`/`3001`, since Catalyst AppSail injects the port under that name.
- **Single-instance assumption.** `express-rate-limit`'s in-memory store, and any in-memory
  sequential order-ID generation (e.g. for bulk order creation), are only safe because AppSail
  runs a single process today. If AppSail autoscaling is ever enabled, both need a shared/
  DB-backed store — track this as one combined item, not two, since the fix is the same shape
  for both. The same goes for the 30-second "just sent" guard on style requests and Add replen (`claimOnce` in
  routes/styleRequests.js).
- **Local sandbox.** Local dev and production share one Atlas cluster — `backend/.env.sandbox`
  (gitignored, not committed) points at an explicit, distinct database name
  (`textilmarkt_sandbox`) on that same cluster, so local work never touches real
  Cocoblu/Fitleasure/Vibemist data. Run it with `npm run dev:sandbox` (backend) +
  `npm run dev` (frontend, already proxies to `localhost:3001`), seed sample data with
  `npm run seed:sandbox`. `backend/src/db/seed.js` refuses to run (exits before deleting
  anything) unless it resolves to that exact database name — the real `backend/.env` is
  never read by these scripts. Default to sandbox for routine feature verification
  instead of creating-and-deleting a scratch order in production; reserve real Atlas
  data for changes that genuinely require it (e.g. confirming a live-environment-only
  bug like a cross-site cookie issue).
- **Hosted sandbox.** A second, fully separate Catalyst project — `Textimarkt-Sandbox`
  (id `20878000000293003`) — hosts a live, shareable copy pointed at the same
  `textilmarkt_sandbox` database, so pushing code shows up at a real URL without touching
  `TradioApp`. Lives in a **sibling git worktree**, `../TextilMarktV1-sandbox`, permanently
  bound to that project via its own `.catalystrc` — never toggle the active project inside
  `TextilMarktV1-main` to deploy there, that's the whole point of the separate directory.
  Push commits to the **`staging`** branch (`main` stays production-only); backend deploy is
  manual, same as prod: `cd ../TextilMarktV1-sandbox/backend && catalyst deploy --only appsail`.
  Frontend (Slate) auto-deploys on push to `staging` once connected in console (Configuration →
  Environment Variables → `VITE_API_URL` must point at the sandbox AppSail's `/api` URL — Slate
  needs a manual redeploy after any env var change, it doesn't rebuild automatically). Sandbox
  URLs: frontend `https://textilmarktv2-xhdvrzis.onslate.in`, backend
  `https://textilmarkt-50045068738.development.catalystappsail.in`. **Known gotcha**: Slate's
  edge caches `index.html` aggressively — a plain reload right after a redeploy can serve the
  previous build; append a cache-busting query string (`?v=...`) or wait a bit if a "just
  deployed" change doesn't appear to have landed.
- **Prod URLs** (built from `main`): frontend `https://textilmarktv2-yaybylkx.onslate.in`,
  backend `https://textilmarkt-50042744536.development.catalystappsail.in`. Smoke-check the
  hosted sites signed out only; test logins are for the local build.
- **AppSail does not auto-deploy on git push, unlike Slate.** Every backend change needs a
  manual `catalyst deploy --only appsail` from a machine with the CLI authenticated (check
  with `catalyst whoami`) — pushing to `main` alone does nothing for the backend. GitHub
  auto-deploy for AppSail is possible only via a separate **Catalyst Pipelines** setup (its
  own YAML config + console pipeline + git connection), which isn't set up today.
- **There is no separate "Production" Catalyst environment for this project** — only
  "Development" exists, and it's the one actually serving live traffic (confirmed via
  `.catalystrc`: `"project_type": "Live"` on the Development env). The console's
  "Deploy to Production" button does not mean "push the current build live" — it starts
  first-time setup of a brand-new environment, a real one-way infrastructure/billing change.
  Don't click it expecting a routine promote.

## Domain model essentials
- **Order** (`backend/src/models/Order.js`) uses a custom string `_id`
  (e.g. `ZAR-TPR-TSHRT-SS26-001`), with an embedded `assignments[]` array — one per
  manufacturer split. Each assignment has a dynamic `stages[]` array (default 13 stages:
  Lab Dip Approval, PP Sample, Material Sourcing → … → Dispatch, Delivery; imported or custom
  TNAs can have any number) tracking `unitsDone/totalUnits`. **Every plan ends in a mandatory
  Delivery step** (`isDelivery`); closing it marks that split `Delivered`, reopening it reverts
  it to `Processing`. See docs/SCHEMA.md.
- Order status overlay is **4 values**: `Processing | On Hold | Delayed | Delivered`
  (`ORDER_STATUS_VALUES` in `Order.js`). `STATUS_FLOW` in `frontend/src/constants.js`
  (the 8-step `Order Confirmed → ... → Delivered` flow) is **legacy/unused** — don't
  validate against it.
- **Stages are tracked independently — there is no sequential reset.** Real TNA plans run
  steps in parallel (FPT/PP/GPT samples overlap; PP approval starts before FPT approval
  closes). Completing a stage while an earlier one is open returns a non-blocking
  `warnings[]` on the response rather than silently zeroing anything.
- Each stage has a `kind` (`milestone` | `checklist` | `quantity`) and an explicit `status`.
  `status` and `unitsDone` are mirrored server-side and can never disagree — see
  `docs/SCHEMA.md`, and note that the mirror is what keeps the frontend's
  `unitsDone < totalUnits` "active stage" derivations working across a deploy skew.
- `eta` is the current end date; `baselineEta` is the frozen original, so slippage is
  measurable. Legacy stages capture their baseline lazily on first revision. `actualEnd` is
  when the stage actually finished — auto-stamped/cleared alongside `status`, same shape as
  `items[].doneDate`; never hand-edited. A `checklist`-kind stage cannot be marked `done`
  while any of its own `items[]` is still pending (no override) — see `docs/SCHEMA.md`.
- Legacy stage documents are normalized in `enrichOrder` (reads are `.lean()`, so schema
  defaults never apply to them) — **a new stage field not added there is invisible to the
  frontend**.
- **Dropping is recorded.** Deleting a style or an empty master order first writes a `DroppedRecord`
  (full snapshot, who, when, why), then removes the live document; a failed record write aborts the
  drop. Admins edit master orders (name, season) and drop styles from the Orders page; the record is
  viewable on the Audit Log page. See docs/SCHEMA.md.
- **A complete master order lists last** (Dashboard, Orders, Reports): every style delivered, or on hold for over 30 days
  (`masterOrderComplete` / `styleSettled` in `frontend/src/constants.js`, counted from the split's `onHoldSince`). The
  `replen` stage is shown as **Pre-Production**; ordering a replen is still called a replen.
- **One style, several runs** (`frontend/src/runs.js`): a style and its replens (`replenOf`) show as one style with a run
  picker; a style opens on its current run (the newest being made) and search finds it once. Display only, the records are
  still one per order. **A customer has two saved plans**: production, and a shorter replen plan (`PlanTemplate.kind`).
  The plan of a replen is saved as the replen plan, and a replen run is given it (`planTemplateFor`), falling back to the
  production plan when none is saved. Before this goes Live the old unique index on `plantemplates.buyerId` must be dropped.
- **A BOM line can name its nominated vendor** (`vendor`, `vendorContact`): shown behind an info button to Tradio, the
  factory and the coordinator, never sent to a customer (`bomOut`). Contacts only, by Ankit's choice: no prices or terms.
- **A BOM picture is kept once and shared.** `Order.bom.items[].pictureId` points at a `TrimPicture` found by the hash of
  its bytes (`lib/trimPictures.js`), stored through the file store like the floor photos (Stratus on Live). Never write
  `bomimages` again: it only holds older pictures until their style is next read. Stratus works only inside a request on
  AppSail, so a script puts a picture in the database and the server moves it on first read.
- Categories are free-text; `season` is enum-restricted (`SS26, FW26, SS27, FW27, SS28`).

## Security posture (preserve all of this during any change)
- helmet + CSP, per-route `express-rate-limit` (login, order-create, escalation, uploads, etc.)
- NoSQL-injection guard: `sanitizeBody` strips `$`-prefixed keys from request bodies
- JWT invalidated on password change via `passwordChangedAt` check
- Request logging redacts password/Authorization fields
- 14 MB JSON body limit (10 MB file → ~13.4 MB base64)
- PDF documents render client-side via `pdf.js` onto a `<canvas>` (`frontend/src/components/ui.jsx`)
  rather than an iframe — Chrome's native PDF viewer refuses to load inside a sandboxed iframe
  lacking `allow-same-origin`, and adding that permission back would reintroduce a real
  `allow-scripts` + `allow-same-origin` sandbox-escape risk for uploaded files. Images (JPG/PNG)
  still render via a plain `<img>`.

## Conventions / gotchas for future work
- `category` on Order is free-text (not enum) — don't add enum validation back.
- **The page reloads once if its stylesheet is missing** (`frontend/src/styleGuard.js`, 11 Dec 2026): a page opened while
  a release is going up can get the new script but no stylesheet (Slate removes the old build's files). index.css sets
  `--tm-styles` on `:root`; keep that line, the guard reads it. At most one reload a minute.
- **Kriyaa's replies are plain text.** The model is told not to use markdown but sometimes does, so `/api/assistant/chat` and Ask the SOP pass the reply through `plainText` (`lib/plainText.js`).
- **Email to customers and factories is escalations only** (plus the account emails they need to get in: account
  created, password reset, the self-service reset link). Everything else they hear about is an in-app notification.
  When `RESEND_API_KEY` is unset, Reset PW hands the master the temporary password once, and the forgot-password
  form says email is not set up. Action items are closed, never deleted (there is no delete route).
- **Buyers never write the Delivery step**, even when they own it: closing it marks the split
  Delivered. Only Tradio or the manufacturer confirms delivery (enforced in `routes/orders.js`, and
  hidden in `caps.js`).
- `Order._id` is a custom string, not ObjectId — don't assume `mongoose.Types.ObjectId`.
- Buyers can never write order status/stage fields — enforced server-side (BRD §3) — **with
  one narrow, deliberate exception**: a buyer who is a stage's `responsibleId` may set that
  stage's `status` (approve, or reject back to in progress) and nothing else, because real TNA plans assign
  the approval steps to the buyer. Only Tradio marks a step blocked. Materials and items routes carry an *explicit* buyer deny;
  do not remove it, as those checks previously excluded buyers only as a side effect of
  buyers never being assignable as `responsibleId`.
- **Tests never read `backend/.env`.** `src/loadEnv.js` (app.js's first import) loads it only when `NODE_ENV` is not
  `test`, and `tests/run.mjs` sets `NODE_ENV=test` for the whole run (`tests/loadEnv.test.js`). On a laptop that file
  holds Live's connection string; in the hosted sandbox's folder it once switched the suite into standalone mode.
- **Tests run against an ephemeral in-memory mongod, never Atlas.** `backend/tests/helpers/db.js`
  overwrites `MONGO_DB_URI` with a `mongodb-memory-server` instance and refuses to start if the
  resulting connection host isn't local — `clearDb()` wipes every collection, and dev and prod
  share one cluster, so that guard is load-bearing. `NODE_ENV=test` also stops `src/app.js` from
  connecting/listening on import and bypasses the rate limiters (a suite would otherwise trip
  `updateLimiter`'s 120/hr). Never point a test at a real URI.
- Tests use node's built-in runner and mint JWTs directly (`tests/helpers/client.js`) rather than
  logging in, to keep bcrypt out of the hot path. The app is bound on port 0 per suite.

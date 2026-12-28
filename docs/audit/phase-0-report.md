# Phase 0: Complete Project Audit — Pharmacy Disclosure Portal

**Audit Date:** 2026-12-26  
**Mode:** STRICT READ-ONLY (zero application code, schema, data, RLS policy, secret, or setting changes)  
**Target Stack:** Express 4 + Vite 8 + React 19 + TypeScript + Tailwind CSS v4 + **Supabase** (PostgreSQL 15+, Auth, Storage)  
**Scope:** Multi-tenant pharmacy disclosure website, permanent QR disclosure page, and admin dashboard for pharmacies in Uttar Pradesh, India  
**Only File Created in Phase 0:** `docs/audit/phase-0-report.md`  
**Phase Status:** Complete (read-only). Next phase NOT started.

> **Important Epistemic Disclaimer:** Items marked **`VERIFIED`** were executed or inspected directly during this Phase 0 audit with concrete evidence shown. Because this container has no direct PostgreSQL CLI (`psql`) or `SUPABASE_DB_URL`, and no test accounts exist yet, **live Supabase database catalog internals (grants, `pg_policies`, `pg_proc`, view options, `storage.buckets`), cross-tenant runtime isolation, and authenticated UI/API flows are strictly marked `NOT RUNTIME-VERIFIED`** until the read-only SQL script in Section 5.3 is run in the Supabase SQL Editor and test accounts are approved.

---

## 1. Architecture Report & Data-Flow Summary

### 1.1 Runtime & Build Architecture
- **Framework:** React 19.0.1 SPA bundled by Vite 8.3.0 with Tailwind CSS v4 (`@tailwindcss/vite`), served by Express 4.21.2 (`server.ts`).
- **Rendering Mode:** **Client-side rendering (CSR / SPA)** behind an Express API proxy.
  - Development (`npm run dev` → `tsx server.ts`): Express mounts `vite.middlewares` behind `/api/*` (`server.ts:29-35`).
  - Production (`npm run build` → `vite build`, `npm start` → `node server.ts`): Express serves static assets from `dist/` with SPA fallback (`server.ts:36-49`). **Deployment caveat (`SEC-H3`):** `server.ts:13` uses an extensionless relative TS import (`'./server/httpRoutes'`) under `"type": "module"` (`package.json:5`); even on Node v22.24.0 (`hasTypeStripping: true`), production startup needs a compiled JS build (e.g., `esbuild`) or `tsx` runner.
- **Routing:** Lightweight History API router (`src/lib/router.ts`, `src/App.tsx`):
  - `/` → Public directory (`PublicDirectoryView`) or honest `SetupRequiredView` when Supabase config/reachability/schema fails.
  - `/p/:slug` → Public pharmacy disclosure page (`PublicPharmacyView`).
  - `/admin/login` → Admin/staff sign-in (`AdminLoginView`).
  - `/admin` (and `/admin/*`) → Protected workspace (`AdminDashboardShell`, redirects to `/admin/login` when unauthenticated).
  - `/api/*` → Express API router (`server/httpRoutes.ts`) with JSON 404 fallback (`server/httpRoutes.ts:1026-1028`).
- **Environment Variable Names Only (zero values read or logged):**
  - Declared in `.env.example`: `GEMINI_API_KEY`, `APP_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SITE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_SITE_URL`, `ALLOW_DEMO_SEED`.
  - Present at **dev-server runtime** (verified via `GET /api/health`): backend Supabase config = `true`, client Supabase config = `true`, `SITE_URL` configured (dev/preview host, not production HTTPS).
  - Present in **raw bash shell**: `GEMINI_API_KEY` = `true`, `APP_URL` = `true`; `SUPABASE_*`, `VITE_*`, `SITE_URL`, `SUPABASE_DB_URL`, `DATABASE_URL` = `false` (AI Studio injects Supabase secrets into the app server runtime rather than the raw bash shell).

### 1.2 End-to-End Data Flow
1. **Public Read Flow (Unauthenticated):**
   - Browser → `GET /api/health` → Express calls `checkSupabaseReachability()` (`HEAD`-style `select('id', { head: true, count: 'exact' }).limit(1)` on `public.public_pharmacy_profile`).
   - Browser → `GET /api/public/pharmacies` → Express queries `public.public_pharmacy_profile` (service-role client, read-only view filtered by `p.is_published = true`).
   - Browser → `GET /api/public/pharmacies/:slug` → Express validates slug, queries `public_pharmacy_profile`, then in parallel queries `public_drug_licences`, `public_pharmacists`, `public_medicines_latest`, `public_price_lists`, and (strictly if `pharmacy_type === 'hospital' && hospital_pricing_published === true`) `public_hospital_pricing`.
   - Public price-list download → `GET /api/public/price-lists/:id/download` → Express checks `pharmacies.is_published === true`, `price_lists.status === 'published'`, tenant path validity via `server/mediaAccess.ts`, then returns a **60-second signed URL** (`download: true`).
   - Media proxy → `GET /api/media/:bucket/:pharmacyId/:filename` → Express validates bucket/UUID/path (blocking traversal, SVG/HTML, and `private-docs` for public requests), verifies DB publication match (or authenticated member token fallback), then returns a `302` redirect to a **60-second signed URL**.
2. **Admin Auth & Write Flow:**
   - Browser uses `getSupabaseBrowserClient()` (`src/lib/supabaseClient.ts`: `persistSession: false`, `autoRefreshToken: true`, `detectSessionInUrl: false` — **strictly in-memory**, zero `localStorage`/`sessionStorage` tokens) to call `supabase.auth.signInWithPassword()`.
   - Browser sends `Authorization: Bearer <access_token>` to `GET /api/auth/me` and all `/api/admin/*` endpoints.
   - Express `requireAuthenticatedActor` (`server/authMiddleware.ts`) verifies JWT via `admin.auth.getUser(token)`, loads `public.users.is_active` and active `public.user_roles` rows, rejects inactive/missing profiles with `403` and invalid/missing tokens with `401`.
   - Express enforces capability checks and field-level allowlists via `server/authz.ts` **before** executing any `service_role` query (since `service_role` bypasses PostgreSQL RLS).
   - Database triggers provide defense-in-depth for direct client/PostgREST access (`restrict_pharmacy_publication`, `restrict_compliance_verification`, `restrict_pharmacist_self_update`, `restrict_user_self_update`, `prevent_self_role_escalation`, `prevent_log_mutation`).

### 1.3 Complete File, Component & Endpoint Inventory

**Server & Shared (`server/`, `shared/`):**
- `server.ts` — Express entry point, JSON limit `1mb`, `x-powered-by` disabled, `trust proxy = 1`, Vite dev middleware / `dist/` static fallback.
- `server/env.ts` — Server-only env loader & `SITE_URL` resolution.
- `server/supabase.ts` — Singleton `service_role` Supabase client & `checkSupabaseReachability()`.
- `server/authMiddleware.ts` — `loadActorFromToken`, `requireAuthenticatedActor`, `optionalAuthenticatedActor`.
- `server/authz.ts` — 27-capability RBAC matrix & field-level validators (`validatePharmacistProfilePatch`, `validateComplianceItemPatch`, `validatePharmacyProfilePatch`, `validatePharmacyCreatePayload`, `authorizeOwnerProvisioning`).
- `server/mediaAccess.ts` — Bucket allowlist, UUID prefix/traversal/extension validation, 60s signed URL TTL policy.
- `server/routeHelpers.ts` — Pure UUID/slug/Bearer/URL/text/error sanitizers, field pickers, `summarizeComplianceStatuses`, `computeCapabilitiesForPharmacy`.
- `shared/siteUrl.ts` — Production HTTPS validation (blocks localhost, loopback, RFC 1918, link-local, `.local`/`.localhost`/`.internal`, and `ais-(dev|pre)-*.run.app` preview hosts for permanent QR codes & canonical URLs).

**Express Endpoints (`server/httpRoutes.ts`):**

| Method & Path | Auth | Database Tables / Views / RPCs |
| :--- | :--- | :--- |
| `GET /api/health` | Public | `public_pharmacy_profile` (head count) |
| `GET /api/auth/me` | Bearer JWT | `auth.getUser`, `users`, `user_roles`, `pharmacies` |
| `GET /api/public/pharmacies` | Public | `public_pharmacy_profile` |
| `GET /api/public/pharmacies/:slug` | Public | `public_pharmacy_profile`, `public_drug_licences`, `public_pharmacists`, `public_medicines_latest`, `public_price_lists`, `public_hospital_pricing` |
| `GET /api/public/price-lists/:id/download` | Public (gated) | `price_lists`, `pharmacies`, Storage `price-list-docs` signed URL (60s) |
| `GET /api/media/:bucket/:pharmacyId/:filename` | Public if published / Member / Owner (`private-docs`) | `pharmacies`, `pharmacists`, `medicines`, Storage signed URL (60s) |
| `GET /api/admin/pharmacies` | Bearer JWT | `pharmacies` (all for `super_admin`, assigned only otherwise) |
| `POST /api/admin/pharmacies` | `pharmacy:create` (`super_admin`) | `pharmacies` insert (`is_published: false`), `activity_logs` insert |
| `PATCH /api/admin/pharmacies/:id` | `pharmacy:update` / `pharmacy:publish` | `pharmacies` update, `activity_logs` insert |
| `GET /api/admin/overview/:pharmacyId` | `pharmacy:view` | `pharmacies`, `drug_licences`, `pharmacists`, `medicines`, `price_lists`, `hospital_pricing`, `compliance_items`, RPC `get_stock_update_status` |
| `GET /api/admin/compliance/:pharmacyId` | `pharmacy:view` | `compliance_items` |
| `POST /api/admin/compliance/:pharmacyId/recompute` | `pharmacy:view` | RPC `recompute_compliance_checks`, `compliance_items` |
| `PATCH /api/admin/compliance/:id` | `compliance:note` / `compliance:verify` | `compliance_items` update, `compliance_logs` insert, `activity_logs` insert |
| `GET /api/admin/activity/:pharmacyId` | `activity:view_pharmacy` / `activity:view_own` | `activity_logs` (limit 50) |

**Frontend Pages & Components (`src/`):**
- `src/main.tsx`, `src/App.tsx`, `src/index.css`
- `src/lib/{api,router,siteConfig,supabaseClient}.ts`, `src/types/portal.ts`
- `src/components/PublicHeader.tsx` — Header with Directory, Disclosures, Verification, Privacy anchors, Admin Sign In.
- `src/components/PublicDirectoryView.tsx` — Hero, search, Retail/Hospital filter, published directory grid, disclosure/privacy info sections, footer.
- `src/components/PublicPharmacyView.tsx` — Profile header, licence table, pharmacist cards (with portrait via `/api/media/pharmacist-photos/...`), searchable medicine availability table, price-list download section, conditional hospital pricing table.
- `src/components/SetupRequiredView.tsx` — Honest non-mock readiness screen when Supabase env/schema is missing.
- `src/components/AdminLoginView.tsx` — Email/password Supabase Auth login, server-side `/api/auth/me` verification, clears client session on server rejection.
- `src/components/AdminDashboardShell.tsx` — Sidebar/drawer (`Overview`, `Compliance`, `Activity log`), pharmacy switcher, publish/unpublish toggle, Super Admin "Create pharmacy record" modal.
- `src/components/AdminCompliancePanel.tsx` — R1–R13 (+ H1–H6 in hospital mode), auto-check refresh button, Verify / Needs Review buttons (Owner/Super Admin), internal note editor (Pharmacist/Owner/Super Admin).
- `src/components/AdminActivityPanel.tsx` — Read-only append-only activity log table (IST timestamps).

**Other Files:**
- `supabase/migrations/0001_initial_schema.sql` (563 lines)
- `supabase/migrations/0002_rls_and_views.sql` (714 lines)
- `supabase/migrations/0003_storage_buckets.sql` (185 lines)
- `supabase/migrations/0004_security_functions.sql` (1,021 lines)
- `supabase/scripts/bootstrap-super-admin.ts` (163 lines, CLI-only, not runnable in Dashboard-only workflow)
- `supabase/USER_PROVISIONING.md` (50 lines)
- `supabase/PHASE1_PLAN.md`
- `PHASE_1_FINAL_READINESS_REPORT.md` (263 lines)
- `tests/{siteUrl,securityAuthz,phase2Helpers}.test.ts` (28 tests)

---

## 2. Feature Inventory

Status legend:
- **Implemented** — Built and verified via automated checks or live unauthenticated probe.
- **Implemented but not runtime-verified** — Code exists, passes static/unit checks, NOT yet verified against live authenticated Supabase data/sessions.
- **Partial** — Some layers (e.g., DB schema/view/guard) exist, missing API/UI or has a concrete defect.
- **Not implemented** — Not yet built in app code.

| Feature | Status | Evidence (Files / Lines) |
| :--- | :--- | :--- |
| Multi-tenant DB schema (14 tables, composite FKs) | Implemented but not runtime-verified | `0001_initial_schema.sql:46-562` (user reported applied; live catalog output not returned; `public_pharmacy_profile` reachable via `/api/health`) |
| RLS on 14 tables + `anon` base-table revokes | Implemented but not runtime-verified | `0002_rls_and_views.sql:113-524` |
| 6 public-safe views (`p.is_published = true`) | Implemented but not runtime-verified | `0002_rls_and_views.sql:533-713`; `GET /api/public/pharmacies` returned `200 { pharmacies: [] }` |
| 5 private Storage buckets + 13 tenant RLS policies | Implemented but not runtime-verified | `0003_storage_buckets.sql:16-184` |
| Publication INSERT/UPDATE guards (`pharmacies`) | Implemented but not runtime-verified | `0004_security_functions.sql:276-354`, `server/authz.ts:411-500`, `tests/securityAuthz.test.ts:430-605` |
| Compliance auto-seed, review reset & field guard | Implemented but not runtime-verified | `0004_security_functions.sql:54-91, 359-572, 796-995` |
| Public directory page (`/`) | Implemented | `src/components/PublicDirectoryView.tsx`, `GET /api/public/pharmacies` (`200`), `GET /` (`200`) |
| Public pharmacy disclosure page (`/p/:slug`) | Partial | `src/components/PublicPharmacyView.tsx` — works with published views, **missing** `is_demo` badge, `legal_citation_note`, `logo_path`/`image_path` rendering, JSONB `operating_hours` formatting, `₹` prefix, `public_url` & QR display (D9/D10) |
| Price-list signed download gate (60s TTL) | Implemented but not runtime-verified | `server/httpRoutes.ts:283-349`, `server/mediaAccess.ts:99-166` |
| Private-bucket media proxy (`/api/media/...`) | Partial | `server/httpRoutes.ts:354-437` — live probe confirmed `private-docs` unauth `401` and traversal `400`; published asset redirect NOT yet tested with real uploaded file |
| Admin sign-in (`/admin/login`, in-memory JWT) | Implemented but not runtime-verified | `src/components/AdminLoginView.tsx`, `src/lib/supabaseClient.ts:24-30`, `server/authMiddleware.ts` |
| Admin overview & publish/unpublish toggle | Implemented but not runtime-verified | `src/components/AdminDashboardShell.tsx:417-530`, `server/httpRoutes.ts:564-809` |
| Super Admin create pharmacy modal + API | **Partial (BLOCKING BUG)** | `server/httpRoutes.ts:530` passes `postal_code: ''` violating DB CHECK (`0001:61`); modal (`AdminDashboardShell.tsx:582-652`) omits `postal_code` input |
| Compliance Centre UI & API | **Partial (BLOCKING BUG)** | `server/httpRoutes.ts:922`, `src/components/AdminCompliancePanel.tsx:94,178`, `src/types/portal.ts:185` use `'pending'` instead of DB value `'not_verified'` (`0001:492-493`) |
| Activity log UI & API (append-only) | Implemented but not runtime-verified | `src/components/AdminActivityPanel.tsx`, `server/httpRoutes.ts:989-1023`, `0001:541-562` |
| Server-side RBAC helper library (27 capabilities) | Implemented | `server/authz.ts`, `tests/securityAuthz.test.ts` (28/28 tests passing) |
| Site URL & permanent QR domain guard | Implemented | `shared/siteUrl.ts`, `0004:188-254`, `tests/siteUrl.test.ts` |
| Admin pharmacy profile editor (address, hours, URL, map, logo) | Not implemented | DB columns & `PATCH /api/admin/pharmacies/:id` exist; no editor UI |
| Drug licence CRUD + publish UI/API | Not implemented | DB table `drug_licences` + view exist; no Express CRUD or UI |
| Pharmacist profile CRUD + photo upload UI/API | Not implemented | DB table `pharmacists` + bucket exist; no Express CRUD/upload or UI |
| Medicine master & private batch CRUD UI/API | Not implemented | DB tables `medicines`, `medicine_batches` exist; no Express CRUD or UI |
| Weekly stock snapshot draft & publish RPC UI/API | Not implemented | DB RPC `publish_weekly_stock_snapshot()` exists (`0004:634`); no Express route or UI |
| Price-list document upload, publish & premises confirm UI/API | Not implemented | DB table `price_lists` + bucket exist; only public download exists |
| Hospital pricing CRUD & publish UI/API (H1–H6) | Not implemented | DB table `hospital_pricing` + view exist; no Express CRUD or UI |
| Owner provisioning endpoint (`POST /api/admin/pharmacies/:pharmacyId/owners`) | Not implemented | Referenced in `supabase/USER_PROVISIONING.md:38`, missing from `server/httpRoutes.ts` |
| Staff / user role management UI/API | Not implemented | DB policies exist; no Express routes or UI |
| Secure server-side file upload endpoint (magic-byte check) | Not implemented | `0003` buckets exist; no upload route in `server/httpRoutes.ts` |
| QR code generation, preview & printable counter sheet (D10) | Not implemented | `qr_last_generated_url`, `qr_generated_at`, `canPrintQrForUrl()` exist; no QR library/UI |
| Public website limited 3D visual accent | Not implemented | No `three` / WebGL dependency in `package.json` |
| AI medicine pack/strip scanner (server-side Gemini) | Not implemented | `@google/genai` `2.32.0` installed & `GEMINI_API_KEY` present; no scanner route/UI |
| Barcode / GTIN scanning | Not implemented | No barcode column or scanner UI |
| Bulk CSV/XLSX import | Not implemented | No parser dependency or import route/UI |
| Weekly stock update reminders (in-app/email) | Not implemented | `get_stock_update_status()` computes status; no reminder scheduler/notifications |
| Live DB / authenticated cross-tenant E2E tests | Not implemented | Only unit/static tests exist (`tests/*.test.ts`); no live Supabase test suite |

---

## 3. Compliance & Roadmap Gap Analysis

> **Regulatory Note:** D1–D10 and H1–H5 are **reported UP FSDA requirements; official regulatory text has not been confirmed**. Pending official clarification: (a) manufacturer/importer price-list display at the premises (existing `price_lists` support kept without claiming confirmed mandate), and (b) whether public stock must show exact quantities (default remains availability status only: `show_public_quantities = false`).

### 3.1 D1–D10 Retail & General Disclosures

| ID | Reported Requirement | DB & View | Express API | Admin UI | Public UI | Gap Summary |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **D1** | Pharmacy name | Yes (`pharmacies.name`) | Read + Create/Patch | Create only (broken `postal_code`) | Yes | Add profile edit form; fix `postal_code` bug |
| **D2** | Drug licence number(s) | Yes (`drug_licences`) | Read count + public view | Missing | Yes (table) | Build licence CRUD + publish UI/API |
| **D3** | Licence holder's name | Yes (`licence_holder_name`) | Read + Create/Patch | Missing | Yes | Add to profile edit & create forms |
| **D4** | Licensed premises address | Yes (`address_line1..postal_code`) | Read + Create/Patch | Missing | Yes | Add address form + 6-digit PIN validation |
| **D5** | Appointed pharmacist's name | Yes (`pharmacists.full_name`) | Read count + public view | Missing | Yes | Build pharmacist CRUD + publish UI/API |
| **D6** | Pharmacist registration number | Yes (`registration_number`) | Read via public view | Missing | Yes | Build in pharmacist CRUD UI/API |
| **D7** | Pharmacist photograph | Yes (`photo_path`, private bucket) | Media proxy only | Missing | Yes (renders `<img>`) | Build secure upload endpoint + photo capture/upload UI |
| **D8** | Weekly medicine stock info | Yes (`medicines`, `medicine_batches`, `inventory_updates`, `published_stock`, RPC) | Status read + public view | Status badge only | Yes (availability default) | Build medicine/batch CRUD + weekly publish RPC route & UI (user-scoped JWT) |
| **D9** | Public website URL | Yes (`public_url`, `is_valid_production_https_url`) | Patch supported | Missing | Not displayed | Add production URL config UI + display on public disclosure page |
| **D10** | QR code prominently at counter | Partial (`qr_last_generated_url`, `qr_generated_at`, `R11`/`R12`) | Missing | Missing | Missing | Add QR generator + print view (gated by `canPrintQrForUrl`), keep physical display manual |

### 3.2 H1–H5 Hospital / In-Patient Pharmacies Only (Never Forced on Retail)
- **H1** manufacturer, **H2** brand name, **H3** generic name, **H4** PTR, **H5** PTC (+ **H6** published pricing page toggle).
- **DB & Public View:** Fully modeled (`hospital_pricing`, `public_hospital_pricing` gated by `pharmacy_type = 'hospital' AND hospital_pricing_published = true AND hp.is_published = true`, `R1`–`R13` exclude `H1`–`H6` in retail mode).
- **Public UI:** Conditionally rendered in `PublicPharmacyView.tsx:432-475` (minor gap: add `₹` formatting).
- **Gap:** No Admin CRUD/publish API or UI yet.

### 3.3 Roadmap Items Missing
- **Public Website with Limited 3D:** Public directory and disclosure page exist in 2D; subtle optional 3D accent (non-blocking, reduced-motion safe, no bloat) is not built.
- **Full Admin Dashboard:** Only Overview, Compliance (with `pending`/`not_verified` bug), Activity Log, and broken Create modal exist. All tenant data-entry modules are missing.
- **AI Medicine Scanner:** `@google/genai` (`2.32.0`) and `GEMINI_API_KEY` are available server-side; scanner route + human-in-the-loop review form are not built. (Must never auto-publish or invent data.)
- **Barcode, Bulk Import, Reminders:** None built yet.
- **Testing:** Unit/static tests (`28/28`) pass; live DB, RLS, cross-tenant, Storage, and authenticated E2E tests are missing.

---

## 4. Security Findings (Ranked Critical → Low)

> Note: Codebase grep across `src/`, `server/`, `shared/`, `index.html` confirmed **zero** `SUPABASE_SERVICE_ROLE_KEY` or `GEMINI_API_KEY` leaks into `src/`, **zero** `dangerouslySetInnerHTML`/`innerHTML`/`eval`/`new Function`/`window.alert`/`window.open`/wildcard CORS, and **zero** `localStorage`/`sessionStorage` usage.

### Critical
- *None confirmed in static code review.* (Live DB privilege/policy state remains unverified — see `SEC-M7`.)

### High

| ID | Finding & Evidence | Impact | How to Reproduce |
| :--- | :--- | :--- | :--- |
| **`SEC-H1` (BLOCKING)** | **`compliance_items.manual_status` mismatch:** DB enforces `default 'not_verified' CHECK (manual_status in ('not_verified','verified','needs_review'))` (`0001_initial_schema.sql:492-493`). App code expects `'pending'` (`server/httpRoutes.ts:922`, `src/types/portal.ts:185`, `src/components/AdminCompliancePanel.tsx:94,178`, `server/routeHelpers.ts:207`). | `PATCH /api/admin/compliance/:id` rejects `'not_verified'` with `400` and forwards `'pending'` which fails DB CHECK `23514`. Compliance summary silently buckets `'not_verified'` as `pending`. | Send `PATCH /api/admin/compliance/<id>` with `{ "manual_status": "not_verified" }` → `400`; send `{ "manual_status": "pending" }` → `400` (`23514` DB validation failure). |
| **`SEC-H2` (BLOCKING)** | **`POST /api/admin/pharmacies` inserts empty-string `postal_code`:** `server/httpRoutes.ts:530` passes `postal_code: postalCode ?? ''`, violating `CHECK (postal_code is null or postal_code ~ '^[0-9]{6}$')` (`0001_initial_schema.sql:61`). `AdminDashboardShell.tsx:582-652` has no `postal_code` input. | Creating a pharmacy from the Admin UI (or API without a 6-digit PIN) **always fails** with Postgres `23514`. | Sign in as Super Admin, click **New pharmacy**, fill name/slug/city, submit → server sends `postal_code: ""` → DB rejects with `23514`. |
| **`SEC-H3`** | **Production startup script mismatch:** `package.json:9` defines `"start": "node server.ts"`, while `server.ts:13` uses extensionless import `'./server/httpRoutes'` under `"type": "module"`. | Production deploy executing `npm start` fails on ESM TS import resolution unless `server.ts` is bundled (e.g., `esbuild`) or run with `tsx`. | Run `node server.ts` after `npm run build` in a production container (not executed here to avoid port 3000 conflict). |
| **`SEC-H4`** | **Definer-context public views:** All 6 views in `0002_rls_and_views.sql:533-703` omit `WITH (security_invoker = true)` and execute with view-owner privileges. | **Intentional design** (so `anon` has zero base-table grants), **but** future `ALTER VIEW` / `CREATE OR REPLACE VIEW` edits that accidentally add a private column bypass base-table RLS immediately. | Inspect `pg_class.reloptions` via Section 5.3 SQL; review every projected column in `0002_rls_and_views.sql:533-703`. |

### Medium

| ID | Finding & Evidence | Impact | How to Reproduce |
| :--- | :--- | :--- | :--- |
| **`SEC-M1`** | **Missing publication/confirmation trigger on `price_lists`:** `0002_rls_and_views.sql:394-423` blocks non-owners from setting `published_at`/`premises_confirmed_at`, but unlike `pharmacies`, no trigger blocks direct `pharmacy_owner` tampering with timestamps/actor UUIDs. | Compromised or buggy owner client could spoof historical `published_at` or `premises_confirmed_at` timestamps via direct PostgREST call. | As `pharmacy_owner`, run `UPDATE public.price_lists SET published_at = '2020-01-01', premises_confirmed_at = '2020-01-01'` via PostgREST. |
| **`SEC-M2`** | **Ignored audit-log insert errors:** `server/httpRoutes.ts:552-559`, `673-681`, `957-981` do not inspect `{ error }` on `activity_logs` and `compliance_logs` inserts. | Audit writes could fail silently without alerting or aborting/logging. | Force a constraint error on log insert during mutation; API still returns `200`/`201`. |
| **`SEC-M3`** | **No rate limiting & missing HTML security headers:** `server.ts` has no rate limiter on `/api/*` and sets security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Cache-Control: no-store`) on `/api/*` only, not HTML responses. (Note: do NOT set `X-Frame-Options: DENY` if AI Studio iframe preview is used.) | Higher exposure to brute-force/scraping/resource abuse on public endpoints; missing baseline hardening headers on SPA document responses. | Inspect response headers on `GET /` vs `GET /api/health`. |
| **`SEC-M4`** | **Storage SQL path check & missing upload API:** `app_security.storage_pharmacy_id()` (`0003_storage_buckets.sql:64-78`) validates only the first `/` segment (allows extra `/` nesting or `..` if called directly via Supabase Storage SDK). No Express upload route with magic-byte verification exists yet. | Server proxy (`server/mediaAccess.ts:54-66`) blocks traversal/nesting on downloads, but direct authenticated Storage SDK uploads could plant nested objects inside a tenant folder. | As authenticated member, attempt Storage upload to `<own_pharmacy_id>/sub/../file.png`. |
| **`SEC-M5`** | **In-memory JWT refresh desync:** `src/lib/supabaseClient.ts:27` enables `autoRefreshToken: true`, while `src/App.tsx:29` caches the initial `accessToken` string in React state with no `onAuthStateChange` listener. | When the JWT expires (typically 1 hour), API calls fail with `401` even if the Supabase client refreshed silently. Full-page refresh also logs out (intentional tradeoff of `persistSession: false`). | Wait >1 hour after login and click **Refresh auto checks**. |
| **`SEC-M6`** | **RPC `auth.uid()` contract divergence:** `publish_weekly_stock_snapshot()` (`0004:657`) rejects `auth.uid() IS NULL` (requires user-scoped JWT client). `get_stock_update_status()` (`0004:596`) and `recompute_compliance_checks()` (`0004:821`) skip tenant checks when `auth.uid() IS NULL` (`service_role`). | Calling `publish_weekly_stock_snapshot()` with the Express admin client fails; forgetting `authorizeCapability` on any new `service_role` route calling the other two RPCs would bypass tenant isolation. | Call `admin.rpc('publish_weekly_stock_snapshot', ...)` with `service_role` → raises `'Authentication required.'`. |
| **`SEC-M7`** | **Live DB & cross-tenant runtime NOT verified:** No direct SQL CLI/DB URL in container, and no dedicated test accounts approved/created. | Applied migrations, live `pg_policies`, `prosecdef`/`proconfig`, bucket privacy, active `super_admin` row, and Pharmacy A vs B isolation remain unproven at runtime. | Run Section 5.3 SQL in Supabase SQL Editor and execute authenticated runtime smoke tests with separate accounts. |

### Low

| ID | Finding & Evidence | Notes / Reproduction |
| :--- | :--- | :--- |
| **`SEC-L1`** | **1-char slug mismatch:** `server/routeHelpers.ts:11` (`tests/phase2Helpers.test.ts:29`) accepts `'a'`, whereas `0001_initial_schema.sql:49` requires `length(slug) between 2 and 80`. | Submitting slug `'a'` passes Express validation and fails DB CHECK `23514`. |
| **`SEC-L2`** | **4 utility functions without `SET search_path`:** `public.set_updated_at` (`0001:19`), `public.prevent_log_mutation` (`0001:32`), `app_security.storage_pharmacy_id` (`0003:64`), `public.is_valid_production_https_url` (`0004:188`). | Non-`SECURITY DEFINER`, but Supabase Security Advisor flags `function_search_path_mutable`. |
| **`SEC-L3`** | **`.select('*')` on view:** `server/httpRoutes.ts:216` queries `public_pharmacy_profile` with `'*'` instead of explicit columns. | Safe today because view is allowlisted; explicit list adds defense-in-depth. |
| **`SEC-L4`** | **Public contact fields confirmation:** `public_pharmacy_profile` (`0002:547-548`) exposes `phone` and `email`. | Confirm business contact email/phone (not owner personal credentials) are intended public disclosures. |
| **`SEC-L5`** | **Trigger mode inconsistency:** `restrict_pharmacist_self_update()` (`0004:126`) uses `SECURITY DEFINER` + `auth.uid() IS NOT NULL`, whereas `restrict_compliance_verification` and `restrict_pharmacy_publication` use `SECURITY INVOKER` + `current_user`. | Aligning style improves maintainability and auditing clarity. |
| **`SEC-L6`** | **Minor UI/compliance quirks:** `PublicPharmacyView.tsx` omits `is_demo` badge (shown in directory), omits `legal_citation_note`, doesn't render `logo_path`/`image_path`, renders JSONB `operating_hours` object as `'Check at premises'` (`line 215`), omits `₹` on PTR/PTC (`lines 463-466`); `AdminCompliancePanel.tsx` doesn't sync `notesDraft` on `handleRecompute()`; `AdminDashboardShell.tsx:595` stops auto-updating slug after 1st char; `R13` is `is_manual_only = true` yet `recompute_compliance_checks` updates `R13.auto_data_present` (`0004:949`). | Non-security UX/data polish items. |
| **`SEC-L7`** | **Bootstrap script & `published_by` exposure:** `supabase/scripts/bootstrap-super-admin.ts` doesn't auto-load `.env` and cannot run from a browser-only Dashboard workflow. `GET /api/admin/pharmacies` (`httpRoutes.ts:448`) includes `published_by` UUID. | Confirm whether `super_admin` exists and whether `published_by` UUID should be returned to staff. |
| **`SEC-L8`** | **Swallowed public sub-query errors:** `GET /api/public/pharmacies/:slug` (`httpRoutes.ts:232-277`) maps query results via `?? []` without inspecting `.error` on `licencesRes`, `pharmacistsRes`, `medicinesRes`, `priceListsRes`, `hospitalRes`. | Transient DB error silently renders "No published drug licences" instead of an error state. |

---

## 5. Database Gap Analysis & Read-Only Live Inspection SQL

### 5.1 What Exists (Migrations `0001`–`0004`, File Evidence)
- **14 Base Tables** (`0001_initial_schema.sql`): `pharmacies`, `users`, `user_roles`, `pharmacists`, `drug_licences`, `medicines`, `medicine_batches`, `inventory_updates`, `published_stock`, `price_lists`, `hospital_pricing`, `compliance_items`, `compliance_logs`, `activity_logs`.
- **5 Composite Cross-Tenant FKs**: `medicine_batches_medicine_fk`, `published_stock_update_fk`, `published_stock_medicine_fk`, `hospital_pricing_medicine_fk`, `compliance_logs_item_pharmacy_fk`.
- **4 Append-Only Audit Triggers**: `trg_compliance_logs_no_update`, `trg_compliance_logs_no_delete`, `trg_activity_logs_no_update`, `trg_activity_logs_no_delete`.
- **6 Public-Safe Views** (`0002_rls_and_views.sql`): `public_pharmacy_profile`, `public_drug_licences`, `public_pharmacists`, `public_medicines_latest`, `public_hospital_pricing`, `public_price_lists` — **all** filter `p.is_published = true` and exclude `batch_number`, medicine `expiry_date`, `purchase_cost`, `supplier_name`, `low_stock_threshold`, `internal_notes`, raw `price_lists.file_path`, and `users`.
- **5 Private Storage Buckets** (`0003_storage_buckets.sql`): `pharmacy-logos`, `pharmacist-photos`, `medicine-images` (5 MB, JPEG/PNG/WebP), `price-list-docs` (10 MB, PDF/CSV/XLSX/XLS), `private-docs` (10 MB, PDF/JPEG/PNG/WebP) — all `public = false`, zero SVG/HTML/JS allowed, 13 RLS policies.
- **26 Functions & Triggers** (`0001`–`0004`): `20` `SECURITY DEFINER` with `set search_path = public`, `2` explicit `SECURITY INVOKER` with `set search_path = public`, `4` invoker helpers without `set search_path`.

### 5.2 Proposed Future Backward-Compatible Migrations (Described ONLY — NOT Created or Applied)
1. **Proposed `0005_security_hygiene_and_price_list_guard.sql`** (optional, requires user approval before creating):
   - Add `app_security.restrict_price_list_publication()` (`BEFORE INSERT`/`UPDATE` trigger on `public.price_lists`) to make `published_at`, `published_by`, `premises_confirmed_at`, and `premises_confirmed_by` system-managed just like `pharmacies` (fixes `SEC-M1`).
   - Tighten `app_security.storage_pharmacy_id(p_name)` to return `NULL` when `p_name` contains `..`, `\`, or more than one `/` segment (fixes `SEC-M4` at SQL layer).
   - Add `SET search_path = public` to `set_updated_at`, `prevent_log_mutation`, `storage_pharmacy_id`, and `is_valid_production_https_url` (fixes `SEC-L2`).
   - **Rollback note:** Drop `trg_restrict_price_list_publication_*` triggers and restore prior function definitions from `0001`/`0003`/`0004`.
2. **Proposed `0006_barcode_and_reminders.sql`** (only when reaching Phase 4, requires approval):
   - Add nullable `barcode_gtin text` column + index on `public.medicines` (non-breaking, never public by default).
   - Add `public.reminder_settings` (or columns on `pharmacies`) scoped by `pharmacy_id` with full RLS if email/in-app reminder preferences are requested.
   - **Rollback note:** Drop added column/table only if empty; additive-only so rollback leaves existing data untouched.

### 5.3 Read-Only SQL to Verify the Live Supabase Database
Paste into **Supabase Dashboard → SQL Editor** (100% read-only `SELECT` statements; modifies nothing) and share the output:

```sql
-- 1. Tables, RLS status & row counts estimate
select c.relname as table_name, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by c.relname;

-- 2. Columns & constraints (check manual_status, postal_code, slug)
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name in ('pharmacies', 'compliance_items', 'price_lists', 'user_roles')
order by table_name, ordinal_position;

select conname, conrelid::regclass as table_name, pg_get_constraintdef(oid) as definition
from pg_constraint
where connamespace = 'public'::regnamespace
order by table_name, conname;

-- 3. Views & view options (verify security_invoker absence/presence)
select c.relname as view_name, c.reloptions, pg_get_viewdef(c.oid, true) as view_sql
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'v'
order by c.relname;

-- 4. All RLS policies (public + storage.objects)
select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname in ('public', 'storage')
order by schemaname, tablename, policyname;

-- 5. Functions: prosecdef, search_path (proconfig), and execute privileges
select
  n.nspname as schema_name,
  p.proname as function_name,
  p.prosecdef as security_definer,
  p.proconfig as config_settings,
  has_function_privilege('anon', p.oid, 'execute') as anon_exec,
  has_function_privilege('authenticated', p.oid, 'execute') as auth_exec
from pg_proc p
join pg_namespace n on n.oid = p.relnamespace
where n.nspname in ('public', 'app_security')
order by n.nspname, p.proname;

-- 6. Triggers on public & auth.users
select event_object_schema, event_object_table, trigger_name, action_timing, event_manipulation
from information_schema.triggers
where event_object_schema in ('public', 'auth')
  and (event_object_schema = 'public' or trigger_name like '%auth_user%')
order by event_object_schema, event_object_table, trigger_name;

-- 7. Grants for anon & authenticated on public tables/views
select table_name, grantee, string_agg(privilege_type, ', ' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon', 'authenticated')
group by table_name, grantee
order by table_name, grantee;

-- 8. Storage buckets (verify public = false, limits, MIME allowlists)
select id, name, public, file_size_limit, allowed_mime_types
from storage.buckets
order by id;

-- 9. Current counts (does NOT expose personal data or secrets)
select
  (select count(*) from public.pharmacies) as pharmacies_total,
  (select count(*) from public.pharmacies where is_published = true) as pharmacies_published,
  (select count(*) from public.users) as users_total,
  (select count(*) from public.user_roles where role = 'super_admin' and is_active = true) as active_super_admins;
```

---

## 6. AI Studio Capability Check (Gemini & Runtime)

| Check Item | Verified Status | Details |
| :--- | :--- | :--- |
| Server-side Gemini capability flag | `VERIFIED` | `metadata.json:5` includes `"MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API"` |
| SDK package installed | `VERIFIED` | `@google/genai` version **`2.32.0`** installed in `node_modules` (declared `^2.4.0` in `package.json:15`) |
| `GEMINI_API_KEY` env var present | `VERIFIED` (boolean only) | Present (`true`) in server environment; **never** expose to `src/` |
| Node.js runtime | `VERIFIED` | `v22.24.0` |
| Recommended SDK pattern | `VERIFIED` (from `gemini-api` skill) | Server-side Express route calling `ai.interactions.create()` with `store: false`, structured JSON `response_format`. Never use deprecated `gemini-1.5-*`, `gemini-2.0-*`, or `gemini-pro`. |
| Image-capable models (medicine OCR/scanning) | `VERIFIED` (from `gemini-api` skill) | **Free-tier eligible / default:** `gemini-helium` (default basic/multimodal image+text), `gemini-3.5-flash-lite` (fast lightweight). **Paid-only (require paid key + `paid_model_flow` UI prompt):** `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-argon`. (Image-generation models are paid-only and NOT needed for medicine pack OCR.) |
| Quota & billing tier | **`NOT RUNTIME-VERIFIED` (UNKNOWN)** | Cannot inspect billing tier/RPM quota from inside the container without making a billed API call (disallowed in read-only Phase 0). Verify in Google AI Studio / Cloud Console billing panel before building Phase 3 scanner. |

---

## 7. Implementation Plan for Phases 1–5

### Pre-Phase 1 Blockers (Fix First!)
1. Confirm live Supabase DB state via Section 5.3 read-only SQL (and confirm an active `super_admin` exists).
2. Fix **`SEC-H1`** (`'pending'` → `'not_verified'` across `server/httpRoutes.ts`, `server/routeHelpers.ts`, `src/components/AdminCompliancePanel.tsx`, `src/types/portal.ts`, `tests/phase2Helpers.test.ts`).
3. Fix **`SEC-H2`** (`postal_code: postalCode ?? null` in `server/httpRoutes.ts:530` + optional 6-digit PIN field in `AdminDashboardShell.tsx`).
4. Fix **`SEC-L1`** (`SLUG_REGEX` min length `2`) and **`SEC-M5`** (`onAuthStateChange` token sync in `src/App.tsx`).
5. Fix **`SEC-H3`** (bundle `server.ts` for production `start` or confirm deployment runner).

### Reuse List (Keep & Extend — Do NOT Rebuild)
- Migrations `0001`–`0004` (only append additive migrations after approval).
- `server/authMiddleware.ts`, `server/authz.ts` (all 27 capabilities already defined!), `server/mediaAccess.ts`, `server/env.ts`, `server/supabase.ts`, `shared/siteUrl.ts`.
- `src/lib/{supabaseClient,api,router,siteConfig}.ts`, `src/components/{PublicHeader,PublicDirectoryView,PublicPharmacyView,AdminLoginView,AdminDashboardShell,AdminCompliancePanel,AdminActivityPanel,SetupRequiredView}.tsx`.
- `tests/{siteUrl,securityAuthz,phase2Helpers}.test.ts`.

### Phased Roadmap
- **Phase 1 — Foundation Fixes, Live DB Verification & Core Public Disclosure Polish**
  - Fix `SEC-H1`, `SEC-H2`, `SEC-H3`, `SEC-L1`, `SEC-M2`, `SEC-M5`, `SEC-L8`; apply approved `0005` hygiene migration if approved.
  - Polish `PublicPharmacyView` (`is_demo` badge, `legal_citation_note`, `operating_hours` JSONB formatting, `₹` prefix, logo/medicine image rendering, D9 public URL display) and optional **subtle, accessible, reduced-motion-safe 3D visual accent** on the public landing page.
  - Run live Supabase SQL checks + authenticated Pharmacy A vs B isolation tests.
- **Phase 2 — Complete Admin Operations Dashboard (D1–D10, H1–H6)**
  - Express routes + Admin UI tabs inside `AdminDashboardShell`:
    - Pharmacy profile editor (D1, D3, D4, D9, hours, map, logo upload).
    - Drug licences CRUD + publish (D2).
    - Pharmacists CRUD + photo upload + self-edit protection (D5–D7).
    - Medicines & private batches CRUD (D8).
    - Weekly stock draft & **user-scoped JWT** call to `publish_weekly_stock_snapshot()` RPC (never `service_role`!).
    - Price-list upload/publish/separate premises confirmation (R13).
    - Hospital pricing CRUD & publish toggle (H1–H6, hospital mode only).
    - Secure server-side upload endpoint (magic-byte + MIME + size + UUID filename).
    - QR generator & printable counter sheet gated by `canPrintQrForUrl` (D10).
    - Owner provisioning endpoint (`POST /api/admin/pharmacies/:pharmacyId/owners`) & staff management UI.
- **Phase 3 — Server-Side AI Medicine Scanner**
  - Express route (`POST /api/admin/scanner/extract`, auth + `medicines:write` + rate limit + image size/magic-byte check) calling `ai.interactions.create()` with `gemini-helium` (`store: false`, structured JSON schema).
  - Strictly **draft-assist / human-review only**: extracts brand, generic, manufacturer, strength, dosage form, batch/expiry (private batch draft ONLY) — user must verify and save; never fabricates values or auto-publishes; never exposes Gemini key to browser.
- **Phase 4 — Barcode, Bulk Import & Weekly Reminders**
  - Barcode/GTIN lookup helper (with optional approved `0006` migration).
  - Safe CSV/XLSX bulk import with preview, row-level validation, dry-run diff, and strict batch-vs-public column separation.
  - Weekly stock reminder banners/digest based on `get_stock_update_status()` (7-day IST cycle; optional email integration if configured).
- **Phase 5 — Automated Security, Cross-Tenant & Production Readiness Suite**
  - Authenticated E2E tests (Playwright) covering Pharmacy A vs B isolation, all 4 roles, Storage privacy, unpublished hiding, compliance guard, weekly publish excluding expired batches.
  - Production `SITE_URL` cutover check, rate limiting, baseline CSP/security headers, final accessibility/mobile pass.

### Key Risks
1. **Unverified live DB drift** — If the SQL pasted in Supabase Dashboard differed even slightly from repo files, runtime queries could fail or weaken RLS.
2. **Accidental `service_role` bypass** — Every new admin route in Phase 2 must call `authorizeCapability()` before using the admin client (or use a user-scoped JWT client for RPCs like `publish_weekly_stock_snapshot`).
3. **Regulatory overstatement** — Keep copy strictly factual ("self-disclosed / published by pharmacy", never "government-verified" or "certified compliant").
4. **Quota/billing surprises** — Confirm Gemini billing tier before enabling the Phase 3 AI scanner for multiple pharmacies.

---

*Phase 0 audit complete. Zero application code, schema, data, policy, secret, or setting changes were made.*

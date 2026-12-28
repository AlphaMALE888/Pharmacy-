# Phase 1 Deliverable: Architecture Plan, File Structure, Schema, RLS & Setup Requirements

> **Required Disclaimer:** Configured against the recorded pharmacy disclosure checklist. Final statutory compliance must be verified with the competent authority.

---

## 1. Approved Runtime Architecture

The approved stack is **Express 4 (`server.ts`) + Vite 8 + React 19 + TypeScript + Tailwind CSS v4 + Supabase (PostgreSQL, Auth, Storage)**, deployed to Cloud Run via `npm run build` and `node server.ts`.

- Express 4 (`server.ts`) handles:
  - Server-side rendered HTML `<head>` injection for public routes (`/`, `/about`, `/pharmacist`, `/medicines`, `/hospital-pricing`, `/contact`, `/compliance`, and `/p/:slug/*`) including per-page `<title>`, meta description, canonical URL, Open Graph tags, `Pharmacy` JSON-LD built strictly from configured values, `/sitemap.xml`, and `/robots.txt` (excluding `/admin`).
  - All authenticated `/api/admin/*` routes and public allowlisted `/api/public/*` routes on the Node runtime.
  - HTTP-only, `Secure`, `SameSite=None; Partitioned` session cookies, CSRF Origin verification, security headers / CSP, and rate limiting on auth & public search.
  - Server-side Supabase Auth + Postgres + Storage integration (zero service-role key or private credentials ever shipped to browser bundles).
- React 19 + Tailwind CSS v4 renders both the calm editorial public site and the denser admin dashboard using shared design tokens (`Source Serif 4` + `Source Sans 3`, WCAG AA validated palette).
- **Supabase** is used exclusively for PostgreSQL, Auth, and Storage. **Firebase / Firestore will NOT be provisioned.**
- All pharmacy disclosure, hospital pharmacy, admin dashboard, inventory, pharmacist, weekly stock publishing, QR code, and compliance centre features are preserved in full.

---

## 2. Planned File Structure

```text
/
├── .env.example                          # Placeholder env vars only (no secrets)
├── index.html                            # Base HTML shell (server injects per-page SEO)
├── metadata.json                         # App name & description
├── package.json
├── server.ts                             # Express entry point (SSR meta, APIs, security headers, vite dev middleware)
├── supabase/
│   ├── PHASE1_PLAN.md                    # This document
│   ├── migrations/
│   │   ├── 0001_initial_schema.sql       # All 14 multi-tenant tables, FKs, trigram indexes, append-only triggers
│   │   ├── 0002_rls_and_views.sql        # RBAC helpers, RLS policies, anon REVOKE, 6 public-safe views
│   │   ├── 0003_storage_buckets.sql      # Private-by-default buckets + tenant-prefix RLS policies
│   │   └── 0004_security_functions.sql   # Triggers, compliance auto-checks, IST 7-day status, atomic snapshot RPC
│   └── scripts/                          # Added in Phase 2 & 8
│       ├── create-super-admin.ts         # One-time CLI bootstrap reading creds at runtime (no default password)
│       └── seed-demo.ts                  # Opt-in DEMO-labelled pharmacy (non-indexed, ALLOW_DEMO_SEED=true only)
├── shared/
│   ├── types.ts                          # Strict TS types/enums for entities, roles, API contracts
│   ├── requirements.ts                   # Authoritative R1–R13 & H1–H6 register definitions
│   ├── schemas.ts                        # Zod validation schemas shared between server & client
│   └── contrast.ts                       # Pure WCAG AA colour contrast validator (unit-tested)
├── server/
│   ├── env.ts                            # Strict env validation & Supabase configuration state detection
│   ├── supabase.ts                       # Server-only Supabase clients (user-scoped & admin service role)
│   ├── auth.ts                           # Cookie session, RBAC guards, CSRF check, login rate limiter
│   ├── security.ts                       # CSP headers, magic-byte file validator, CSV formula sanitizer
│   ├── seo.ts                            # HTML meta/OG/JSON-LD injection, sitemap.xml, robots.txt
│   └── routes/
│       ├── public.ts                     # /api/public/* (allowlisted views only + rate limit)
│       ├── media.ts                      # /api/media/:bucket/:pharmacyId/:file (verifies published status)
│       ├── admin-auth.ts                 # Login, logout, password reset, session check
│       ├── admin-pharmacy.ts             # Profile, licences, website settings, hospital mode, users
│       ├── admin-pharmacists.ts          # Pharmacists CRUD, photo upload, change history
│       ├── admin-medicines.ts            # Medicines, batches, CSV import (atomic) & export (sanitized)
│       ├── admin-stock.ts                # Weekly draft, diff summary, publish snapshot, overdue status
│       ├── admin-pricing.ts              # Price lists (online vs premises), hospital PTR/PTC records
│       ├── admin-compliance.ts           # Checklist, manual verify, pharmacist notes, PDF/CSV export
│       └── admin-qr.ts                   # Self-hosted QR PNG (>=1024px) & printable A4 PDF generator
├── src/
│   ├── index.css                         # Tailwind v4 + CSS variable design tokens
│   ├── main.tsx
│   ├── App.tsx                           # Router separating public (/ & /p/:slug/*), setup screen, & /admin/*
│   ├── components/
│   │   ├── ui/                           # Shared buttons, inputs, tables, badges, modals, toasts, skeletons
│   │   ├── PublicLayout.tsx              # Header, footer (R1–R6 + stock date + compliance link), nav
│   │   └── AdminLayout.tsx               # Sidebar, top bar, breadcrumbs, overdue banner, role-gated links
│   ├── pages/
│   │   ├── SetupRequired.tsx             # Shown honestly when Supabase env vars are missing (no fake data)
│   │   ├── public/                       # Home, About, Pharmacist, Medicines, HospitalPricing, Contact, Compliance, NotFound
│   │   └── admin/                        # Login, Overview, Profile, Pharmacists, Medicines, WeeklyStock, PriceLists, HospitalPricing, QRCode, Compliance, Settings, UsersActivity
│   └── lib/
│       └── api.ts                        # Typed fetch wrapper sending credentials + CSRF header
└── tests/                                # Pure logic unit tests (node:test via npx tsx --test)
```

---

## 3. Database Migrations Delivered

| File | Summary |
|---|---|
| `supabase/migrations/0001_initial_schema.sql` | Creates `pgcrypto` & `pg_trgm`; 14 tenant tables (`pharmacies`, `users`, `user_roles`, `pharmacists`, `drug_licences`, `medicines`, `medicine_batches`, `inventory_updates`, `published_stock`, `price_lists`, `hospital_pricing`, `compliance_items`, `compliance_logs`, `activity_logs`); UUID PKs; composite same-tenant FKs (with `ON DELETE SET NULL (medicine_id)` on `hospital_pricing`); `numeric(12,2)` for prices; trigram GIN search indexes; append-only triggers blocking UPDATE/DELETE on audit logs. |
| `supabase/migrations/0002_rls_and_views.sql` | Private `app_security` schema helpers; revokes ALL direct access from `anon` on all 14 base tables; revokes unneeded `TRUNCATE`/`REFERENCES`/`TRIGGER` and direct snapshot/log mutation privileges from `authenticated`; enables RLS enforcing the exact Section 6 matrix (`super_admin`, `pharmacy_owner`, `pharmacist`, `inventory_manager`); forces publishing exclusively through `publish_weekly_stock_snapshot()`; creates 6 explicit column-allowlisted views stripping all private fields. |
| `supabase/migrations/0003_storage_buckets.sql` | Creates 5 private-by-default buckets (`pharmacy-logos`, `pharmacist-photos`, `medicine-images`, `price-list-docs`, `private-docs`); blocks SVG/HTML/executables; enforces 5 MB image / 10 MB document caps; requires `<pharmacy_id>/` prefix on every path with tenant-scoped RLS policies. |
| `supabase/migrations/0004_security_functions.sql` | Triggers blocking self role-escalation, self `users.is_active`/`email` tampering, pharmacist reassignment/active-status tampering, and non-owner compliance verification; auto-seeds R1–R13 & H1–H6 rows per pharmacy; resets verified items to `needs_review` on data/price-list changes (with cascade-delete guard); computes weekly stock status at request time in `Asia/Kolkata` (7-day cycle); atomic `publish_weekly_stock_snapshot()` RPC excluding expired batches; tenant-guarded `recompute_compliance_checks()` RPC; revokes `EXECUTE` on internal/trigger functions. |

---

## 4. Security Safeguards Built Into the Schema

- **Zero anonymous base-table access:** `anon` is revoked on all 14 tables and may only query allowlisted public views.
- **Zero private field leakage:** Batch numbers, expiry dates, thresholds, supplier names, purchase costs, internal notes, and user records are structurally absent from `published_stock` and every public view.
- **RPC-gated publishing:** Direct client writes to `published_stock` and setting `inventory_updates.status = 'published'` are revoked/blocked so weekly publishing must execute through `publish_weekly_stock_snapshot()`.
- **Cross-tenant isolation:** Every tenant table carries `pharmacy_id`, child tables use composite foreign keys `(id, pharmacy_id)`, storage paths enforce leading UUID tenant prefix, and all `SECURITY DEFINER` RPCs verify caller membership inside the function body.
- **Privilege escalation blocked at DB layer:** Both RLS policies AND `BEFORE UPDATE` triggers prevent users from changing their own role/permissions, account status/email, pharmacist assignment, or compliance verification status.
- **Append-only audit trail:** `activity_logs` and `compliance_logs` reject `UPDATE` and `DELETE` via both privilege revocation and triggers.
- **Non-blocking hospital PTR/PTC validation:** Negative prices are rejected by `CHECK (>= 0)`, while `PTR > PTC` is permitted at the database layer so the UI warns without blocking.
- **Separate online vs. premises tracking:** `price_lists.published_at` and `price_lists.premises_confirmed_at` are independent columns; inserting a new price list resets R13 to `needs_review`.
- **No unverified defaults:** Mandatory pharmacy fields remain `NULL` until supplied; no pre-filled credentials, licence numbers, order citations, or fake stock data exist.

---

## 5. Required Credentials & External Setup

Add these values in **AI Studio → Settings → Secrets** (never paste them in chat or source code). Do **not** use `NEXT_PUBLIC_` variables in this Vite + Express project.

### Backend (Express server only)

| Variable | Where to find it | Requirement |
|---|---|---|
| `SUPABASE_URL` | Supabase Dashboard → Project Settings → API → Project URL | Required when connecting Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Dashboard → Project Settings → API → `service_role` key | **Server only** (never sent to browser bundles or GitHub) |
| `SITE_URL` | Your production HTTPS domain (e.g., `https://pharmacy.example.in`) | **Optional in local dev** (uses request origin or `http://localhost:5173`); **mandatory before production deployment** for canonical URLs & permanent QR codes |

### Frontend (Vite client)

| Variable | Where to find it | Requirement |
|---|---|---|
| `VITE_SUPABASE_URL` | Supabase Dashboard → Project Settings → API → Project URL | Required when connecting Supabase |
| `VITE_SUPABASE_ANON_KEY` | Supabase Dashboard → Project Settings → API → `anon`/publishable key | Required when connecting Supabase (safe only with RLS enabled) |
| `VITE_SITE_URL` | Optional — production HTTPS domain if needed by frontend code | **Optional in local dev** (falls back to `window.location.origin` or `http://localhost:5173`); never used for permanent QR codes on localhost/preview |

> **Local development guard (`shared/siteUrl.ts`, `server/env.ts`, `src/lib/siteConfig.ts`):** When `SITE_URL` / `VITE_SITE_URL` are left blank during development, the app resolves redirects using the actual request/browser origin (or `http://localhost:5173`). Canonical SEO tags and permanent printable QR codes remain **disabled** until a real non-local `https://` domain is configured.

Optional (app stays functional without these):
- **Email provider / SMTP:** Configured in Supabase Auth settings for password reset emails; without it, in-app reminders continue to work.
- **Embedded map URL:** Supplied per pharmacy in Profile settings; without it, Contact page shows a plain Google Maps search link requiring no API key.

---

## 6. Section 12 Testing Checklist (Initial Status)

| # | Test | Phase 1 Status |
|---|---|---|
| 1 | Public pages load without login (R1–R8) | Not run (UI built in Phase 5) |
| 2 | Admin routes & APIs reject signed-out users | Not run (Phase 2) |
| 3 | Role permissions match §6 including direct API calls | Not run (Phase 2; RLS authored in `0002`) |
| 4 | Medicine CRUD, archive & restore persist | Not run (Phase 4) |
| 5 | Draft isolation, publish timestamp & 7-day overdue | Not run (Phase 4; RPC authored in `0004`) |
| 6 | Retail mode hides hospital fields/pages/checklist | Not run (Phases 5–7) |
| 7 | Hospital mode shows H1–H6 & PTR/PTC | Not run (Phase 6) |
| 8 | QR code URL, PNG >= 1024px & A4 PDF | Not run (Phase 7) |
| 9 | Public responses omit private fields | Not run (Phase 5; views authored in `0002`) |
| 10 | Pharmacy A cannot access Pharmacy B data/files | Not run (Phase 2; policies authored in `0002`/`0003`) |
| 11 | Layouts at 360px, 768px & 1440px | Not run (Phases 3–5) |
| 12 | Data survives redeployment | Not run (requires live Supabase) |
| 13 | Empty, loading & error states | Not run (Phases 3–5) |
| 14 | CSV import rejects bad rows atomically | Not run (Phase 4) |

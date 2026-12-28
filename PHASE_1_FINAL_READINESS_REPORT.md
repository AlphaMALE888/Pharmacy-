# Phase 1 Final Pre-Execution Audit & Readiness Report

**Project:** Pharmacy Disclosure Website and Admin Dashboard (Uttar Pradesh, India)  
**Architecture:** Express 4 + Vite 8 + React 19 + TypeScript + Tailwind CSS v4 + Supabase (PostgreSQL 15+, Auth, Storage)  
**Audit Date:** 2026-12-25  
**Database Execution Status:** **NOT EXECUTED** (no SQL run against Supabase or any remote/production database; no migrations applied; Phase 2 not started)  
**Local PostgreSQL Runtime Status:** **NOT VERIFIED** (`psql`, `postgres`, `initdb`, `pg_isready`, `docker`, `podman`, `supabase`, and `sqlite3` are not installed in this environment)

---

## 1. Executive Summary

All four Phase 1 database migrations (`0001_initial_schema.sql` through `0004_security_functions.sql`), server-side authorization modules (`server/authz.ts`, `server/mediaAccess.ts`, `server/env.ts`), URL validation (`shared/siteUrl.ts`), client configuration (`src/lib/siteConfig.ts`), and the one-time Super Admin bootstrap script (`supabase/scripts/bootstrap-super-admin.ts`) have completed static security and structural auditing.

- **Blocking defects found:** **0**
- **Files modified in this final audit pass:** None (only this report file was created)
- **Automated unit, authz, and static SQL tests:** **19/19 passed** (`0` failed)
- **TypeScript type-check (`tsc --noEmit`):** **PASSED**
- **Production Vite build (`compile_applet`):** **PASSED**
- **Frontend secret/env leakage check:** **0** runtime references to `SUPABASE_SERVICE_ROLE_KEY` in `src/`; **0** `NEXT_PUBLIC_` references anywhere in `src/`, `server/`, or `shared/`
- **Execution Readiness Verdict:** **READY FOR USER APPROVAL & STAGING/FRESH SUPABASE EXECUTION**, followed immediately by mandatory live PostgreSQL/Supabase runtime verification tests under `authenticated`, `anon`, and `service_role` sessions before starting Phase 2.

> **Disclaimer:** This report reflects static SQL inspection, unit/authorization tests, TypeScript checking, and production build validation only. Live PostgreSQL/Supabase trigger, RLS, Storage, and Auth execution behavior has **not** been tested yet because no database engine is available in this container and no remote SQL execution is permitted.

---

## 2. All Four Migration Audit Results

Migration order: `0001_initial_schema.sql` → `0002_rls_and_views.sql` → `0003_storage_buckets.sql` → `0004_security_functions.sql` (run once in order on a fresh Supabase database).

| File | Lines | Bytes | Balanced `()` | Quotes Closed | `$$` Pairs Balanced | Destructive SQL | `NEXT_PUBLIC_` | Status |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `0001_initial_schema.sql` | 557 | 25,676 | Yes (`0`) | Yes | Yes (`2`) | `0` | `0` | **PASS (Static)** |
| `0002_rls_and_views.sql` | 714 | 24,900 | Yes (`0`) | Yes | Yes (`5`) | `0` | `0` | **PASS (Static)** |
| `0003_storage_buckets.sql` | 185 | 6,155 | Yes (`0`) | Yes | Yes (`1`) | `0` | `0` | **PASS (Static)** |
| `0004_security_functions.sql` | 1,021 | 41,680 | Yes (`0`) | Yes | Yes (`18`) | `0` | `0` | **PASS (Static)** |

### Key Structural & Integrity Checks
- **Tenant Root & Isolation:** All 14 base tables are UUID-keyed and scoped via `pharmacy_id` (with `user_roles.pharmacy_id` strictly `NULL` only for global `super_admin`, enforced by `user_roles_super_admin_scope_chk`, and `activity_logs.pharmacy_id` nullable only for global events such as bootstrap).
- **Composite Foreign Keys (5/5 verified):** Prevent cross-tenant child-to-parent linkage across all tenant sub-relations:
  1. `medicine_batches_medicine_fk`: `(medicine_id, pharmacy_id) -> medicines(id, pharmacy_id)` (`ON DELETE CASCADE`)
  2. `published_stock_update_fk`: `(inventory_update_id, pharmacy_id) -> inventory_updates(id, pharmacy_id)` (`ON DELETE CASCADE`)
  3. `published_stock_medicine_fk`: `(medicine_id, pharmacy_id) -> medicines(id, pharmacy_id)` (`ON DELETE CASCADE`)
  4. `hospital_pricing_medicine_fk`: `(medicine_id, pharmacy_id) -> medicines(id, pharmacy_id)` (`ON DELETE SET NULL (medicine_id)`)
  5. `compliance_logs_item_pharmacy_fk`: `(compliance_item_id, pharmacy_id) -> compliance_items(id, pharmacy_id)` (`ON DELETE CASCADE`)
- **Append-Only Audit Tables (4/4 triggers verified):**
  - `trg_compliance_logs_no_update` (`BEFORE UPDATE ON compliance_logs`)
  - `trg_compliance_logs_no_delete` (`BEFORE DELETE ON compliance_logs`)
  - `trg_activity_logs_no_update` (`BEFORE UPDATE ON activity_logs`)
  - `trg_activity_logs_no_delete` (`BEFORE DELETE ON activity_logs`)
  - Reinforced by `REVOKE UPDATE, DELETE ON public.compliance_logs, public.activity_logs FROM authenticated`.
- **Pricing Precision & Constraints:** `numeric(12, 2)` for `purchase_cost`, `ptr`, `ptc` (non-negative `CHECK >= 0`; `PTR > PTC` allowed at DB level so the app can warn without blocking).
- **Idempotency Note:** Extensions (`pgcrypto`, `pg_trgm`), `app_security` schema, `CREATE OR REPLACE FUNCTION/VIEW`, `ENABLE ROW LEVEL SECURITY`, storage bucket upserts (`ON CONFLICT DO UPDATE`), and `REVOKE`/`GRANT` statements are idempotent. `CREATE TABLE`/`INDEX`/`POLICY`/`TRIGGER` statements omit `IF NOT EXISTS` and are designed to run once in order on a fresh database.
- **No Destructive SQL:** Zero `DROP`, `TRUNCATE` statements (only `REVOKE TRUNCATE ... FROM authenticated`), or `DELETE FROM` operations across all four migrations.

---

## 3. R1–R13 and H1–H6 Requirement Coverage

| Req ID | Requirement | Schema / View / Function Support | Manual vs. Auto | Status |
| :--- | :--- | :--- | :--- | :---: |
| **R1** | Pharmacy name | `pharmacies.name` (nullable until configured), `public_pharmacy_profile.name`, `recompute_compliance_checks` `R1` | Auto + Manual verify | Covered |
| **R2** | Drug licence(s) | `drug_licences` (multi-row, `is_published`), `public_drug_licences`, `trg_licence_review_on_change` | Auto + Manual verify | Covered |
| **R3** | Licence holder name | `pharmacies.licence_holder_name`, `public_pharmacy_profile`, `recompute_compliance_checks` `R3` | Auto + Manual verify | Covered |
| **R4** | Premises address | `pharmacies.address_line1..postal_code`, `public_pharmacy_profile`, `recompute_compliance_checks` `R4` | Auto + Manual verify | Covered |
| **R5** | Pharmacist name | `pharmacists.full_name` (multi-row, `is_active`, `is_published`), `public_pharmacists` | Auto + Manual verify | Covered |
| **R6** | Pharmacist registration number | `pharmacists.registration_number`, `registration_council`, `public_pharmacists` | Auto + Manual verify | Covered |
| **R7** | Recent pharmacist photo | `pharmacists.photo_path`, `photo_captured_at`, private bucket `pharmacist-photos` (5 MB max) | Auto + Manual verify | Covered |
| **R8** | Public medicine stock | `medicines` + private `medicine_batches` + public-safe snapshot `published_stock` + `public_medicines_latest` (gated by `p.is_published = true`) | Auto + Manual verify | Covered |
| **R9** | Weekly stock updates (IST 7-day cycle) | `inventory_updates`, `publish_weekly_stock_snapshot()`, `get_stock_update_status()` (`Asia/Kolkata`, excludes expired batches) | Auto + Manual verify | Covered |
| **R10** | Public access without login | 6 allowlisted public views granted to `anon` with `p.is_published = true`; `page_visibility` check in `R10` | Auto + Manual verify | Covered |
| **R11** | Physical counter URL/QR confirmation | `compliance_items` seeded with `is_manual_only = true` | **Manual only** | Covered |
| **R12** | QR code for production URL | `pharmacies.public_url`, `qr_last_generated_url`, `qr_generated_at`, `is_valid_production_https_url()` (blocks localhost/RFC1918/preview) | Auto + Manual verify | Covered |
| **R13** | Manufacturer/importer price-list info | `price_lists` (`published_at` online vs. separate `premises_confirmed_at` physical), `public_price_lists` (`has_document`), `trg_price_list_review_on_insert` | **Manual premises check** | Covered |
| **H1** | Hospital mode: manufacturer | `hospital_pricing.manufacturer_name`, `public_hospital_pricing` | Auto + Manual verify | Covered |
| **H2** | Hospital mode: brand | `hospital_pricing.brand_name`, `public_hospital_pricing` | Auto + Manual verify | Covered |
| **H3** | Hospital mode: generic | `hospital_pricing.generic_name`, `public_hospital_pricing` | Auto + Manual verify | Covered |
| **H4** | Hospital mode: PTR | `hospital_pricing.ptr numeric(12,2) check (>= 0)`, `public_hospital_pricing` | Auto + Manual verify | Covered |
| **H5** | Hospital mode: PTC | `hospital_pricing.ptc numeric(12,2) check (>= 0)`, `public_hospital_pricing` | Auto + Manual verify | Covered |
| **H6** | Hospital mode: published pricing page | `pharmacies.pharmacy_type = 'hospital'`, `hospital_pricing_published`, `public_hospital_pricing` | Auto + Manual verify | Covered |

*No fake licence numbers, registrations, credentials, addresses, medicines, prices, or legal compliance claims are seeded anywhere in the migrations.*

---

## 4. RLS and Role-Permission Matrix

- **RLS Enabled:** **14/14** base tables (`MISSING_RLS: []`).
- **Anonymous Base-Table Access Revoked:** **14/14** base tables (`MISSING_ANON_REVOKE: []`).
- **Privilege Hardening (`authenticated`):** `TRUNCATE`, `REFERENCES`, `TRIGGER` revoked on all tables; `UPDATE`, `DELETE` revoked on `compliance_logs` & `activity_logs`; `DELETE` revoked on `inventory_updates`, `published_stock`, `compliance_items`; `INSERT`, `UPDATE` revoked on `published_stock`.

| Table | `anon` | `super_admin` | `pharmacy_owner` | `pharmacist` | `inventory_manager` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `pharmacies` | None | SELECT / INSERT (unpublished only via client) / UPDATE / DELETE | SELECT / UPDATE (own; publish toggle allowed; metadata blocked) | SELECT (own) | SELECT (own) |
| `users` | None | SELECT / INSERT / UPDATE | SELECT (own + pharmacy users) / UPDATE (self non-privileged) | SELECT / UPDATE (self non-privileged) | SELECT / UPDATE (self non-privileged) |
| `user_roles` | None | Full CRUD | SELECT / INSERT / UPDATE / DELETE (own pharmacy, **non-self**, non-`super_admin`) | SELECT (own) | SELECT (own) |
| `pharmacists` | None | Full CRUD | Full CRUD (own) | SELECT / UPDATE (own linked; `is_published`, `is_active`, `linked_user_id`, `display_order`, `pharmacy_id` blocked) | SELECT (own) |
| `drug_licences` | None | Full CRUD | Full CRUD (own) | SELECT (own) | SELECT (own) |
| `medicines` | None | Full CRUD | Full CRUD (own) | SELECT / INSERT / UPDATE (own) | SELECT / INSERT / UPDATE (own) |
| `medicine_batches` | None | Full CRUD | Full CRUD (own) | Full CRUD (own) | Full CRUD (own) |
| `inventory_updates` | None | SELECT / draft INSERT & UPDATE (publish via RPC only) | SELECT / draft INSERT & UPDATE (publish via RPC only) | SELECT / draft INSERT & UPDATE (publish via RPC only) | SELECT / draft INSERT & UPDATE (publish via RPC only; RPC requires `can_publish_weekly_stock = true`) |
| `published_stock` | None | SELECT (writes via RPC only) | SELECT (own; writes via RPC only) | SELECT (own; writes via RPC only) | SELECT (own; writes via RPC only) |
| `price_lists` | None | Full CRUD | Full CRUD (own) | SELECT / draft INSERT & UPDATE (`published_at`/`premises_confirmed_at` must be NULL) | SELECT / draft INSERT & UPDATE (`published_at`/`premises_confirmed_at` must be NULL) |
| `hospital_pricing` | None | Full CRUD | Full CRUD (own) | SELECT / draft INSERT & UPDATE (`is_published = false`) | SELECT / draft INSERT & UPDATE (`is_published = false`) |
| `compliance_items` | None | SELECT / INSERT / UPDATE (9 system/immutable fields blocked) | SELECT / INSERT / UPDATE (own; 9 system/immutable fields blocked) | SELECT / UPDATE **`internal_notes` only** (12 other fields blocked) | SELECT (own) |
| `compliance_logs` | None | SELECT / INSERT (append-only) | SELECT / INSERT (own, append-only) | SELECT / INSERT (own, append-only) | SELECT (own) |
| `activity_logs` | None | SELECT (all) / INSERT (append-only) | SELECT (own pharmacy) / INSERT (append-only) | SELECT (own rows) / INSERT (append-only) | SELECT (own rows) / INSERT (append-only) |

### Server-Side Authorization Parity (`server/authz.ts`)
- `authorizeCapability()` — rejects unauthenticated (`401`), inactive (`403`), and cross-tenant (`403`) requests; covers all 27 capabilities including `'pharmacy:publish'`.
- `validatePharmacistProfilePatch()` — mirrors `restrict_pharmacist_self_update()`.
- `validateComplianceItemPatch()` — mirrors `restrict_compliance_verification()`.
- `validatePharmacyProfilePatch()` — mirrors `restrict_pharmacy_publication()` (`UPDATE`).
- `validatePharmacyCreatePayload()` — mirrors `restrict_pharmacy_publication()` (`INSERT`).
- `authorizeOwnerProvisioning()` — restricts owner provisioning to active `super_admin`.

---

## 5. Public View and Storage Security Verification

### Public Views (`0002_rls_and_views.sql`)
All 6 public views are granted `SELECT` to `anon, authenticated` and enforce **`p.is_published = true`**. None expose batch numbers, medicine expiry dates, low-stock thresholds, supplier names, purchase costs, internal notes, raw `file_path`, or user credentials.

| View | Requires `p.is_published = true` | Additional Gate Conditions | Private Column Check |
| :--- | :---: | :--- | :--- |
| `public_pharmacy_profile` | **Yes** | Projects `is_published`, `published_at`, `last_stock_published_at` | Clean (`[]`) |
| `public_drug_licences` | **Yes** | `dl.is_published = true` | Clean (`expiry_date` is drug licence expiry, required by R2) |
| `public_pharmacists` | **Yes** | `ph.is_active = true AND ph.is_published = true` | Clean (`[]`) |
| `public_medicines_latest` | **Yes** | Latest `published` update, `m.is_archived = false AND m.show_publicly = true`, `public_quantity` masked unless `p.show_public_quantities = true` | Clean (`[]`) |
| `public_hospital_pricing` | **Yes** | `p.pharmacy_type = 'hospital' AND p.hospital_pricing_published = true AND hp.is_published = true` | Clean (`[]`) |
| `public_price_lists` | **Yes** | `pl.status = 'published'`; exposes boolean `has_document` (raw `file_path` omitted) | Clean (`pl.file_path` used only inside `(pl.file_path is not null) as has_document`) |

*Note: `logo_path`, `photo_path`, and `image_path` appear in public views as internal keys only; because all storage buckets are private (`public = false`), raw bucket URL guessing fails. Phase 2+ media endpoints will enforce `server/mediaAccess.ts` (short-lived 60s signed URLs, UUID folder match, traversal/SVG/HTML rejection).*

### Storage Buckets (`0003_storage_buckets.sql`)

| Bucket | `public` | Max Size | Allowed MIME Types | Policies (all `TO authenticated`, scoped by leading `<pharmacy_id>/`) |
| :--- | :---: | :---: | :--- | :--- |
| `pharmacy-logos` | `false` | 5 MB | JPEG, PNG, WebP | SELECT (member), INSERT (owner), DELETE (owner) |
| `pharmacist-photos` | `false` | 5 MB | JPEG, PNG, WebP | SELECT (member), INSERT (owner/pharmacist), DELETE (owner) |
| `medicine-images` | `false` | 5 MB | JPEG, PNG, WebP | SELECT (member), INSERT (member), DELETE (owner) |
| `price-list-docs` | `false` | 10 MB | PDF, CSV, XLSX, XLS | SELECT (member), INSERT (member), DELETE (owner) |
| `private-docs` | `false` | 10 MB | PDF, JPEG, PNG, WebP | ALL (owner / super_admin only) |

- No SVG, HTML, or executable MIME types allowed.
- No `UPDATE` policy on the four public-asset buckets prevents in-place overwrite of previously approved objects (clients upload immutable UUID-named files and owners delete superseded files).

---

## 6. Publication Guard INSERT / UPDATE Verification

**Function:** `app_security.restrict_pharmacy_publication()` (`0004_security_functions.sql:276–346`)  
**Mode:** `SECURITY INVOKER`, `set search_path = public`  
**Privileges:** `REVOKE ALL ... FROM public, anon, authenticated` (`0004:1010`)  
**Triggers Attached:**
- `trg_restrict_pharmacy_publication_insert` (`BEFORE INSERT ON public.pharmacies`, `0004:348–350`)
- `trg_restrict_pharmacy_publication` (`BEFORE UPDATE ON public.pharmacies`, `0004:352–354`)

| Operation | Role / Context | Rule Enforced (Static Analysis) | Result |
| :--- | :--- | :--- | :---: |
| `INSERT` | `authenticated` (incl. Super Admin) or `anon` | Rejects `is_published IS DISTINCT FROM false`, rejects `published_at IS NOT NULL`, rejects `published_by IS NOT NULL`; explicitly normalizes `is_published := false`, `published_at := null`, `published_by := null`. | **PASS (Static)** |
| `INSERT` | `service_role` / table owner | If `is_published = true`, sets `published_at := coalesce(new.published_at, timezone('utc', now()))` and `published_by := auth.uid()` when null & available. If `is_published = false`, clears both to `NULL`. | **PASS (Static)** |
| `UPDATE` | `authenticated` / `anon` (incl. Owner & Super Admin) | Unconditionally rejects any direct change to `published_at` or `published_by`. | **PASS (Static)** |
| `UPDATE` | `authenticated` non-owner | Rejects any change to `is_published` via `app_security.has_pharmacy_role(old.id, array['pharmacy_owner'])`. | **PASS (Static)** |
| `UPDATE` | `authenticated` Owner / Super Admin (`false -> true`) | Automatically sets `published_at := timezone('utc', now())` and `published_by := auth.uid()`. | **PASS (Static)** |
| `UPDATE` | `authenticated` Owner / Super Admin (`true -> false`) | Automatically clears `published_at := null` and `published_by := null`. | **PASS (Static)** |
| `UPDATE` | `authenticated` Owner / Super Admin (unchanged `is_published`) | Preserves `old.published_at` and `old.published_by`. | **PASS (Static)** |
| `UPDATE` | `service_role` / FK `ON DELETE SET NULL` | Preserves trusted admin provisioning and allows `published_by` FK `ON DELETE SET NULL` without error. | **PASS (Static)** |

**Trigger Execution Order on `public.pharmacies`:**
- `INSERT`: `BEFORE INSERT` (`trg_restrict_pharmacy_publication_insert`) → constraints/FK/`pharmacies_publish_chk` → RLS `WITH CHECK` (`pharmacies_insert_super_admin`) → `AFTER INSERT` (`trg_pharmacy_seed_compliance`).
- `UPDATE`: RLS `USING` (`pharmacies_update_owner`) → `BEFORE UPDATE` alphabetical: (1) `trg_pharmacies_updated_at` (`updated_at` only), (2) `trg_restrict_pharmacy_publication` (publication fields only) → constraints/FK/`pharmacies_publish_chk` → RLS `WITH CHECK` → `AFTER UPDATE` (`trg_pharmacy_review_on_change`).

---

## 7. Compliance Function and Trigger Verification

- **Function Security Inventory (26 functions total across `0001`–`0004`):**
  - **`SECURITY DEFINER`:** **20/20** locked with `set search_path = public` (`5` in `0002`, `15` in `0004`).
  - **`SECURITY INVOKER` (explicit):** **2/2** locked with `set search_path = public`:
    1. `app_security.restrict_compliance_verification()` (`0004:54–87`)
    2. `app_security.restrict_pharmacy_publication()` (`0004:276–346`)
  - **Default invoker utility/immutable helpers (4):** `public.set_updated_at`, `public.prevent_log_mutation`, `app_security.storage_pharmacy_id`, `public.is_valid_production_https_url`.
- **Function Privileges in `0004`:** **18** `REVOKE ALL` statements; **4** `GRANT EXECUTE ... TO authenticated` statements only (`publish_weekly_stock_snapshot`, `recompute_compliance_checks`, `get_stock_update_status`, `is_valid_production_https_url`). All 14 trigger/internal functions are revoked from `public, anon, authenticated`.
- **Compliance Guard (`app_security.restrict_compliance_verification()`):**
  - Uses native PostgreSQL `current_user not in ('authenticated', 'anon')` (no user-controllable `set_config` / GUC flag).
  - Blocks all 9 immutable/system fields (`id`, `pharmacy_id`, `requirement_id`, `is_hospital_only`, `is_manual_only`, `created_at`, `auto_data_present`, `auto_check_message`, `auto_checked_at`) on all direct client writes (including Owners & Super Admins).
  - Blocks `manual_status`, `verified_by`, and `verified_at` for non-owners (checked against `old.pharmacy_id`), allowing pharmacists to edit `internal_notes` only.
  - Because `recompute_compliance_checks()` and `mark_compliance_needs_review()` are `SECURITY DEFINER`, they run as migration owner (`current_user` ≠ `'authenticated'`/`'anon'`) and safely update system fields / reset verified items to `'needs_review'` even when triggered by legitimate pharmacist operations.
- **Trigger Interaction Check:**
  - `trg_pharmacy_review_on_change` marks `R10` as `needs_review` whenever `is_published` changes.
  - `recompute_compliance_checks()` incorporates `v_p.is_published` into both `R8` and `R10` checks and uses `is_valid_production_https_url()` aligned with `shared/siteUrl.ts`.
  - `mark_compliance_needs_review()` guards against cascade deletes when the parent pharmacy row no longer exists.
- **All 13 Triggers in `0004` Verified:** `trg_prevent_self_role_escalation`, `trg_restrict_compliance_verification`, `trg_restrict_user_self_update`, `trg_restrict_pharmacist_self_update`, `trg_on_auth_user_created`, `trg_restrict_pharmacy_publication_insert`, `trg_restrict_pharmacy_publication`, `trg_pharmacy_seed_compliance`, `trg_pharmacy_review_on_change`, `trg_licence_review_on_change`, `trg_pharmacist_review_on_change`, `trg_price_list_review_on_insert`, `trg_hospital_pricing_review_on_change`.

---

## 8. Automated Test Results

All checks executed locally on 2026-12-25:

| Check / Command | Exit / Status | Summary |
| :--- | :---: | :--- |
| `npx --yes tsx --test tests/siteUrl.test.ts tests/securityAuthz.test.ts` | **PASS (exit 0)** | **19 passed, 0 failed**, 0 skipped, 0 cancelled (`463.08 ms`) |
| `lint_applet` (`tsc --noEmit`) | **PASS** | `Linting completed successfully` |
| `compile_applet` (Vite production build) | **PASS** | `Build succeeded - the applet is compiled` |
| Static SQL audit (Node script across `0001`–`0004`) | **PASS** | 14/14 RLS, 14/14 `anon` revoked, 20/20 `SECURITY DEFINER` locked, 2/2 `SECURITY INVOKER` locked, 6/6 public views require `p.is_published = true`, 5/5 storage buckets private, 0 destructive statements |
| Repo secret/env leak scan (`src/`, `server/`, `shared/`) | **PASS** | `srcServiceRoleOrNextPublicLeaks: []`, `repoNextPublicRefs: []` |

---

## 9. Database Test Environment & `NOT VERIFIED` Items

Check command executed: `command -v psql postgres initdb pg_isready docker podman supabase sqlite3`  
Result: **`NO_LOCAL_DB_CLI`**

Because no disposable local PostgreSQL, Docker, or Supabase CLI instance is available in this container, the following live database behaviors remain **NOT VERIFIED** and must be executed once migrations are applied to a staging/fresh Supabase database:

1. Live PostgreSQL DDL execution of `0001` → `0002` → `0003` → `0004` in sequence.
2. Live `SET LOCAL ROLE authenticated | anon | service_role` tests confirming:
   - `current_user` routing inside `restrict_pharmacy_publication()` and `restrict_compliance_verification()`.
   - Trigger execution after `REVOKE EXECUTE ... FROM public, anon, authenticated`.
   - Super Admin `INSERT` unpublished succeeds; `INSERT` with `is_published = true`, `published_at`, or `published_by` raises exception.
   - `anon` `INSERT`/`UPDATE`/base-table `SELECT` rejected.
   - Owner publish/unpublish sets/clears UTC `published_at` and `published_by`; direct edits to metadata raise exception.
   - Pharmacist can update `compliance_items.internal_notes` and own permitted profile fields, cannot alter `is_published` or verification/system fields, and triggers `recompute_compliance_checks()` / `mark_compliance_needs_review()` without hitting the compliance guard.
   - Cross-tenant Pharmacy A vs. Pharmacy B isolation across tables, composite FKs, and Storage RLS policies.
   - `service_role` provisioning & `bootstrap-super-admin.ts` end-to-end execution.
   - `publish_weekly_stock_snapshot()` excluding expired batches (`expiry_date < today IST`).
   - `public_pharmacy_profile` and other 5 public views returning `0` rows when `is_published = false`.

---

## 10. Non-Blocking Observations

1. **`anon` on `UPDATE` (`0004:321`):** `anon` has no table privileges on `public.pharmacies` (`0002:113–128`) and no `USAGE` on `app_security` (`0002:105–106`); even if `UPDATE` were accidentally granted later, `has_pharmacy_role()` fails closed with `permission denied for schema app_security`.
2. **`service_role` `UPDATE` metadata when `is_published` stays `false` (`0004:339–342`):** Deliberately allowed for trusted `service_role` admin workflows; blocked for all `authenticated` and `anon` clients.
3. **Explicit `is_published = NULL` on `service_role` `INSERT` (`0004:300–308`):** Rejected immediately by the `NOT NULL` constraint on `pharmacies.is_published`.
4. **Utility functions without explicit `set search_path`:** `public.set_updated_at`, `public.prevent_log_mutation`, `app_security.storage_pharmacy_id`, and `public.is_valid_production_https_url` are non-`SECURITY DEFINER` and do not query tenant tables; locking `search_path` can be added as optional future hygiene.
5. **Explicit `anon` revokes on `app_security`:** Currently handled via `REVOKE ... FROM public` (`0002:105, 107`), which covers default `anon` inheritance in PostgreSQL.

---

## 11. User Manual Checklist (After Final Approval)

1. Confirm final approval of migrations `0001`–`0004`.
2. Add secrets in **AI Studio → Settings → Secrets**: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. Leave `SITE_URL` and `VITE_SITE_URL` empty during local development.
3. In **Supabase Auth**, disable public user sign-ups.
4. Run `0001_initial_schema.sql` → `0002_rls_and_views.sql` → `0003_storage_buckets.sql` → `0004_security_functions.sql` in order in the Supabase SQL Editor (fresh database).
5. Run the live rolled-back verification tests listed in Section 9.
6. Run `npx tsx supabase/scripts/bootstrap-super-admin.ts` locally with runtime env vars (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` ≥ 12 chars, `BOOTSTRAP_ADMIN_NAME`), then immediately clear `BOOTSTRAP_ADMIN_PASSWORD`.
7. Reply `"continue"` to begin **Phase 2**.

---

## 12. Explicit Confirmation

- **No SQL was executed** against Supabase or any remote/production database.
- **No migrations were applied.**
- **No application or migration files were altered** in this final audit (zero concrete blocking defects discovered).
- **Phase 2 was not started.**
- **Live PostgreSQL/Supabase runtime verification was not claimed** (marked `NOT VERIFIED` pending execution against a real database).

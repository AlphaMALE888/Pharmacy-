# User Provisioning & Role Bootstrap Workflow

> **Important:** In Supabase Dashboard → **Authentication → Providers → Email**, disable public sign-up (`Enable sign ups` = OFF). All accounts are provisioned explicitly by an authorised administrator.

## 1. How `auth.users` Syncs to `public.users` (Fail-Closed)

Migration `0004_security_functions.sql` installs the trigger `app_security.handle_new_auth_user()` on `auth.users` (`AFTER INSERT`):

- Inserts a matching row into `public.users` with **`is_active = false`**.
- Creates **ZERO** rows in `public.user_roles`.
- Safely ignores null/blank emails and uses `ON CONFLICT (id) DO NOTHING`.

Result: Even if an Auth account were somehow created outside the admin workflow, it starts **inactive with zero permissions** and cannot access any pharmacy or assign itself a role.

## 2. First Super Admin (One-Time Setup)

After migrations `0001`–`0004` are executed, run the one-time CLI script **locally or in a secure server shell** (never commit credentials, never ship a default password):

```bash
SUPABASE_URL="https://<project>.supabase.co" \
SUPABASE_SERVICE_ROLE_KEY="<server-only-key>" \
BOOTSTRAP_ADMIN_EMAIL="admin@your-domain.in" \
BOOTSTRAP_ADMIN_PASSWORD="<12+ char strong password>" \
BOOTSTRAP_ADMIN_NAME="Primary Administrator" \
npx tsx supabase/scripts/bootstrap-super-admin.ts
```

What the script enforces:
1. Checks `public.user_roles` for any active `super_admin`; **aborts if one already exists**.
2. Creates the confirmed Auth user via Supabase Admin API (`service_role`, server-only).
3. Sets `public.users.is_active = true`.
4. Inserts `user_roles (user_id, pharmacy_id = null, role = 'super_admin', is_active = true)`.
5. Records `super_admin_bootstrapped` in the append-only `activity_logs` table.
6. Clear `BOOTSTRAP_ADMIN_PASSWORD` from your shell/secrets immediately afterward.

## 3. Initial Pharmacy Owner (Super Admin Only)

Once signed in as Super Admin, the Phase 2 Express backend endpoint (`POST /api/admin/pharmacies/:pharmacyId/owners`) will:
1. Verify caller identity, `is_active = true`, and `authorizeOwnerProvisioning(actor, pharmacyId)` (`server/authz.ts` — requires global `super_admin`).
2. Create or invite the user via `service_role` Admin API.
3. Activate `public.users.is_active = true`.
4. Insert `user_roles (user_id, pharmacy_id, role = 'pharmacy_owner', is_active = true)`.
5. Append an entry to `activity_logs`.

## 4. Staff Users (Pharmacy Owner or Super Admin)

- **Self-assignment blocked:** Both RLS (`user_roles_insert_scoped`, `user_roles_update_scoped`, `user_roles_delete_scoped` with `user_id <> auth.uid()`) AND `prevent_self_role_escalation()` trigger prevent any user from changing their own role or granting themselves `can_publish_weekly_stock`.
- **No `super_admin` escalation:** Pharmacy Owners can assign only `pharmacy_owner`, `pharmacist`, or `inventory_manager` within their own `pharmacy_id`.
- **Pharmacist publication locked:** A linked pharmacist can edit permitted personal profile fields only; `restrict_pharmacist_self_update()` and `validatePharmacistProfilePatch()` block them from toggling `is_published`, `is_active`, `linked_user_id`, `display_order`, or `pharmacy_id`.

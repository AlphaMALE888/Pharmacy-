-- =============================================================================
-- Migration 0002: Row Level Security (RLS) Policies & Public-Safe Views
-- Target: Supabase (PostgreSQL 15+)
--
-- Enforces §6 RBAC matrix and §7 strict tenant isolation at the database layer.
-- Anonymous users receive ZERO direct access to base tables.
-- Public website reads strictly through explicit column-allowlisted views.
-- =============================================================================

create schema if not exists app_security;

-- -----------------------------------------------------------------------------
-- Role & membership helper functions (SECURITY DEFINER with locked search_path)
-- -----------------------------------------------------------------------------
create or replace function app_security.current_user_active()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.users u
    where u.id = auth.uid()
      and u.is_active = true
  );
$$;

create or replace function app_security.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app_security.current_user_active() and exists (
    select 1
    from public.user_roles ur
    where ur.user_id = auth.uid()
      and ur.role = 'super_admin'
      and ur.pharmacy_id is null
      and ur.is_active = true
  );
$$;

create or replace function app_security.has_pharmacy_role(
  p_pharmacy_id uuid,
  p_roles text[]
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app_security.is_super_admin() or (
    app_security.current_user_active() and exists (
      select 1
      from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.pharmacy_id = p_pharmacy_id
        and ur.is_active = true
        and ur.role = any(p_roles)
    )
  );
$$;

create or replace function app_security.is_pharmacy_member(p_pharmacy_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app_security.has_pharmacy_role(
    p_pharmacy_id,
    array['pharmacy_owner', 'pharmacist', 'inventory_manager']
  );
$$;

create or replace function app_security.can_publish_stock(p_pharmacy_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app_security.is_super_admin() or (
    app_security.current_user_active() and exists (
      select 1
      from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.pharmacy_id = p_pharmacy_id
        and ur.is_active = true
        and (
          ur.role in ('pharmacy_owner', 'pharmacist') or
          (ur.role = 'inventory_manager' and ur.can_publish_weekly_stock = true)
        )
    )
  );
$$;

-- Restrict helper execution to authenticated role only
revoke all on schema app_security from public;
grant usage on schema app_security to authenticated;
revoke all on all functions in schema app_security from public;
grant execute on all functions in schema app_security to authenticated;

-- -----------------------------------------------------------------------------
-- Lock down ALL base tables from anonymous access
-- -----------------------------------------------------------------------------
revoke all on table
  public.pharmacies,
  public.users,
  public.user_roles,
  public.pharmacists,
  public.drug_licences,
  public.medicines,
  public.medicine_batches,
  public.inventory_updates,
  public.published_stock,
  public.price_lists,
  public.hospital_pricing,
  public.compliance_items,
  public.compliance_logs,
  public.activity_logs
from anon;

-- Defense in depth: revoke destructive/unneeded privileges from authenticated
revoke truncate, references, trigger on all tables in schema public from authenticated;
revoke update, delete on table public.compliance_logs, public.activity_logs from authenticated;
revoke delete on table public.inventory_updates, public.published_stock, public.compliance_items from authenticated;
revoke insert, update on table public.published_stock from authenticated;

-- Enable RLS on every base table
alter table public.pharmacies enable row level security;
alter table public.users enable row level security;
alter table public.user_roles enable row level security;
alter table public.pharmacists enable row level security;
alter table public.drug_licences enable row level security;
alter table public.medicines enable row level security;
alter table public.medicine_batches enable row level security;
alter table public.inventory_updates enable row level security;
alter table public.published_stock enable row level security;
alter table public.price_lists enable row level security;
alter table public.hospital_pricing enable row level security;
alter table public.compliance_items enable row level security;
alter table public.compliance_logs enable row level security;
alter table public.activity_logs enable row level security;

-- -----------------------------------------------------------------------------
-- 1. pharmacies RLS
-- Create: Super Admin only | Update: Super Admin or Owner | Select: Members
-- -----------------------------------------------------------------------------
create policy pharmacies_select_member
  on public.pharmacies for select to authenticated
  using (app_security.is_pharmacy_member(id));

create policy pharmacies_insert_super_admin
  on public.pharmacies for insert to authenticated
  with check (app_security.is_super_admin());

create policy pharmacies_update_owner
  on public.pharmacies for update to authenticated
  using (app_security.has_pharmacy_role(id, array['pharmacy_owner']))
  with check (app_security.has_pharmacy_role(id, array['pharmacy_owner']));

create policy pharmacies_delete_super_admin
  on public.pharmacies for delete to authenticated
  using (app_security.is_super_admin());

-- -----------------------------------------------------------------------------
-- 2. users RLS
-- Users can see themselves; Owners see users in their pharmacy; Super Admin all.
-- -----------------------------------------------------------------------------
create policy users_select_scoped
  on public.users for select to authenticated
  using (
    id = auth.uid()
    or app_security.is_super_admin()
    or exists (
      select 1
      from public.user_roles target_role
      where target_role.user_id = public.users.id
        and target_role.pharmacy_id is not null
        and app_security.has_pharmacy_role(target_role.pharmacy_id, array['pharmacy_owner'])
    )
  );

create policy users_update_self_or_super
  on public.users for update to authenticated
  using (id = auth.uid() or app_security.is_super_admin())
  with check (id = auth.uid() or app_security.is_super_admin());

create policy users_insert_super_admin
  on public.users for insert to authenticated
  with check (app_security.is_super_admin());

-- -----------------------------------------------------------------------------
-- 3. user_roles RLS
-- Users read own roles. Owners manage NON-self, NON-super_admin roles in own pharmacy.
-- A user can NEVER change their own role (user_id <> auth.uid()).
-- -----------------------------------------------------------------------------
create policy user_roles_select_scoped
  on public.user_roles for select to authenticated
  using (
    user_id = auth.uid()
    or app_security.is_super_admin()
    or (
      pharmacy_id is not null
      and app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    )
  );

create policy user_roles_insert_scoped
  on public.user_roles for insert to authenticated
  with check (
    app_security.is_super_admin()
    or (
      pharmacy_id is not null
      and role in ('pharmacy_owner', 'pharmacist', 'inventory_manager')
      and user_id <> auth.uid()
      and app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    )
  );

create policy user_roles_update_scoped
  on public.user_roles for update to authenticated
  using (
    app_security.is_super_admin()
    or (
      pharmacy_id is not null
      and role <> 'super_admin'
      and user_id <> auth.uid()
      and app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    )
  )
  with check (
    app_security.is_super_admin()
    or (
      pharmacy_id is not null
      and role in ('pharmacy_owner', 'pharmacist', 'inventory_manager')
      and user_id <> auth.uid()
      and app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    )
  );

create policy user_roles_delete_scoped
  on public.user_roles for delete to authenticated
  using (
    app_security.is_super_admin()
    or (
      pharmacy_id is not null
      and role <> 'super_admin'
      and user_id <> auth.uid()
      and app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    )
  );

-- -----------------------------------------------------------------------------
-- 4. pharmacists RLS
-- View: all members | Edit: Super Admin, Owner, or Pharmacist (own linked profile)
-- -----------------------------------------------------------------------------
create policy pharmacists_select_member
  on public.pharmacists for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

create policy pharmacists_insert_owner
  on public.pharmacists for insert to authenticated
  with check (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner']));

create policy pharmacists_update_owner_or_self
  on public.pharmacists for update to authenticated
  using (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      linked_user_id = auth.uid()
      and app_security.has_pharmacy_role(pharmacy_id, array['pharmacist'])
    )
  )
  with check (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      linked_user_id = auth.uid()
      and app_security.has_pharmacy_role(pharmacy_id, array['pharmacist'])
    )
  );

create policy pharmacists_delete_owner
  on public.pharmacists for delete to authenticated
  using (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner']));

-- -----------------------------------------------------------------------------
-- 5. drug_licences RLS
-- View: members | Write: Super Admin or Owner
-- -----------------------------------------------------------------------------
create policy drug_licences_select_member
  on public.drug_licences for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

create policy drug_licences_write_owner
  on public.drug_licences for all to authenticated
  using (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner']))
  with check (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner']));

-- -----------------------------------------------------------------------------
-- 6. medicines RLS
-- Super Admin, Owner, Pharmacist, Inventory Manager can read and write.
-- -----------------------------------------------------------------------------
create policy medicines_select_member
  on public.medicines for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

create policy medicines_insert_member
  on public.medicines for insert to authenticated
  with check (app_security.is_pharmacy_member(pharmacy_id));

create policy medicines_update_member
  on public.medicines for update to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id))
  with check (app_security.is_pharmacy_member(pharmacy_id));

create policy medicines_delete_owner
  on public.medicines for delete to authenticated
  using (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner']));

-- -----------------------------------------------------------------------------
-- 7. medicine_batches RLS (strictly private operational stock data)
-- -----------------------------------------------------------------------------
create policy medicine_batches_select_member
  on public.medicine_batches for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

create policy medicine_batches_insert_member
  on public.medicine_batches for insert to authenticated
  with check (app_security.is_pharmacy_member(pharmacy_id));

create policy medicine_batches_update_member
  on public.medicine_batches for update to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id))
  with check (app_security.is_pharmacy_member(pharmacy_id));

create policy medicine_batches_delete_member
  on public.medicine_batches for delete to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

-- -----------------------------------------------------------------------------
-- 8. inventory_updates RLS
-- Members can view and edit DRAFT updates only.
-- Publishing MUST run through public.publish_weekly_stock_snapshot() RPC so
-- confirmation checkbox, permissions, and expired-batch filtering cannot be bypassed.
-- -----------------------------------------------------------------------------
create policy inventory_updates_select_member
  on public.inventory_updates for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

create policy inventory_updates_insert_draft
  on public.inventory_updates for insert to authenticated
  with check (
    app_security.is_pharmacy_member(pharmacy_id)
    and status = 'draft'
  );

create policy inventory_updates_update_scoped
  on public.inventory_updates for update to authenticated
  using (
    app_security.is_pharmacy_member(pharmacy_id)
    and status = 'draft'
  )
  with check (
    app_security.is_pharmacy_member(pharmacy_id)
    and status = 'draft'
  );

-- -----------------------------------------------------------------------------
-- 9. published_stock RLS
-- Members can read snapshots; direct client INSERT/UPDATE/DELETE is revoked.
-- Snapshots are written strictly by publish_weekly_stock_snapshot() RPC.
-- -----------------------------------------------------------------------------
create policy published_stock_select_member
  on public.published_stock for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

-- -----------------------------------------------------------------------------
-- 10. price_lists RLS
-- Owner/Super Admin: full CRUD + publish/archive/premises confirmation.
-- Pharmacist & Inventory Manager: insert/update DRAFT records only.
-- -----------------------------------------------------------------------------
create policy price_lists_select_member
  on public.price_lists for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

create policy price_lists_insert_scoped
  on public.price_lists for insert to authenticated
  with check (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      app_security.has_pharmacy_role(pharmacy_id, array['pharmacist', 'inventory_manager'])
      and status = 'draft'
      and published_at is null
      and premises_confirmed_at is null
    )
  );

create policy price_lists_update_scoped
  on public.price_lists for update to authenticated
  using (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      app_security.has_pharmacy_role(pharmacy_id, array['pharmacist', 'inventory_manager'])
      and status = 'draft'
    )
  )
  with check (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      app_security.has_pharmacy_role(pharmacy_id, array['pharmacist', 'inventory_manager'])
      and status = 'draft'
      and published_at is null
      and premises_confirmed_at is null
    )
  );

create policy price_lists_delete_owner
  on public.price_lists for delete to authenticated
  using (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner']));

-- -----------------------------------------------------------------------------
-- 11. hospital_pricing RLS
-- Owner/Super Admin: full control including publish.
-- Pharmacist & Inventory Manager: insert/update unpublished drafts only.
-- -----------------------------------------------------------------------------
create policy hospital_pricing_select_member
  on public.hospital_pricing for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

create policy hospital_pricing_insert_scoped
  on public.hospital_pricing for insert to authenticated
  with check (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      app_security.has_pharmacy_role(pharmacy_id, array['pharmacist', 'inventory_manager'])
      and is_published = false
    )
  );

create policy hospital_pricing_update_scoped
  on public.hospital_pricing for update to authenticated
  using (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      app_security.has_pharmacy_role(pharmacy_id, array['pharmacist', 'inventory_manager'])
      and is_published = false
    )
  )
  with check (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      app_security.has_pharmacy_role(pharmacy_id, array['pharmacist', 'inventory_manager'])
      and is_published = false
    )
  );

create policy hospital_pricing_delete_owner
  on public.hospital_pricing for delete to authenticated
  using (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner']));

-- -----------------------------------------------------------------------------
-- 12. compliance_items RLS
-- View: members | Verify: Super Admin or Owner | Notes only: Pharmacist (enforced by server + trigger)
-- -----------------------------------------------------------------------------
create policy compliance_items_select_member
  on public.compliance_items for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

create policy compliance_items_insert_owner
  on public.compliance_items for insert to authenticated
  with check (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner']));

create policy compliance_items_update_owner_or_pharmacist
  on public.compliance_items for update to authenticated
  using (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner', 'pharmacist']))
  with check (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner', 'pharmacist']));

-- -----------------------------------------------------------------------------
-- 13. compliance_logs RLS (append-only)
-- -----------------------------------------------------------------------------
create policy compliance_logs_select_member
  on public.compliance_logs for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

create policy compliance_logs_insert_scoped
  on public.compliance_logs for insert to authenticated
  with check (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner', 'pharmacist']));

-- -----------------------------------------------------------------------------
-- 14. activity_logs RLS (append-only)
-- Super Admin: all | Owner: own pharmacy | Pharmacist & Inventory Manager: own actions only
-- -----------------------------------------------------------------------------
create policy activity_logs_select_scoped
  on public.activity_logs for select to authenticated
  using (
    app_security.is_super_admin()
    or (
      pharmacy_id is not null
      and app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    )
    or (
      user_id = auth.uid()
      and pharmacy_id is not null
      and app_security.is_pharmacy_member(pharmacy_id)
    )
  );

create policy activity_logs_insert_authenticated
  on public.activity_logs for insert to authenticated
  with check (
    user_id = auth.uid()
    and (
      app_security.is_super_admin()
      or (pharmacy_id is not null and app_security.is_pharmacy_member(pharmacy_id))
    )
  );

-- =============================================================================
-- PUBLIC-SAFE VIEWS (Explicit Column Allowlists — ZERO Private Fields)
-- Note: Only approved/published rows are visible. Batch numbers, expiry dates,
-- quantities (unless explicitly toggled on), thresholds, suppliers, costs,
-- internal notes, and user records are NEVER projected here.
-- =============================================================================

create or replace view public.public_pharmacy_profile as
select
  p.id,
  p.slug,
  p.name,
  p.pharmacy_type,
  p.licence_holder_name,
  p.address_line1,
  p.address_line2,
  p.locality,
  p.city,
  p.district,
  p.state,
  p.postal_code,
  p.phone,
  p.email,
  p.introduction,
  p.operating_hours,
  p.map_url,
  p.map_embed_url,
  p.logo_path,
  p.brand_colors,
  p.social_links,
  p.seo_title,
  p.seo_description,
  p.public_url,
  p.page_visibility,
  case
    when p.pharmacy_type = 'hospital' then p.hospital_pricing_published
    else false
  end as hospital_pricing_published,
  p.show_public_quantities,
  p.legal_citation_note,
  p.is_primary,
  p.is_published,
  p.published_at,
  p.is_demo,
  p.updated_at,
  (
    select iu.published_at
    from public.inventory_updates iu
    where iu.pharmacy_id = p.id
      and iu.status = 'published'
    order by iu.published_at desc
    limit 1
  ) as last_stock_published_at
from public.pharmacies p
where p.is_published = true;

create or replace view public.public_drug_licences as
select
  dl.id,
  dl.pharmacy_id,
  dl.licence_number,
  dl.licence_type,
  dl.issuing_authority,
  dl.issued_date,
  dl.expiry_date,
  dl.updated_at
from public.drug_licences dl
join public.pharmacies p
  on p.id = dl.pharmacy_id
where p.is_published = true
  and dl.is_published = true;

create or replace view public.public_pharmacists as
select
  ph.id,
  ph.pharmacy_id,
  ph.full_name,
  ph.registration_number,
  ph.registration_council,
  ph.designation,
  ph.qualifications,
  ph.professional_bio,
  ph.photo_path,
  ph.photo_captured_at,
  ph.appointment_date,
  ph.display_order,
  ph.updated_at
from public.pharmacists ph
join public.pharmacies p
  on p.id = ph.pharmacy_id
where p.is_published = true
  and ph.is_active = true
  and ph.is_published = true;

-- Latest published weekly stock snapshot ONLY (hiding/archiving takes effect immediately)
create or replace view public.public_medicines_latest as
with latest_update as (
  select distinct on (iu.pharmacy_id)
    iu.id as inventory_update_id,
    iu.pharmacy_id,
    iu.published_at
  from public.inventory_updates iu
  where iu.status = 'published'
  order by iu.pharmacy_id, iu.published_at desc
)
select
  ps.id,
  ps.pharmacy_id,
  ps.medicine_id,
  ps.medicine_name,
  ps.brand_name,
  ps.generic_name,
  ps.manufacturer_name,
  ps.strength,
  ps.dosage_form,
  ps.category,
  ps.availability_status,
  case
    when p.show_public_quantities = true then ps.public_quantity
    else null
  end as public_quantity,
  ps.is_featured,
  ps.image_path,
  ps.stock_updated_at
from public.published_stock ps
join latest_update lu
  on lu.inventory_update_id = ps.inventory_update_id
  and lu.pharmacy_id = ps.pharmacy_id
join public.medicines m
  on m.id = ps.medicine_id
  and m.pharmacy_id = ps.pharmacy_id
join public.pharmacies p
  on p.id = ps.pharmacy_id
where p.is_published = true
  and m.is_archived = false
  and m.show_publicly = true;

-- Hospital pricing exposed ONLY when pharmacy is published, in hospital mode, AND page published
create or replace view public.public_hospital_pricing as
select
  hp.id,
  hp.pharmacy_id,
  hp.manufacturer_name,
  hp.brand_name,
  hp.generic_name,
  hp.pack_unit,
  hp.ptr,
  hp.ptc,
  hp.effective_date,
  hp.updated_at
from public.hospital_pricing hp
join public.pharmacies p
  on p.id = hp.pharmacy_id
where p.is_published = true
  and p.pharmacy_type = 'hospital'
  and p.hospital_pricing_published = true
  and hp.is_published = true;

-- Published price-list documents only (premises confirmation timestamp exposed as public fact;
-- raw internal storage paths, internal notes, and user IDs are NEVER exposed publicly.
-- Downloads must go through the server-verified route checking status = 'published'.)
create or replace view public.public_price_lists as
select
  pl.id,
  pl.pharmacy_id,
  pl.title,
  pl.source_name,
  (pl.file_path is not null) as has_document,
  pl.file_mime_type,
  pl.effective_date,
  pl.published_at,
  (pl.premises_confirmed_at is not null) as premises_display_confirmed,
  pl.premises_confirmed_at
from public.price_lists pl
join public.pharmacies p
  on p.id = pl.pharmacy_id
where p.is_published = true
  and pl.status = 'published';

-- Grant SELECT on public-safe views to anon and authenticated
grant select on table
  public.public_pharmacy_profile,
  public.public_drug_licences,
  public.public_pharmacists,
  public.public_medicines_latest,
  public.public_hospital_pricing,
  public.public_price_lists
to anon, authenticated;

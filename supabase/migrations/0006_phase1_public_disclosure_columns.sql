-- =============================================================================
-- Migration 0006: Phase 1 Public Disclosure Columns, Guards & Read-Only Views
-- Target: Supabase (PostgreSQL 15+)
--
-- DO NOT APPLY until live trigger names, live view grants, and RLS status
-- have been confirmed in Supabase SQL Editor.
--
-- Covers:
--   1. Permanent, immutable `public.pharmacies.qr_code` (server-generated hex,
--      immutable for ALL roles including service_role & SECURITY DEFINER).
--   2. Pharmacist photo consent & qualification verification columns on
--      `public.pharmacists` (fail-closed defaults: NULL / false), with
--      `SECURITY INVOKER` BEFORE INSERT OR UPDATE trigger preserving every
--      existing check from 0004:123-145, blocking non-owners from setting
--      consent/verification, server-stamping timestamps/user IDs, and
--      unconditionally clearing consent on photo_path change and verification
--      on qualifications change (for ALL roles).
--   3. Batch-level MRP (`public.medicine_batches.mrp`, strictly PRIVATE) with
--      medicine-level fallback (`public.medicines.mrp`) and snapshot columns
--      (`public.published_stock.pack_unit`, `public.published_stock.mrp`).
--      UI displays public MRP strictly as:
--        "MRP up to ₹X (check the printed pack)"
--   4. Full `public.publish_weekly_stock_snapshot()` preserving EVERY line and
--      safeguard from 0004:634-790 while adding `pack_unit` and active-batch
--      max MRP with medicine fallback.
--      NOTE (SEC-M6): Any backend route calling this RPC MUST use a
--      user-scoped JWT client (`auth.uid() IS NOT NULL`), never service_role.
--   5. All six public views restated with `WITH (security_barrier = true)`
--      (keeping `security_invoker` default `false` since `anon` has zero
--      base-table grants), followed immediately by `REVOKE ALL` from
--      `public, anon, authenticated` and `GRANT SELECT` only to
--      `anon, authenticated`.
--
-- ROLLBACK NOTE:
--   PostgreSQL `CREATE OR REPLACE VIEW` cannot remove columns. To roll back
--   this migration inside a transaction:
--     begin;
--     drop view if exists
--       public.public_price_lists,
--       public.public_hospital_pricing,
--       public.public_medicines_latest,
--       public.public_pharmacists,
--       public.public_drug_licences,
--       public.public_pharmacy_profile;
--     -- Recreate all six view definitions verbatim from 0002_rls_and_views.sql
--     -- (lines 533-703), then immediately run:
--     --   revoke all on table public.public_pharmacy_profile,
--     --     public.public_drug_licences, public.public_pharmacists,
--     --     public.public_medicines_latest, public.public_hospital_pricing,
--     --     public.public_price_lists
--     --   from public, anon, authenticated;
--     --   grant select on table public.public_pharmacy_profile,
--     --     public.public_drug_licences, public.public_pharmacists,
--     --     public.public_medicines_latest, public.public_hospital_pricing,
--     --     public.public_price_lists
--     --   to anon, authenticated;
--     -- Restore publish_weekly_stock_snapshot() verbatim from 0004:634-790.
--     -- Restore restrict_pharmacist_self_update() verbatim from 0004:123-145.
--     -- drop trigger if exists trg_protect_pharmacy_qr_code on public.pharmacies;
--     -- drop function if exists app_security.protect_pharmacy_qr_code();
--     -- (Do NOT drop added columns unless data loss is explicitly approved;
--     --  they remain nullable / defaulted and are safe to leave in place.)
--     commit;
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Permanent immutable qr_code on public.pharmacies (reuses public_pharmacy_profile)
-- -----------------------------------------------------------------------------
alter table public.pharmacies
  add column if not exists qr_code text;

update public.pharmacies
set qr_code = left(replace(gen_random_uuid()::text, '-', ''), 16)
where qr_code is null;

alter table public.pharmacies
  alter column qr_code set not null,
  alter column qr_code set default left(replace(gen_random_uuid()::text, '-', ''), 16);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'pharmacies_qr_code_uq'
  ) then
    alter table public.pharmacies
      add constraint pharmacies_qr_code_uq unique (qr_code);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'pharmacies_qr_code_format_chk'
  ) then
    alter table public.pharmacies
      add constraint pharmacies_qr_code_format_chk check (qr_code ~ '^[a-f0-9]{16,32}$');
  end if;
end $$;

create or replace function app_security.protect_pharmacy_qr_code()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    -- Always assign qr_code server-side; ignore any caller-supplied value.
    new.qr_code := left(replace(gen_random_uuid()::text, '-', ''), 16);
    return new;
  end if;

  -- UPDATE: immutable for EVERY role (including service_role and SECURITY DEFINER).
  if new.qr_code is distinct from old.qr_code then
    raise exception 'qr_code is permanent and immutable once assigned.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_protect_pharmacy_qr_code on public.pharmacies;
create trigger trg_protect_pharmacy_qr_code
  before insert or update on public.pharmacies
  for each row execute function app_security.protect_pharmacy_qr_code();

revoke all on function app_security.protect_pharmacy_qr_code() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. Pharmacist photo consent & qualification verification (fail-closed)
-- -----------------------------------------------------------------------------
alter table public.pharmacists
  add column if not exists photo_consent_recorded_at timestamptz,
  add column if not exists photo_consent_recorded_by uuid references public.users(id) on delete set null,
  add column if not exists qualifications_verified boolean not null default false,
  add column if not exists qualifications_verified_at timestamptz,
  add column if not exists qualifications_verified_by uuid references public.users(id) on delete set null;

create or replace function app_security.restrict_pharmacist_self_update()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_is_client boolean := current_user in ('authenticated', 'anon');
  v_now timestamptz := timezone('utc', now());
begin
  -- INSERT path
  if tg_op = 'INSERT' then
    if v_is_client
       and not app_security.has_pharmacy_role(new.pharmacy_id, array['pharmacy_owner']) then
      if new.photo_consent_recorded_at is not null
         or new.photo_consent_recorded_by is not null
         or new.qualifications_verified is distinct from false
         or new.qualifications_verified_at is not null
         or new.qualifications_verified_by is not null then
        raise exception 'Only a Pharmacy Owner or Super Admin can record pharmacist photo consent or verify qualifications.';
      end if;
    end if;

    -- Cannot hold consent without a photo or verification without qualifications
    if new.photo_path is null or trim(new.photo_path) = '' then
      new.photo_consent_recorded_at := null;
      new.photo_consent_recorded_by := null;
    elsif new.photo_consent_recorded_at is not null then
      if v_is_client then
        new.photo_consent_recorded_at := v_now;
        new.photo_consent_recorded_by := auth.uid();
      else
        new.photo_consent_recorded_at := coalesce(new.photo_consent_recorded_at, v_now);
        new.photo_consent_recorded_by := coalesce(new.photo_consent_recorded_by, auth.uid());
      end if;
    else
      new.photo_consent_recorded_by := null;
    end if;

    if new.qualifications is null or trim(new.qualifications) = '' then
      new.qualifications_verified := false;
      new.qualifications_verified_at := null;
      new.qualifications_verified_by := null;
    elsif new.qualifications_verified = true then
      if v_is_client then
        new.qualifications_verified_at := v_now;
        new.qualifications_verified_by := auth.uid();
      else
        new.qualifications_verified_at := coalesce(new.qualifications_verified_at, v_now);
        new.qualifications_verified_by := coalesce(new.qualifications_verified_by, auth.uid());
      end if;
    else
      new.qualifications_verified := false;
      new.qualifications_verified_at := null;
      new.qualifications_verified_by := null;
    end if;

    return new;
  end if;

  -- UPDATE path: preserve all five checks from Migration 0004:123-145
  if v_is_client
     and not app_security.has_pharmacy_role(old.pharmacy_id, array['pharmacy_owner']) then
    if new.pharmacy_id is distinct from old.pharmacy_id
       or new.linked_user_id is distinct from old.linked_user_id
       or new.display_order is distinct from old.display_order
       or new.is_active is distinct from old.is_active
       or new.is_published is distinct from old.is_published then
      raise exception 'Only a Pharmacy Owner or Super Admin can modify pharmacist assignment, active status, or publication status.';
    end if;

    if new.photo_consent_recorded_at is distinct from old.photo_consent_recorded_at
       or new.photo_consent_recorded_by is distinct from old.photo_consent_recorded_by
       or new.qualifications_verified is distinct from old.qualifications_verified
       or new.qualifications_verified_at is distinct from old.qualifications_verified_at
       or new.qualifications_verified_by is distinct from old.qualifications_verified_by then
      raise exception 'Only a Pharmacy Owner or Super Admin can record pharmacist photo consent or verify qualifications.';
    end if;
  end if;

  -- Changing or removing photo_path ALWAYS clears photo consent (for ALL roles)
  if new.photo_path is distinct from old.photo_path
     or new.photo_path is null
     or trim(new.photo_path) = '' then
    new.photo_consent_recorded_at := null;
    new.photo_consent_recorded_by := null;
  elsif new.photo_consent_recorded_at is null then
    new.photo_consent_recorded_by := null;
  elsif old.photo_consent_recorded_at is null then
    -- Transition NULL -> recorded: server-stamp timestamp and actor
    if v_is_client then
      new.photo_consent_recorded_at := v_now;
      new.photo_consent_recorded_by := auth.uid();
    else
      new.photo_consent_recorded_at := coalesce(new.photo_consent_recorded_at, v_now);
      new.photo_consent_recorded_by := coalesce(new.photo_consent_recorded_by, auth.uid());
    end if;
  elsif v_is_client then
    -- Already recorded and not cleared: prevent client rewriting audit trail
    new.photo_consent_recorded_at := old.photo_consent_recorded_at;
    new.photo_consent_recorded_by := old.photo_consent_recorded_by;
  end if;

  -- Changing or removing qualifications ALWAYS clears verification (for ALL roles)
  if new.qualifications is distinct from old.qualifications
     or new.qualifications is null
     or trim(new.qualifications) = '' then
    new.qualifications_verified := false;
    new.qualifications_verified_at := null;
    new.qualifications_verified_by := null;
  elsif new.qualifications_verified is distinct from true then
    new.qualifications_verified := false;
    new.qualifications_verified_at := null;
    new.qualifications_verified_by := null;
  elsif old.qualifications_verified is distinct from true then
    -- Transition false -> true: server-stamp timestamp and actor
    if v_is_client then
      new.qualifications_verified_at := v_now;
      new.qualifications_verified_by := auth.uid();
    else
      new.qualifications_verified_at := coalesce(new.qualifications_verified_at, v_now);
      new.qualifications_verified_by := coalesce(new.qualifications_verified_by, auth.uid());
    end if;
  elsif v_is_client then
    -- Already verified and not cleared: prevent client rewriting audit trail
    new.qualifications_verified_at := old.qualifications_verified_at;
    new.qualifications_verified_by := old.qualifications_verified_by;
  end if;

  return new;
end;
$$;

-- Match existing repo trigger name from 0004:143 so no duplicate trigger runs on UPDATE.
-- Also drop any potential insert trigger name before recreating as BEFORE INSERT OR UPDATE.
-- Confirm against live pg_trigger output before applying.
drop trigger if exists trg_restrict_pharmacist_self_insert on public.pharmacists;
drop trigger if exists trg_restrict_pharmacist_self_update on public.pharmacists;
create trigger trg_restrict_pharmacist_self_update
  before insert or update on public.pharmacists
  for each row execute function app_security.restrict_pharmacist_self_update();

revoke all on function app_security.restrict_pharmacist_self_update() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Batch-level MRP (private) + medicine fallback + published_stock snapshot
--    Public label: "MRP up to ₹X (check the printed pack)"
-- -----------------------------------------------------------------------------
alter table public.medicines
  add column if not exists mrp numeric(12, 2);

alter table public.medicine_batches
  add column if not exists mrp numeric(12, 2);

alter table public.published_stock
  add column if not exists pack_unit text,
  add column if not exists mrp numeric(12, 2);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'medicines_mrp_chk'
  ) then
    alter table public.medicines
      add constraint medicines_mrp_chk check (mrp is null or mrp >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'medicine_batches_mrp_chk'
  ) then
    alter table public.medicine_batches
      add constraint medicine_batches_mrp_chk check (mrp is null or mrp >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'published_stock_mrp_chk'
  ) then
    alter table public.published_stock
      add constraint published_stock_mrp_chk check (mrp is null or mrp >= 0);
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 4. Atomic weekly stock snapshot publish (adds pack_unit + active-batch max MRP)
--    Preserves every check, status rule, count, summary, and activity log from 0004.
--    Caller note (SEC-M6): Express routes MUST invoke with user-scoped JWT client.
-- -----------------------------------------------------------------------------
create or replace function public.publish_weekly_stock_snapshot(
  p_pharmacy_id uuid,
  p_confirm_no_changes boolean default false,
  p_confirmed_checkbox boolean default false,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_update_id uuid;
  v_now timestamptz := timezone('utc', now());
  v_due timestamptz := timezone('utc', now()) + interval '7 days';
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_show_qty boolean := false;
  v_published_count integer := 0;
  v_avail_count integer := 0;
  v_limited_count integer := 0;
  v_unavail_count integer := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if not app_security.can_publish_stock(p_pharmacy_id) then
    raise exception 'Not authorised to publish weekly stock updates for this pharmacy.';
  end if;

  if p_confirmed_checkbox is not true then
    raise exception 'Confirmation checkbox must be ticked before publishing.';
  end if;

  select p.show_public_quantities into v_show_qty
  from public.pharmacies p
  where p.id = p_pharmacy_id;

  -- Reuse existing draft update if present, otherwise create a fresh published record
  select id into v_update_id
  from public.inventory_updates
  where pharmacy_id = p_pharmacy_id and status = 'draft'
  limit 1;

  if v_update_id is null then
    insert into public.inventory_updates (
      pharmacy_id, status, confirm_no_changes, confirmed_checkbox,
      confirmed_by, published_at, due_at, notes, created_by
    )
    values (
      p_pharmacy_id, 'published', p_confirm_no_changes, true,
      v_uid, v_now, v_due, p_notes, v_uid
    )
    returning id into v_update_id;
  else
    update public.inventory_updates
    set status = 'published',
        confirm_no_changes = p_confirm_no_changes,
        confirmed_checkbox = true,
        confirmed_by = v_uid,
        published_at = v_now,
        due_at = v_due,
        notes = coalesce(p_notes, notes)
    where id = v_update_id;
  end if;

  -- Populate public-safe snapshot for all non-archived, publicly visible medicines.
  -- Expired batches (expiry_date < today IST) NEVER count toward availability or MRP!
  -- Public MRP = max(mrp) across non-expired, in-stock batches (quantity > 0),
  -- falling back to medicines.mrp when no active batch specifies MRP.
  with valid_stock as (
    select
      m.id as medicine_id,
      count(b.id) > 0 as has_batches,
      coalesce(sum(b.quantity) filter (where b.expiry_date >= v_today_ist), 0)::integer as non_expired_qty,
      max(b.mrp) filter (where b.expiry_date >= v_today_ist and b.quantity > 0) as active_batch_max_mrp
    from public.medicines m
    left join public.medicine_batches b
      on b.medicine_id = m.id
      and b.pharmacy_id = m.pharmacy_id
    where m.pharmacy_id = p_pharmacy_id
      and m.is_archived = false
      and m.show_publicly = true
    group by m.id
  ),
  computed as (
    select
      m.id as medicine_id,
      m.medicine_name,
      m.brand_name,
      m.generic_name,
      m.manufacturer_name,
      m.strength,
      m.dosage_form,
      m.category,
      m.pack_unit,
      coalesce(vs.active_batch_max_mrp, m.mrp) as mrp,
      case
        when vs.has_batches and vs.non_expired_qty = 0 then 'currently_unavailable'
        when not vs.has_batches then m.draft_availability_status
        when m.status_override_reason is not null then m.draft_availability_status
        when vs.non_expired_qty <= m.low_stock_threshold then 'limited_stock'
        else 'available'
      end as final_status,
      case when v_show_qty and vs.has_batches then vs.non_expired_qty else null end as public_qty,
      m.is_featured,
      m.image_path
    from public.medicines m
    join valid_stock vs on vs.medicine_id = m.id
  )
  insert into public.published_stock (
    pharmacy_id, inventory_update_id, medicine_id,
    medicine_name, brand_name, generic_name, manufacturer_name,
    strength, dosage_form, category, pack_unit, mrp,
    availability_status, public_quantity, is_featured, image_path,
    stock_updated_at
  )
  select
    p_pharmacy_id, v_update_id, c.medicine_id,
    c.medicine_name, c.brand_name, c.generic_name, c.manufacturer_name,
    c.strength, c.dosage_form, c.category, c.pack_unit, c.mrp,
    c.final_status, c.public_qty, c.is_featured, c.image_path,
    v_now
  from computed c;

  select
    count(*)::integer,
    count(*) filter (where availability_status = 'available')::integer,
    count(*) filter (where availability_status = 'limited_stock')::integer,
    count(*) filter (where availability_status = 'currently_unavailable')::integer
  into v_published_count, v_avail_count, v_limited_count, v_unavail_count
  from public.published_stock
  where inventory_update_id = v_update_id;

  update public.inventory_updates
  set change_summary = jsonb_build_object(
    'confirm_no_changes', p_confirm_no_changes,
    'total_published', v_published_count,
    'available', v_avail_count,
    'limited_stock', v_limited_count,
    'currently_unavailable', v_unavail_count
  )
  where id = v_update_id;

  insert into public.activity_logs (pharmacy_id, user_id, action, entity_type, entity_id, after_data)
  values (
    p_pharmacy_id,
    v_uid,
    case when p_confirm_no_changes then 'stock_confirmed_no_changes' else 'stock_published' end,
    'inventory_update',
    v_update_id::text,
    jsonb_build_object(
      'published_at', v_now,
      'due_at', v_due,
      'total_published', v_published_count
    )
  );

  return v_update_id;
end;
$$;

revoke all on function public.publish_weekly_stock_snapshot(uuid, boolean, boolean, text) from public, anon;
grant execute on function public.publish_weekly_stock_snapshot(uuid, boolean, boolean, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. All six public-safe views (security_barrier = true; read-only grants)
--    New columns are strictly APPENDED to preserve CREATE OR REPLACE VIEW order.
-- -----------------------------------------------------------------------------

create or replace view public.public_pharmacy_profile
with (security_barrier = true) as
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
  ) as last_stock_published_at,
  p.qr_code
from public.pharmacies p
where p.is_published = true;

create or replace view public.public_drug_licences
with (security_barrier = true) as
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

create or replace view public.public_pharmacists
with (security_barrier = true) as
select
  ph.id,
  ph.pharmacy_id,
  ph.full_name,
  ph.registration_number,
  ph.registration_council,
  ph.designation,
  case
    when ph.qualifications_verified = true then ph.qualifications
    else null
  end as qualifications,
  ph.professional_bio,
  case
    when ph.photo_consent_recorded_at is not null then ph.photo_path
    else null
  end as photo_path,
  case
    when ph.photo_consent_recorded_at is not null then ph.photo_captured_at
    else null
  end as photo_captured_at,
  ph.appointment_date,
  ph.display_order,
  ph.updated_at,
  (ph.photo_consent_recorded_at is not null) as has_photo_consent,
  ph.qualifications_verified
from public.pharmacists ph
join public.pharmacies p
  on p.id = ph.pharmacy_id
where p.is_published = true
  and ph.is_active = true
  and ph.is_published = true;

create or replace view public.public_medicines_latest
with (security_barrier = true) as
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
  ps.stock_updated_at,
  ps.pack_unit,
  ps.mrp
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

create or replace view public.public_hospital_pricing
with (security_barrier = true) as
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

create or replace view public.public_price_lists
with (security_barrier = true) as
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

-- Mandatory after every CREATE [OR REPLACE] VIEW in schema public:
-- Supabase default privileges grant write access to anon/authenticated.
revoke all on table
  public.public_pharmacy_profile,
  public.public_drug_licences,
  public.public_pharmacists,
  public.public_medicines_latest,
  public.public_hospital_pricing,
  public.public_price_lists
from public, anon, authenticated;

grant select on table
  public.public_pharmacy_profile,
  public.public_drug_licences,
  public.public_pharmacists,
  public.public_medicines_latest,
  public.public_hospital_pricing,
  public.public_price_lists
to anon, authenticated;

commit;

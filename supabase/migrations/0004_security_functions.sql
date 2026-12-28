-- =============================================================================
-- Migration 0004: Defense-in-Depth Triggers & Atomic Operational Functions
-- Target: Supabase (PostgreSQL 15+)
--
-- Covers:
--   1. Prevent self role-escalation / flag tampering on user_roles
--   2. Prevent non-owners from verifying compliance items (notes only for pharmacists)
--   3. Auto-seed compliance_items (R1–R13, H1–H6) for every new pharmacy
--   4. Automatically mark verified compliance items as 'needs_review' on data change
--   5. Compute weekly stock update status at request time (Asia/Kolkata, 7-day cycle)
--   6. Atomic weekly stock publish snapshot excluding expired batches
--   7. Compliance automatic data-presence recomputation (never auto-verifies humans)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Defense-in-depth: block self role/permission changes
-- -----------------------------------------------------------------------------
create or replace function app_security.prevent_self_role_escalation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not app_security.is_super_admin() then
    if tg_op = 'UPDATE' and old.user_id = auth.uid() then
      if new.role <> old.role
         or new.can_publish_weekly_stock <> old.can_publish_weekly_stock
         or new.is_active <> old.is_active
         or new.pharmacy_id is distinct from old.pharmacy_id then
        raise exception 'Users cannot modify their own role or permissions.';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_prevent_self_role_escalation
  before update on public.user_roles
  for each row execute function app_security.prevent_self_role_escalation();

-- -----------------------------------------------------------------------------
-- 2. Defense-in-depth: strict field-level compliance_items guard
--    - Runs as SECURITY INVOKER so PostgreSQL's native current_user accurately
--      distinguishes direct client updates ('authenticated'/'anon') from trusted
--      SECURITY DEFINER functions (recompute_compliance_checks,
--      mark_compliance_needs_review) and verified service_role backend writes.
--    - No user-controllable session variable or GUC flag is used.
--    - Immutable/system-computed fields are blocked on all direct client writes.
--    - Non-owners (pharmacists) may modify internal_notes ONLY (updated_at is
--      overwritten automatically by trg_compliance_items_updated_at).
-- -----------------------------------------------------------------------------
create or replace function app_security.restrict_compliance_verification()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if new.id is distinct from old.id
     or new.pharmacy_id is distinct from old.pharmacy_id
     or new.requirement_id is distinct from old.requirement_id
     or new.is_hospital_only is distinct from old.is_hospital_only
     or new.is_manual_only is distinct from old.is_manual_only
     or new.created_at is distinct from old.created_at
     or new.auto_data_present is distinct from old.auto_data_present
     or new.auto_check_message is distinct from old.auto_check_message
     or new.auto_checked_at is distinct from old.auto_checked_at then
    raise exception 'Compliance metadata and automatic check fields are read-only and managed by the system.';
  end if;

  if not app_security.has_pharmacy_role(old.pharmacy_id, array['pharmacy_owner']) then
    if new.manual_status is distinct from old.manual_status
       or new.verified_by is distinct from old.verified_by
       or new.verified_at is distinct from old.verified_at then
      raise exception 'Only a Pharmacy Owner or Super Admin can verify compliance items; pharmacists may edit internal_notes only.';
    end if;
  end if;

  return new;
end;
$$;

create trigger trg_restrict_compliance_verification
  before update on public.compliance_items
  for each row execute function app_security.restrict_compliance_verification();

-- -----------------------------------------------------------------------------
-- 2b. Defense-in-depth: block non-super-admins from changing users.is_active/email
-- -----------------------------------------------------------------------------
create or replace function app_security.restrict_user_self_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not app_security.is_super_admin() then
    if new.id is distinct from old.id
       or new.email is distinct from old.email
       or new.is_active is distinct from old.is_active then
      raise exception 'Only a Super Admin can modify account status or email.';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_restrict_user_self_update
  before update on public.users
  for each row execute function app_security.restrict_user_self_update();

-- -----------------------------------------------------------------------------
-- 2c. Defense-in-depth: pharmacists editing own record cannot alter tenant link,
--     display order, active status, OR publication status (is_published).
--     Only Pharmacy Owner or Super Admin can publish/unpublish pharmacist profiles.
-- -----------------------------------------------------------------------------
create or replace function app_security.restrict_pharmacist_self_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not app_security.has_pharmacy_role(old.pharmacy_id, array['pharmacy_owner']) then
    if new.pharmacy_id is distinct from old.pharmacy_id
       or new.linked_user_id is distinct from old.linked_user_id
       or new.display_order is distinct from old.display_order
       or new.is_active is distinct from old.is_active
       or new.is_published is distinct from old.is_published then
      raise exception 'Only a Pharmacy Owner or Super Admin can modify pharmacist assignment, active status, or publication status.';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_restrict_pharmacist_self_update
  before update on public.pharmacists
  for each row execute function app_security.restrict_pharmacist_self_update();

-- -----------------------------------------------------------------------------
-- 2d. Secure auth.users -> public.users provisioning trigger (fail-closed)
--     Inserts a profile mirror with is_active = false and ZERO role assignments.
--     No new user can access any tenant until explicitly activated & assigned a
--     role by a Super Admin or Pharmacy Owner via server-side provisioning.
-- -----------------------------------------------------------------------------
create or replace function app_security.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  if new.email is null or trim(new.email) = '' then
    return new;
  end if;

  v_name := coalesce(
    nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
    split_part(coalesce(new.email, 'user'), '@', 1)
  );

  insert into public.users (id, email, full_name, is_active)
  values (new.id, lower(trim(new.email)), v_name, false)
  on conflict (id) do nothing;

  return new;
end;
$$;

create trigger trg_on_auth_user_created
  after insert on auth.users
  for each row execute function app_security.handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- 2e. Shared production HTTPS URL validator aligned with shared/siteUrl.ts
--     Rejects localhost, loopback, RFC 1918 private IPs, link-local, .local,
--     .localhost, .internal, and temporary AI Studio preview Run hosts.
-- -----------------------------------------------------------------------------
create or replace function public.is_valid_production_https_url(p_url text)
returns boolean
language plpgsql
immutable
as $$
declare
  v_trimmed text;
  v_rest text;
  v_authority text;
  v_host text;
  v_m text[];
  v_a integer;
  v_b integer;
begin
  if p_url is null then
    return false;
  end if;
  v_trimmed := trim(p_url);
  if v_trimmed = '' or v_trimmed !~* '^https://' then
    return false;
  end if;

  -- Strip scheme, path/query/hash, optional userinfo, and optional port
  v_rest := regexp_replace(v_trimmed, '^https://', '', 'i');
  v_authority := split_part(split_part(split_part(v_rest, '/', 1), '?', 1), '#', 1);
  if strpos(v_authority, '@') > 0 then
    v_authority := split_part(v_authority, '@', 2);
  end if;

  if v_authority like '[%' then
    v_host := lower(split_part(substr(v_authority, 2), ']', 1));
  else
    v_host := lower(split_part(v_authority, ':', 1));
  end if;

  if v_host = '' then
    return false;
  end if;

  if v_host in ('localhost', '127.0.0.1', '0.0.0.0', '::1')
     or v_host like '%.local'
     or v_host like '%.localhost'
     or v_host like '%.internal' then
    return false;
  end if;

  -- Temporary AI Studio dev/preview Cloud Run hosts (including region subdomains)
  if v_host ~* '^ais-(dev|pre)-[a-z0-9-]+(\.[a-z0-9-]+)*\.run\.app$' then
    return false;
  end if;

  -- RFC 1918 private IPv4 ranges and link-local 169.254.0.0/16
  v_m := regexp_match(v_host, '^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$');
  if v_m is not null then
    v_a := v_m[1]::integer;
    v_b := v_m[2]::integer;
    if v_a in (10, 127, 0)
       or (v_a = 192 and v_b = 168)
       or (v_a = 172 and v_b between 16 and 31)
       or (v_a = 169 and v_b = 254) then
      return false;
    end if;
  end if;

  return true;
end;
$$;

-- -----------------------------------------------------------------------------
-- 2f. Defense-in-depth: pharmacy public profile publication control (INSERT + UPDATE)
--     INSERT rules:
--       - For 'authenticated' and 'anon' (including Super Admins):
--         * MUST insert with is_published = false, published_at = NULL, published_by = NULL.
--         * Attempts to insert an already-published pharmacy or supply publication
--           metadata are rejected with an exception.
--       - For trusted service_role / administrative provisioning:
--         * If is_published = true, published_at defaults to UTC now() when omitted
--           and published_by defaults to auth.uid() when available.
--         * If is_published = false, published_at and published_by are cleared to NULL.
--     UPDATE rules:
--       - Only Pharmacy Owner or Super Admin may change is_published.
--       - NO client ('authenticated'/'anon'), including Owners and Super Admins,
--         may directly modify published_at or published_by.
--       - Transition false -> true sets published_at (UTC) and published_by (auth.uid()).
--       - Transition true -> false clears published_at and published_by.
--       - Unchanged publication state preserves existing metadata.
--       - Trusted service_role / administrative workflows remain supported.
-- -----------------------------------------------------------------------------
create or replace function app_security.restrict_pharmacy_publication()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('authenticated', 'anon') then
      if new.is_published is distinct from false then
        raise exception 'New pharmacies must be created unpublished (is_published = false). Use the controlled publication update after creation.';
      end if;

      if new.published_at is not null or new.published_by is not null then
        raise exception 'Publication metadata (published_at, published_by) is system-managed and must be NULL on insert.';
      end if;

      new.is_published := false;
      new.published_at := null;
      new.published_by := null;
      return new;
    end if;

    -- Trusted service_role / administrative provisioning path
    if new.is_published = true then
      new.published_at := coalesce(new.published_at, timezone('utc', now()));
      if new.published_by is null and auth.uid() is not null then
        new.published_by := auth.uid();
      end if;
    elsif new.is_published = false then
      new.published_at := null;
      new.published_by := null;
    end if;

    return new;
  end if;

  -- UPDATE path
  if current_user in ('authenticated', 'anon') then
    if new.published_at is distinct from old.published_at
       or new.published_by is distinct from old.published_by then
      raise exception 'Publication metadata (published_at, published_by) is system-managed and cannot be modified directly.';
    end if;

    if new.is_published is distinct from old.is_published
       and not app_security.has_pharmacy_role(old.id, array['pharmacy_owner']) then
      raise exception 'Only a Pharmacy Owner or Super Admin can publish or unpublish a pharmacy profile.';
    end if;
  end if;

  if new.is_published = true and old.is_published = false then
    if current_user in ('authenticated', 'anon') then
      new.published_at := timezone('utc', now());
      new.published_by := auth.uid();
    else
      new.published_at := coalesce(new.published_at, timezone('utc', now()));
      if new.published_by is null and auth.uid() is not null then
        new.published_by := auth.uid();
      end if;
    end if;
  elsif new.is_published = false and old.is_published = true then
    new.published_at := null;
    new.published_by := null;
  elsif current_user in ('authenticated', 'anon') then
    new.published_at := old.published_at;
    new.published_by := old.published_by;
  end if;

  return new;
end;
$$;

create trigger trg_restrict_pharmacy_publication_insert
  before insert on public.pharmacies
  for each row execute function app_security.restrict_pharmacy_publication();

create trigger trg_restrict_pharmacy_publication
  before update on public.pharmacies
  for each row execute function app_security.restrict_pharmacy_publication();

-- -----------------------------------------------------------------------------
-- 3. Seed compliance checklist rows (R1–R13 + H1–H6) for every pharmacy
-- -----------------------------------------------------------------------------
create or replace function public.seed_pharmacy_compliance_items(p_pharmacy_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.compliance_items (pharmacy_id, requirement_id, is_hospital_only, is_manual_only)
  values
    (p_pharmacy_id, 'R1',  false, false),
    (p_pharmacy_id, 'R2',  false, false),
    (p_pharmacy_id, 'R3',  false, false),
    (p_pharmacy_id, 'R4',  false, false),
    (p_pharmacy_id, 'R5',  false, false),
    (p_pharmacy_id, 'R6',  false, false),
    (p_pharmacy_id, 'R7',  false, false),
    (p_pharmacy_id, 'R8',  false, false),
    (p_pharmacy_id, 'R9',  false, false),
    (p_pharmacy_id, 'R10', false, false),
    (p_pharmacy_id, 'R11', false, true),  -- physical counter URL + QR display (manual only)
    (p_pharmacy_id, 'R12', false, false),
    (p_pharmacy_id, 'R13', false, true),  -- premises price-list display confirmation (manual component)
    (p_pharmacy_id, 'H1',  true,  false),
    (p_pharmacy_id, 'H2',  true,  false),
    (p_pharmacy_id, 'H3',  true,  false),
    (p_pharmacy_id, 'H4',  true,  false),
    (p_pharmacy_id, 'H5',  true,  false),
    (p_pharmacy_id, 'H6',  true,  false)
  on conflict (pharmacy_id, requirement_id) do nothing;
end;
$$;

create or replace function public.trg_after_pharmacy_insert_seed_compliance()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.seed_pharmacy_compliance_items(new.id);
  return new;
end;
$$;

create trigger trg_pharmacy_seed_compliance
  after insert on public.pharmacies
  for each row execute function public.trg_after_pharmacy_insert_seed_compliance();

-- -----------------------------------------------------------------------------
-- 4. Reset verified items to 'needs_review' when underlying data changes (§5H)
-- -----------------------------------------------------------------------------
create or replace function public.mark_compliance_needs_review(
  p_pharmacy_id uuid,
  p_req_ids text[],
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item record;
begin
  -- Guard against cascade deletes of parent pharmacies
  if not exists (select 1 from public.pharmacies where id = p_pharmacy_id) then
    return;
  end if;

  for v_item in
    select id, requirement_id, manual_status
    from public.compliance_items
    where pharmacy_id = p_pharmacy_id
      and requirement_id = any(p_req_ids)
      and manual_status = 'verified'
  loop
    update public.compliance_items
    set manual_status = 'needs_review'
    where id = v_item.id;

    insert into public.compliance_logs (
      pharmacy_id, compliance_item_id, requirement_id, old_status, new_status, note, changed_by
    )
    values (
      p_pharmacy_id, v_item.id, v_item.requirement_id, v_item.manual_status, 'needs_review', p_reason, auth.uid()
    );
  end loop;
end;
$$;

create or replace function public.trg_pharmacy_data_changed_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reqs text[] := array[]::text[];
begin
  if new.name is distinct from old.name then
    v_reqs := array_append(v_reqs, 'R1');
  end if;
  if new.licence_holder_name is distinct from old.licence_holder_name then
    v_reqs := array_append(v_reqs, 'R3');
  end if;
  if (new.address_line1, new.address_line2, new.locality, new.city, new.district, new.state, new.postal_code)
     is distinct from
     (old.address_line1, old.address_line2, old.locality, old.city, old.district, old.state, old.postal_code) then
    v_reqs := array_append(v_reqs, 'R4');
  end if;
  if new.public_url is distinct from old.public_url then
    v_reqs := v_reqs || array['R10', 'R11', 'R12'];
  end if;
  if new.hospital_pricing_published is distinct from old.hospital_pricing_published
     or new.pharmacy_type is distinct from old.pharmacy_type then
    v_reqs := array_append(v_reqs, 'H6');
  end if;
  if new.is_published is distinct from old.is_published then
    v_reqs := array_append(v_reqs, 'R10');
  end if;

  if array_length(v_reqs, 1) > 0 then
    perform public.mark_compliance_needs_review(new.id, v_reqs, 'Underlying pharmacy configuration changed.');
  end if;
  return new;
end;
$$;

create trigger trg_pharmacy_review_on_change
  after update on public.pharmacies
  for each row execute function public.trg_pharmacy_data_changed_review();

create or replace function public.trg_licence_changed_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.mark_compliance_needs_review(
    coalesce(new.pharmacy_id, old.pharmacy_id),
    array['R2'],
    'Drug licence record changed.'
  );
  return coalesce(new, old);
end;
$$;

create trigger trg_licence_review_on_change
  after insert or update or delete on public.drug_licences
  for each row execute function public.trg_licence_changed_review();

create or replace function public.trg_pharmacist_changed_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.mark_compliance_needs_review(
    coalesce(new.pharmacy_id, old.pharmacy_id),
    array['R5', 'R6', 'R7'],
    'Pharmacist record or photograph changed.'
  );
  return coalesce(new, old);
end;
$$;

create trigger trg_pharmacist_review_on_change
  after insert or update or delete on public.pharmacists
  for each row execute function public.trg_pharmacist_changed_review();

create or replace function public.trg_price_list_changed_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- A new price list requires reconfirming premises display (§5F)
  if tg_op = 'INSERT' then
    perform public.mark_compliance_needs_review(
      new.pharmacy_id,
      array['R13'],
      'New price list added; premises physical display must be reconfirmed.'
    );
  end if;
  return coalesce(new, old);
end;
$$;

create trigger trg_price_list_review_on_insert
  after insert on public.price_lists
  for each row execute function public.trg_price_list_changed_review();

create or replace function public.trg_hospital_pricing_changed_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.mark_compliance_needs_review(
    coalesce(new.pharmacy_id, old.pharmacy_id),
    array['H1', 'H2', 'H3', 'H4', 'H5', 'H6'],
    'Hospital pricing record changed.'
  );
  return coalesce(new, old);
end;
$$;

create trigger trg_hospital_pricing_review_on_change
  after insert or update or delete on public.hospital_pricing
  for each row execute function public.trg_hospital_pricing_changed_review();

-- -----------------------------------------------------------------------------
-- 5. Request-time weekly stock status calculation (Asia/Kolkata, 7-day cycle)
-- -----------------------------------------------------------------------------
create or replace function public.get_stock_update_status(p_pharmacy_id uuid)
returns table (
  status text,
  last_published_at timestamptz,
  next_due_at timestamptz,
  days_until_due integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_last timestamptz;
  v_due timestamptz;
  v_now_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_due_ist date;
  v_diff integer;
begin
  if auth.uid() is not null and not app_security.is_pharmacy_member(p_pharmacy_id) then
    raise exception 'Not authorised to view stock update status for this pharmacy.';
  end if;

  select iu.published_at, iu.due_at
  into v_last, v_due
  from public.inventory_updates iu
  where iu.pharmacy_id = p_pharmacy_id
    and iu.status = 'published'
  order by iu.published_at desc
  limit 1;

  if v_last is null then
    return query select 'never_published'::text, null::timestamptz, null::timestamptz, null::integer;
    return;
  end if;

  if v_due is null then
    v_due := v_last + interval '7 days';
  end if;

  v_due_ist := (v_due at time zone 'Asia/Kolkata')::date;
  v_diff := v_due_ist - v_now_ist;

  if now() > v_due then
    return query select 'overdue'::text, v_last, v_due, v_diff;
  elsif v_diff <= 2 then
    return query select 'due_soon'::text, v_last, v_due, v_diff;
  else
    return query select 'up_to_date'::text, v_last, v_due, v_diff;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Atomic weekly stock snapshot publish (§5D)
-- Excludes expired batches from public availability calculation.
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
  -- Expired batches (expiry_date < today IST) NEVER count toward availability!
  with valid_stock as (
    select
      m.id as medicine_id,
      count(b.id) > 0 as has_batches,
      coalesce(sum(b.quantity) filter (where b.expiry_date >= v_today_ist), 0)::integer as non_expired_qty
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
    strength, dosage_form, category,
    availability_status, public_quantity, is_featured, image_path,
    stock_updated_at
  )
  select
    p_pharmacy_id, v_update_id, c.medicine_id,
    c.medicine_name, c.brand_name, c.generic_name, c.manufacturer_name,
    c.strength, c.dosage_form, c.category,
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

-- -----------------------------------------------------------------------------
-- 7. Automatic data-presence checks for Compliance Centre (R1–R10, R12, H1–H6)
-- Does NOT auto-verify human checks (R11, premises R13, or manual_status).
-- -----------------------------------------------------------------------------
create or replace function public.recompute_compliance_checks(p_pharmacy_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p public.pharmacies%rowtype;
  v_stock_status text;
  v_now timestamptz := timezone('utc', now());
  v_has_licences boolean;
  v_has_ph_name boolean;
  v_has_ph_reg boolean;
  v_has_ph_photo boolean;
  v_has_pub_meds boolean;
  v_has_pub_price_list boolean;
  v_has_premises_confirm boolean;
  v_hosp_total integer := 0;
  v_hosp_mfr integer := 0;
  v_hosp_brand integer := 0;
  v_hosp_generic integer := 0;
  v_hosp_ptr integer := 0;
  v_hosp_ptc integer := 0;
  v_is_public_url_valid boolean;
begin
  if auth.uid() is not null and not app_security.is_pharmacy_member(p_pharmacy_id) then
    raise exception 'Not authorised to recompute compliance checks for this pharmacy.';
  end if;

  select * into v_p from public.pharmacies where id = p_pharmacy_id;
  if not found then
    return;
  end if;

  select s.status into v_stock_status from public.get_stock_update_status(p_pharmacy_id) s;

  select exists (
    select 1 from public.drug_licences dl where dl.pharmacy_id = p_pharmacy_id and dl.is_published = true
  ) into v_has_licences;

  select exists (
    select 1 from public.pharmacists ph where ph.pharmacy_id = p_pharmacy_id and ph.is_active = true and ph.is_published = true and length(trim(ph.full_name)) > 0
  ) into v_has_ph_name;

  select exists (
    select 1 from public.pharmacists ph where ph.pharmacy_id = p_pharmacy_id and ph.is_active = true and ph.is_published = true and coalesce(trim(ph.registration_number), '') <> ''
  ) into v_has_ph_reg;

  select exists (
    select 1 from public.pharmacists ph where ph.pharmacy_id = p_pharmacy_id and ph.is_active = true and ph.is_published = true and coalesce(trim(ph.photo_path), '') <> ''
  ) into v_has_ph_photo;

  select exists (
    select 1 from public.public_medicines_latest pm where pm.pharmacy_id = p_pharmacy_id
  ) into v_has_pub_meds;

  select exists (
    select 1 from public.price_lists pl where pl.pharmacy_id = p_pharmacy_id and pl.status = 'published'
  ) into v_has_pub_price_list;

  select exists (
    select 1 from public.price_lists pl where pl.pharmacy_id = p_pharmacy_id and pl.status = 'published' and pl.premises_confirmed_at is not null
  ) into v_has_premises_confirm;

  v_is_public_url_valid := public.is_valid_production_https_url(v_p.public_url);

  -- Update automatic data flags without touching human verification status
  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = coalesce(trim(v_p.name), '') <> '',
    auto_check_message = case when coalesce(trim(v_p.name), '') <> '' then 'Pharmacy name configured.' else 'Not configured.' end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R1';

  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = v_has_licences,
    auto_check_message = case when v_has_licences then 'At least one published drug licence present.' else 'No published drug licence found.' end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R2';

  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = coalesce(trim(v_p.licence_holder_name), '') <> '',
    auto_check_message = case when coalesce(trim(v_p.licence_holder_name), '') <> '' then 'Licence holder name configured.' else 'Not configured.' end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R3';

  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = (coalesce(trim(v_p.address_line1), '') <> '' and coalesce(trim(v_p.city), '') <> '' and coalesce(trim(v_p.postal_code), '') <> ''),
    auto_check_message = case when (coalesce(trim(v_p.address_line1), '') <> '' and coalesce(trim(v_p.city), '') <> '' and coalesce(trim(v_p.postal_code), '') <> '') then 'Premises address configured.' else 'Complete premises address missing.' end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R4';

  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = v_has_ph_name,
    auto_check_message = case when v_has_ph_name then 'Published appointed pharmacist name present.' else 'No published pharmacist found.' end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R5';

  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = v_has_ph_reg,
    auto_check_message = case when v_has_ph_reg then 'Pharmacist registration number published.' else 'Registration number missing.' end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R6';

  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = v_has_ph_photo,
    auto_check_message = case when v_has_ph_photo then 'Pharmacist photograph uploaded and published.' else 'Pharmacist photograph missing.' end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R7';

  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = (v_p.is_published and v_has_pub_meds),
    auto_check_message = case
      when not v_p.is_published then 'Pharmacy profile is not published yet; medicine stock is not publicly visible.'
      when v_has_pub_meds then 'Published medicine stock records visible publicly.'
      else 'No published medicine stock records yet.'
    end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R8';

  -- R9 automatically becomes incomplete again when overdue
  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = v_stock_status in ('up_to_date', 'due_soon'),
    auto_check_message = case
      when v_stock_status = 'up_to_date' then 'Weekly stock update is up to date.'
      when v_stock_status = 'due_soon' then 'Weekly stock update is due soon.'
      when v_stock_status = 'overdue' then 'OVERDUE: More than 7 days since last stock publish.'
      else 'Never published.'
    end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R9';

  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = (
      v_p.is_published
      and coalesce(v_p.page_visibility->>'medicines', 'true') = 'true'
      and coalesce(v_p.page_visibility->>'compliance', 'true') = 'true'
    ),
    auto_check_message = case
      when not v_p.is_published then 'Pharmacy profile is unpublished and hidden from public access.'
      when coalesce(v_p.page_visibility->>'medicines', 'true') = 'true'
           and coalesce(v_p.page_visibility->>'compliance', 'true') = 'true'
        then 'Published pharmacy profile and mandatory public pages accessible without login.'
      else 'One or more mandatory public pages are hidden.'
    end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R10';

  -- R11 is strictly manual only (physical counter display)
  update public.compliance_items set auto_checked_at = v_now,
    auto_check_message = 'Manual physical verification required at the pharmacy counter.'
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R11';

  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = (v_p.qr_last_generated_url is not null and v_p.qr_last_generated_url = v_p.public_url and v_is_public_url_valid),
    auto_check_message = case
      when not v_is_public_url_valid then 'Production HTTPS public URL required before generating printable QR code.'
      when v_p.qr_last_generated_url = v_p.public_url then 'QR code generated for current public URL.'
      else 'QR code needs regenerating for current public URL.'
    end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R12';

  -- R13 tracks online presence in message; premises confirmation remains manual
  update public.compliance_items set auto_checked_at = v_now,
    auto_data_present = (v_has_pub_price_list and v_has_premises_confirm),
    auto_check_message = case
      when v_has_pub_price_list and v_has_premises_confirm then 'Price list published online and premises display confirmed.'
      when v_has_pub_price_list then 'Price list published online; premises physical display NOT yet confirmed.'
      else 'No published price list yet. Manual premises check required.'
    end
  where pharmacy_id = p_pharmacy_id and requirement_id = 'R13';

  -- Hospital-mode checks (H1–H6)
  if v_p.pharmacy_type = 'hospital' then
    select
      count(*)::integer,
      count(*) filter (where coalesce(trim(manufacturer_name), '') <> '')::integer,
      count(*) filter (where coalesce(trim(brand_name), '') <> '')::integer,
      count(*) filter (where coalesce(trim(generic_name), '') <> '')::integer,
      count(*) filter (where ptr >= 0)::integer,
      count(*) filter (where ptc >= 0)::integer
    into v_hosp_total, v_hosp_mfr, v_hosp_brand, v_hosp_generic, v_hosp_ptr, v_hosp_ptc
    from public.hospital_pricing
    where pharmacy_id = p_pharmacy_id and is_published = true;

    update public.compliance_items set auto_checked_at = v_now, auto_data_present = (v_hosp_total > 0 and v_hosp_mfr = v_hosp_total),
      auto_check_message = format('%s/%s published pricing rows include manufacturer name.', v_hosp_mfr, v_hosp_total)
    where pharmacy_id = p_pharmacy_id and requirement_id = 'H1';

    update public.compliance_items set auto_checked_at = v_now, auto_data_present = (v_hosp_total > 0 and v_hosp_brand = v_hosp_total),
      auto_check_message = format('%s/%s published pricing rows include brand name.', v_hosp_brand, v_hosp_total)
    where pharmacy_id = p_pharmacy_id and requirement_id = 'H2';

    update public.compliance_items set auto_checked_at = v_now, auto_data_present = (v_hosp_total > 0 and v_hosp_generic = v_hosp_total),
      auto_check_message = format('%s/%s published pricing rows include generic name.', v_hosp_generic, v_hosp_total)
    where pharmacy_id = p_pharmacy_id and requirement_id = 'H3';

    update public.compliance_items set auto_checked_at = v_now, auto_data_present = (v_hosp_total > 0 and v_hosp_ptr = v_hosp_total),
      auto_check_message = format('%s/%s published pricing rows include PTR.', v_hosp_ptr, v_hosp_total)
    where pharmacy_id = p_pharmacy_id and requirement_id = 'H4';

    update public.compliance_items set auto_checked_at = v_now, auto_data_present = (v_hosp_total > 0 and v_hosp_ptc = v_hosp_total),
      auto_check_message = format('%s/%s published pricing rows include PTC.', v_hosp_ptc, v_hosp_total)
    where pharmacy_id = p_pharmacy_id and requirement_id = 'H5';

    update public.compliance_items set auto_checked_at = v_now, auto_data_present = (v_p.hospital_pricing_published = true and v_hosp_total > 0),
      auto_check_message = case when v_p.hospital_pricing_published and v_hosp_total > 0 then 'Hospital pricing page published publicly.' else 'Hospital pricing page not yet published or has no published rows.' end
    where pharmacy_id = p_pharmacy_id and requirement_id = 'H6';
  end if;
end;
$$;

-- Restrict RPC execution to authenticated users only
revoke all on function public.seed_pharmacy_compliance_items(uuid) from public, anon, authenticated;
revoke all on function public.mark_compliance_needs_review(uuid, text[], text) from public, anon, authenticated;
revoke all on function public.trg_after_pharmacy_insert_seed_compliance() from public, anon, authenticated;
revoke all on function public.trg_pharmacy_data_changed_review() from public, anon, authenticated;
revoke all on function public.trg_licence_changed_review() from public, anon, authenticated;
revoke all on function public.trg_pharmacist_changed_review() from public, anon, authenticated;
revoke all on function public.trg_price_list_changed_review() from public, anon, authenticated;
revoke all on function public.trg_hospital_pricing_changed_review() from public, anon, authenticated;
revoke all on function app_security.prevent_self_role_escalation() from public, anon, authenticated;
revoke all on function app_security.restrict_compliance_verification() from public, anon, authenticated;
revoke all on function app_security.restrict_user_self_update() from public, anon, authenticated;
revoke all on function app_security.restrict_pharmacist_self_update() from public, anon, authenticated;
revoke all on function app_security.restrict_pharmacy_publication() from public, anon, authenticated;
revoke all on function app_security.handle_new_auth_user() from public, anon, authenticated;
revoke all on function public.publish_weekly_stock_snapshot(uuid, boolean, boolean, text) from public, anon;
revoke all on function public.recompute_compliance_checks(uuid) from public, anon;
revoke all on function public.get_stock_update_status(uuid) from public, anon;
revoke all on function public.is_valid_production_https_url(text) from public, anon;

grant execute on function public.publish_weekly_stock_snapshot(uuid, boolean, boolean, text) to authenticated;
grant execute on function public.recompute_compliance_checks(uuid) to authenticated;
grant execute on function public.get_stock_update_status(uuid) to authenticated;
grant execute on function public.is_valid_production_https_url(text) to authenticated;

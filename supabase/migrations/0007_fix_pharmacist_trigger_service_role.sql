-- =============================================================================
-- Migration 0007: Fix restrict_pharmacist_self_update() for service_role writes
-- Target: Supabase (PostgreSQL 15+)
--
-- Status: Applied manually in Supabase by project owner.
--
-- Problem fixed:
--   In Migration 0006, app_security.restrict_pharmacist_self_update() ran as
--   SECURITY INVOKER with single-expression conditions:
--     if v_is_client and not app_security.has_pharmacy_role(...) then
--   Because PostgreSQL does not guarantee short-circuit evaluation for SQL AND,
--   service_role INSERT/UPDATE statements on public.pharmacists still evaluated
--   app_security.has_pharmacy_role(...), raising:
--     42501: permission denied for schema app_security
--   (since Migration 0002 grants app_security USAGE/EXECUTE only to authenticated).
--
-- Fix:
--   Nest `if not app_security.has_pharmacy_role(...) then` inside a separate
--   `if v_is_client then` block on both INSERT and UPDATE, matching Migration
--   0004's restrict_pharmacy_publication() pattern. No grants are widened, no
--   storage policies are changed, and every client check and unconditional
--   consent/verification clearing rule remains identical.
-- =============================================================================

begin;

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
    if v_is_client then
      if not app_security.has_pharmacy_role(new.pharmacy_id, array['pharmacy_owner']) then
        if new.photo_consent_recorded_at is not null
           or new.photo_consent_recorded_by is not null
           or new.qualifications_verified is distinct from false
           or new.qualifications_verified_at is not null
           or new.qualifications_verified_by is not null then
          raise exception 'Only a Pharmacy Owner or Super Admin can record pharmacist photo consent or verify qualifications.';
        end if;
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
  if v_is_client then
    if not app_security.has_pharmacy_role(old.pharmacy_id, array['pharmacy_owner']) then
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
    if v_is_client then
      new.photo_consent_recorded_at := v_now;
      new.photo_consent_recorded_by := auth.uid();
    else
      new.photo_consent_recorded_at := coalesce(new.photo_consent_recorded_at, v_now);
      new.photo_consent_recorded_by := coalesce(new.photo_consent_recorded_by, auth.uid());
    end if;
  elsif v_is_client then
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
    if v_is_client then
      new.qualifications_verified_at := v_now;
      new.qualifications_verified_by := auth.uid();
    else
      new.qualifications_verified_at := coalesce(new.qualifications_verified_at, v_now);
      new.qualifications_verified_by := coalesce(new.qualifications_verified_by, auth.uid());
    end if;
  elsif v_is_client then
    new.qualifications_verified_at := old.qualifications_verified_at;
    new.qualifications_verified_by := old.qualifications_verified_by;
  end if;

  return new;
end;
$$;

revoke all on function app_security.restrict_pharmacist_self_update() from public, anon, authenticated;

commit;

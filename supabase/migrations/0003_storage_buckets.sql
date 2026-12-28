-- =============================================================================
-- Migration 0003: Private-by-Default Storage Buckets & Tenant Storage Policies
-- Target: Supabase Storage (PostgreSQL 15+)
--
-- Security safeguards (§6, §7):
--   - All buckets start PRIVATE (public = false). Draft/unapproved files are
--     never directly fetchable by URL guessing.
--   - Published logos, pharmacist photos, medicine images, and price lists are
--     served via server-verified endpoints (or short-lived signed URLs) after
--     checking publication status in PostgreSQL.
--   - No SVG, HTML, or executable uploads allowed.
--   - Every object path MUST begin with '<pharmacy_id>/' to isolate tenants.
--   - Image limit: 5 MB | Document limit: 10 MB
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'pharmacy-logos',
    'pharmacy-logos',
    false,
    5242880,
    array['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'pharmacist-photos',
    'pharmacist-photos',
    false,
    5242880,
    array['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'medicine-images',
    'medicine-images',
    false,
    5242880,
    array['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'price-list-docs',
    'price-list-docs',
    false,
    10485760,
    array[
      'application/pdf',
      'text/csv',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel'
    ]
  ),
  (
    'private-docs',
    'private-docs',
    false,
    10485760,
    array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
  )
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Helper: extract leading UUID pharmacy_id segment from storage object path
create or replace function app_security.storage_pharmacy_id(p_name text)
returns uuid
language plpgsql
immutable
as $$
declare
  v_first text;
begin
  v_first := split_part(p_name, '/', 1);
  if v_first ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return v_first::uuid;
  end if;
  return null;
end;
$$;

grant execute on function app_security.storage_pharmacy_id(text) to authenticated;

-- -----------------------------------------------------------------------------
-- Storage RLS Policies (tenant-scoped via leading '<pharmacy_id>/' folder)
-- -----------------------------------------------------------------------------

-- Pharmacy Logos: members read; Super Admin or Owner upload/update/delete
create policy storage_logos_select
  on storage.objects for select to authenticated
  using (
    bucket_id = 'pharmacy-logos'
    and app_security.is_pharmacy_member(app_security.storage_pharmacy_id(name))
  );

create policy storage_logos_write_owner
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'pharmacy-logos'
    and app_security.has_pharmacy_role(app_security.storage_pharmacy_id(name), array['pharmacy_owner'])
  );

create policy storage_logos_delete_owner
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'pharmacy-logos'
    and app_security.has_pharmacy_role(app_security.storage_pharmacy_id(name), array['pharmacy_owner'])
  );

-- Pharmacist Photos: members read; Owner or Pharmacist upload
create policy storage_pharmacists_select
  on storage.objects for select to authenticated
  using (
    bucket_id = 'pharmacist-photos'
    and app_security.is_pharmacy_member(app_security.storage_pharmacy_id(name))
  );

create policy storage_pharmacists_write
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'pharmacist-photos'
    and app_security.has_pharmacy_role(app_security.storage_pharmacy_id(name), array['pharmacy_owner', 'pharmacist'])
  );

create policy storage_pharmacists_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'pharmacist-photos'
    and app_security.has_pharmacy_role(app_security.storage_pharmacy_id(name), array['pharmacy_owner'])
  );

-- Medicine Images: all pharmacy members read/upload; Owner delete
create policy storage_medicines_select
  on storage.objects for select to authenticated
  using (
    bucket_id = 'medicine-images'
    and app_security.is_pharmacy_member(app_security.storage_pharmacy_id(name))
  );

create policy storage_medicines_write
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'medicine-images'
    and app_security.is_pharmacy_member(app_security.storage_pharmacy_id(name))
  );

create policy storage_medicines_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'medicine-images'
    and app_security.has_pharmacy_role(app_security.storage_pharmacy_id(name), array['pharmacy_owner'])
  );

-- Price List Docs: members read & upload drafts; Owner delete
create policy storage_price_lists_select
  on storage.objects for select to authenticated
  using (
    bucket_id = 'price-list-docs'
    and app_security.is_pharmacy_member(app_security.storage_pharmacy_id(name))
  );

create policy storage_price_lists_write
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'price-list-docs'
    and app_security.is_pharmacy_member(app_security.storage_pharmacy_id(name))
  );

create policy storage_price_lists_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'price-list-docs'
    and app_security.has_pharmacy_role(app_security.storage_pharmacy_id(name), array['pharmacy_owner'])
  );

-- Private Docs (e.g., sensitive licence scans): strictly Owner/Super Admin ONLY
create policy storage_private_docs_owner
  on storage.objects for all to authenticated
  using (
    bucket_id = 'private-docs'
    and app_security.has_pharmacy_role(app_security.storage_pharmacy_id(name), array['pharmacy_owner'])
  )
  with check (
    bucket_id = 'private-docs'
    and app_security.has_pharmacy_role(app_security.storage_pharmacy_id(name), array['pharmacy_owner'])
  );

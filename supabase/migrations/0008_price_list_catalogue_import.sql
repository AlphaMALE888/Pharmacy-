-- =============================================================================
-- Migration 0008: Price List Medicine Extraction, Import Review & Public Search
-- Target: Supabase PostgreSQL 15+
--
-- Goals (strictly backward-compatible, zero destructive SQL, zero weakened RLS):
--   1. Add composite unique constraint (id, pharmacy_id) on public.price_lists so
--      child import rows cannot cross pharmacy boundaries at the DB level.
--   2. Add nullable additive tracking columns on public.medicines:
--        - source_price_list_id (links medicines imported from a price list)
--        - availability_confirmed (defaults true for existing rows; false for
--          price-list imports so stock is NEVER falsely marked available/unavailable)
--   3. Create strictly private public.price_list_items table holding extracted,
--      reviewed, and confirmed medicine entries from uploaded price lists.
--      RLS enabled with tenant-scoped policies matching public.price_lists.
--   4. Update public.public_medicines_latest (security_barrier = true) to union:
--        (a) latest published_stock snapshot rows (honoring availability_confirmed)
--        (b) confirmed entries from PUBLISHED price lists for published pharmacies
--            whose linked medicine is not archived & show_publicly = true and not
--            already covered by the latest weekly published_stock snapshot.
--      Emits availability_status = 'availability_not_confirmed' and
--      public_quantity = NULL for unconfirmed price-list entries.
--      DRAFT price lists and UNCONFIRMED extracted rows remain strictly invisible.
-- =============================================================================

begin;

-- 1. Ensure composite unique constraint on public.price_lists for tenant-safe FKs
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'price_lists_id_pharmacy_uq'
      and conrelid = 'public.price_lists'::regclass
  ) then
    alter table public.price_lists
      add constraint price_lists_id_pharmacy_uq unique (id, pharmacy_id);
  end if;
end $$;

-- 2. Additive nullable/defaulted columns on public.medicines
alter table public.medicines
  add column if not exists source_price_list_id uuid
    references public.price_lists(id) on delete set null;

alter table public.medicines
  add column if not exists availability_confirmed boolean not null default true;

create index if not exists medicines_source_price_list_idx
  on public.medicines (pharmacy_id, source_price_list_id)
  where source_price_list_id is not null;

-- 3. Private staging & review table for extracted price list entries
create table if not exists public.price_list_items (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  price_list_id uuid not null,
  row_index integer not null check (row_index >= 1),
  medicine_name text not null check (length(trim(medicine_name)) >= 1),
  brand_name text,
  generic_name text,
  manufacturer_name text,
  strength text,
  dosage_form text,
  pack_unit text,
  category text,
  mrp numeric(12, 2) check (mrp is null or mrp >= 0),
  confidence text not null default 'high'
    check (confidence in ('high', 'low', 'none')),
  extraction_note text,
  review_status text not null default 'pending'
    check (review_status in ('pending', 'confirmed', 'skipped')),
  duplicate_action text not null default 'create_new'
    check (duplicate_action in ('create_new', 'link_existing', 'skip')),
  linked_medicine_id uuid,
  update_existing_mrp boolean not null default false,
  published_medicine_id uuid,
  confirmed_by uuid references public.users(id) on delete set null,
  confirmed_at timestamptz,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint price_list_items_price_list_fk
    foreign key (price_list_id, pharmacy_id)
    references public.price_lists(id, pharmacy_id)
    on delete cascade,
  constraint price_list_items_linked_medicine_fk
    foreign key (linked_medicine_id, pharmacy_id)
    references public.medicines(id, pharmacy_id)
    on delete set null,
  constraint price_list_items_published_medicine_fk
    foreign key (published_medicine_id, pharmacy_id)
    references public.medicines(id, pharmacy_id)
    on delete set null,
  constraint price_list_items_list_row_uq
    unique (price_list_id, row_index)
);

create index if not exists price_list_items_pharmacy_list_idx
  on public.price_list_items (pharmacy_id, price_list_id, row_index);

create index if not exists price_list_items_review_idx
  on public.price_list_items (pharmacy_id, price_list_id, review_status);

create index if not exists price_list_items_published_med_idx
  on public.price_list_items (pharmacy_id, published_medicine_id)
  where published_medicine_id is not null;

drop trigger if exists trg_price_list_items_updated_at on public.price_list_items;
create trigger trg_price_list_items_updated_at
  before update on public.price_list_items
  for each row execute function public.set_updated_at();

-- Strict Row Level Security on public.price_list_items
alter table public.price_list_items enable row level security;

drop policy if exists price_list_items_select_member on public.price_list_items;
create policy price_list_items_select_member
  on public.price_list_items for select to authenticated
  using (app_security.is_pharmacy_member(pharmacy_id));

drop policy if exists price_list_items_insert_scoped on public.price_list_items;
create policy price_list_items_insert_scoped
  on public.price_list_items for insert to authenticated
  with check (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      app_security.has_pharmacy_role(pharmacy_id, array['pharmacist', 'inventory_manager'])
      and exists (
        select 1
        from public.price_lists pl
        where pl.id = price_list_items.price_list_id
          and pl.pharmacy_id = price_list_items.pharmacy_id
          and pl.status = 'draft'
      )
    )
  );

drop policy if exists price_list_items_update_scoped on public.price_list_items;
create policy price_list_items_update_scoped
  on public.price_list_items for update to authenticated
  using (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      app_security.has_pharmacy_role(pharmacy_id, array['pharmacist', 'inventory_manager'])
      and exists (
        select 1
        from public.price_lists pl
        where pl.id = price_list_items.price_list_id
          and pl.pharmacy_id = price_list_items.pharmacy_id
          and pl.status = 'draft'
      )
    )
  )
  with check (
    app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner'])
    or (
      app_security.has_pharmacy_role(pharmacy_id, array['pharmacist', 'inventory_manager'])
      and exists (
        select 1
        from public.price_lists pl
        where pl.id = price_list_items.price_list_id
          and pl.pharmacy_id = price_list_items.pharmacy_id
          and pl.status = 'draft'
      )
    )
  );

drop policy if exists price_list_items_delete_owner on public.price_list_items;
create policy price_list_items_delete_owner
  on public.price_list_items for delete to authenticated
  using (app_security.has_pharmacy_role(pharmacy_id, array['pharmacy_owner']));

revoke all on table public.price_list_items from public, anon;
grant select, insert, update, delete on table public.price_list_items to authenticated;

-- 4. Upgrade public.public_medicines_latest (same 17 columns, strictly backward-compatible)
--    Combines:
--      (a) Latest published weekly stock snapshot rows (staff-managed availability)
--      (b) Confirmed entries from PUBLISHED price lists whose linked medicine is
--          not archived, show_publicly = true, and not already in the latest weekly snapshot.
--          Emits availability_status = 'availability_not_confirmed', public_quantity = NULL,
--          stock_updated_at = NULL.
--    Draft price lists and unconfirmed extracted rows are NEVER exposed.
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
),
weekly_rows as (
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
    case
      when coalesce(m.availability_confirmed, true) = false then 'availability_not_confirmed'
      else ps.availability_status
    end as availability_status,
    case
      when coalesce(m.availability_confirmed, true) = true and p.show_public_quantities = true
        then ps.public_quantity
      else null
    end as public_quantity,
    ps.is_featured,
    ps.image_path,
    case
      when coalesce(m.availability_confirmed, true) = false then null::timestamptz
      else ps.stock_updated_at
    end as stock_updated_at,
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
    and m.show_publicly = true
),
price_list_rows as (
  select distinct on (pli.pharmacy_id, m.id)
    pli.id,
    pli.pharmacy_id,
    m.id as medicine_id,
    m.medicine_name,
    m.brand_name,
    m.generic_name,
    m.manufacturer_name,
    m.strength,
    m.dosage_form,
    m.category,
    'availability_not_confirmed'::text as availability_status,
    null::integer as public_quantity,
    m.is_featured,
    m.image_path,
    null::timestamptz as stock_updated_at,
    coalesce(m.pack_unit, pli.pack_unit) as pack_unit,
    coalesce(pli.mrp, m.mrp) as mrp
  from public.price_list_items pli
  join public.price_lists pl
    on pl.id = pli.price_list_id
    and pl.pharmacy_id = pli.pharmacy_id
  join public.medicines m
    on m.id = pli.published_medicine_id
    and m.pharmacy_id = pli.pharmacy_id
  join public.pharmacies p
    on p.id = pli.pharmacy_id
  where p.is_published = true
    and pl.status = 'published'
    and pli.review_status = 'confirmed'
    and pli.duplicate_action in ('create_new', 'link_existing')
    and m.is_archived = false
    and m.show_publicly = true
    and not exists (
      select 1
      from weekly_rows wr
      where wr.pharmacy_id = pli.pharmacy_id
        and wr.medicine_id = m.id
    )
  order by
    pli.pharmacy_id,
    m.id,
    pl.effective_date desc nulls last,
    pl.published_at desc nulls last,
    pli.updated_at desc
)
select * from weekly_rows
union all
select * from price_list_rows;

-- Mandatory after every CREATE OR REPLACE VIEW in schema public
revoke all on table public.public_medicines_latest from public, anon, authenticated;
grant select on table public.public_medicines_latest to anon, authenticated;

commit;

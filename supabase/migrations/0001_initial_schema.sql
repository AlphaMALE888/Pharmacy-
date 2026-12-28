-- =============================================================================
-- Migration 0001: Initial Multi-Tenant Pharmacy Disclosure Schema
-- Target: Supabase (PostgreSQL 15+)
--
-- Requirements Coverage:
--   R1–R13 (mandatory retail & hospital disclosures)
--   H1–H6  (hospital pharmacy mode only)
--   Append-only audit & compliance logs
--   Strict numeric pricing, UUID PKs, multi-tenant pharmacy_id isolation
--   Composite FKs prevent cross-tenant child-to-parent linkage
-- =============================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- -----------------------------------------------------------------------------
-- Utility trigger: keep updated_at current on row mutations
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := timezone('utc', now());
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- Utility trigger: prevent UPDATE or DELETE on append-only audit tables
-- -----------------------------------------------------------------------------
create or replace function public.prevent_log_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Table % is append-only; % operations are prohibited.', tg_table_name, tg_op;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. pharmacies (Tenant root)
-- Note: Mandatory fields remain NULL until configured by the pharmacy (§2.4).
-- Never seed placeholder values that could look real.
-- -----------------------------------------------------------------------------
create table public.pharmacies (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique
    check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and length(slug) between 2 and 80),
  name text,                                      -- R1
  pharmacy_type text not null default 'retail'    -- Retail or Hospital (§2.2, §5E)
    check (pharmacy_type in ('retail', 'hospital')),
  licence_holder_name text,                       -- R3
  address_line1 text,                             -- R4
  address_line2 text,
  locality text,
  city text,
  district text,
  state text not null default 'Uttar Pradesh',
  postal_code text
    check (postal_code is null or postal_code ~ '^[0-9]{6}$'),
  phone text,
  email text,
  introduction text,
  operating_hours jsonb not null default '{}'::jsonb,
  map_url text
    check (map_url is null or map_url ~ '^https?://'),
  map_embed_url text
    check (map_embed_url is null or map_embed_url ~ '^https://'),
  logo_path text,
  brand_colors jsonb not null default jsonb_build_object(
    'primary', '#173D32',
    'secondary', '#244F40',
    'accent', '#A6B89D',
    'background', '#F6F7F2',
    'surface', '#FFFFFF',
    'text', '#202923',
    'muted', '#5F6B63',
    'border', '#E2E7DF'
  ),
  social_links jsonb not null default '{}'::jsonb,
  seo_title text,
  seo_description text,
  public_url text                                 -- R10, R12 (canonical URL for QR)
    check (public_url is null or public_url ~ '^https?://'),
  page_visibility jsonb not null default jsonb_build_object(
    'about', true,
    'pharmacist', true,
    'medicines', true,
    'hospital_pricing', false,
    'contact', true,
    'compliance', true
  ),
  hospital_pricing_published boolean not null default false, -- H6
  show_public_quantities boolean not null default false,     -- §2.5 default: status only
  expiry_alert_days integer not null default 90
    check (expiry_alert_days between 1 and 365),
  legal_citation_note text,                       -- §2.5 blank unless pharmacy enters it
  is_primary boolean not null default false,      -- single configured pharmacy at '/'
  is_published boolean not null default false,    -- explicit public website publication gate
  published_at timestamptz,
  published_by uuid,
  is_demo boolean not null default false,         -- DEMO pharmacy excluded from SEO
  qr_last_generated_url text,
  qr_generated_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint pharmacies_publish_chk check (
    is_published = false or published_at is not null
  )
);

-- Ensure at most one primary pharmacy serves '/'
create unique index pharmacies_single_primary_idx
  on public.pharmacies (is_primary)
  where is_primary = true;

create index pharmacies_public_published_idx
  on public.pharmacies (is_published, is_primary)
  where is_published = true;

create trigger trg_pharmacies_updated_at
  before update on public.pharmacies
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 2. users (App profile mirror linked to Supabase auth.users)
-- -----------------------------------------------------------------------------
create table public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  full_name text not null check (length(trim(full_name)) >= 1),
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create trigger trg_users_updated_at
  before update on public.users
  for each row execute function public.set_updated_at();

alter table public.pharmacies
  add constraint pharmacies_published_by_fk
  foreign key (published_by)
  references public.users(id)
  on delete set null;

-- -----------------------------------------------------------------------------
-- 3. user_roles (Tenant membership & RBAC matrix from §6)
-- Note: pharmacy_id is NULL strictly for global super_admin role.
-- -----------------------------------------------------------------------------
create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  pharmacy_id uuid references public.pharmacies(id) on delete cascade,
  role text not null
    check (role in ('super_admin', 'pharmacy_owner', 'pharmacist', 'inventory_manager')),
  can_publish_weekly_stock boolean not null default false, -- owner grant for inventory_manager
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint user_roles_super_admin_scope_chk check (
    (role = 'super_admin' and pharmacy_id is null) or
    (role <> 'super_admin' and pharmacy_id is not null)
  )
);

create unique index user_roles_user_pharmacy_uq
  on public.user_roles (user_id, pharmacy_id)
  where pharmacy_id is not null;

create unique index user_roles_super_admin_uq
  on public.user_roles (user_id)
  where role = 'super_admin';

create index user_roles_pharmacy_idx on public.user_roles (pharmacy_id);
create index user_roles_user_idx on public.user_roles (user_id);

create trigger trg_user_roles_updated_at
  before update on public.user_roles
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. pharmacists (Supports multiple pharmacists per pharmacy, §2.5, R5–R7)
-- -----------------------------------------------------------------------------
create table public.pharmacists (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  linked_user_id uuid references public.users(id) on delete set null,
  full_name text not null check (length(trim(full_name)) >= 1), -- R5
  registration_number text,                                       -- R6
  registration_council text,
  designation text,
  qualifications text,
  professional_bio text,
  photo_path text,                                                -- R7
  photo_captured_at date,                                         -- recency confirmation
  appointment_date date,
  is_active boolean not null default true,
  is_published boolean not null default false,
  display_order integer not null default 0,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index pharmacists_pharmacy_idx on public.pharmacists (pharmacy_id);
create index pharmacists_public_idx
  on public.pharmacists (pharmacy_id, display_order)
  where is_active = true and is_published = true;

create trigger trg_pharmacists_updated_at
  before update on public.pharmacists
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. drug_licences (Multiple licence numbers per pharmacy, R2)
-- -----------------------------------------------------------------------------
create table public.drug_licences (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  licence_number text not null check (length(trim(licence_number)) >= 1), -- R2
  licence_type text not null check (length(trim(licence_type)) >= 1),
  issuing_authority text,
  issued_date date,
  expiry_date date,
  is_published boolean not null default false,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint drug_licences_dates_chk
    check (expiry_date is null or issued_date is null or expiry_date >= issued_date),
  constraint drug_licences_pharmacy_number_uq unique (pharmacy_id, licence_number)
);

create index drug_licences_pharmacy_idx on public.drug_licences (pharmacy_id);

create trigger trg_drug_licences_updated_at
  before update on public.drug_licences
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 6. medicines (Private draft master + publication flags, R8, H1–H3)
-- Note: Composite unique (id, pharmacy_id) lets child tables enforce same-tenant FK.
-- -----------------------------------------------------------------------------
create table public.medicines (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  medicine_name text not null check (length(trim(medicine_name)) >= 1),
  brand_name text,                                                -- H2
  generic_name text,                                              -- H3
  manufacturer_name text,                                         -- H1
  strength text,
  dosage_form text,
  category text,
  pack_unit text,
  low_stock_threshold integer not null default 0
    check (low_stock_threshold >= 0),
  draft_availability_status text not null default 'currently_unavailable'
    check (draft_availability_status in ('available', 'limited_stock', 'currently_unavailable')),
  status_override_reason text,
  status_override_by uuid references public.users(id) on delete set null,
  show_publicly boolean not null default false,
  is_featured boolean not null default false,
  is_archived boolean not null default false,
  archived_at timestamptz,
  image_path text,
  internal_notes text,                                            -- PRIVATE
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint medicines_id_pharmacy_uq unique (id, pharmacy_id)
);

create index medicines_pharmacy_idx on public.medicines (pharmacy_id);
create index medicines_pharmacy_active_idx
  on public.medicines (pharmacy_id, is_archived, show_publicly);
create index medicines_search_name_trgm_idx
  on public.medicines using gin (medicine_name gin_trgm_ops);
create index medicines_search_brand_trgm_idx
  on public.medicines using gin (coalesce(brand_name, '') gin_trgm_ops);
create index medicines_search_generic_trgm_idx
  on public.medicines using gin (coalesce(generic_name, '') gin_trgm_ops);
create index medicines_search_mfr_trgm_idx
  on public.medicines using gin (coalesce(manufacturer_name, '') gin_trgm_ops);

create trigger trg_medicines_updated_at
  before update on public.medicines
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 7. medicine_batches (STRICTLY PRIVATE: never exposed in public views/APIs)
-- -----------------------------------------------------------------------------
create table public.medicine_batches (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  medicine_id uuid not null,
  batch_number text not null check (length(trim(batch_number)) >= 1),
  expiry_date date not null,
  quantity integer not null default 0 check (quantity >= 0),
  supplier_name text,                                             -- PRIVATE
  purchase_cost numeric(12, 2) check (purchase_cost is null or purchase_cost >= 0), -- PRIVATE
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint medicine_batches_medicine_fk
    foreign key (medicine_id, pharmacy_id)
    references public.medicines(id, pharmacy_id)
    on delete cascade,
  constraint medicine_batches_uq unique (pharmacy_id, medicine_id, batch_number)
);

create index medicine_batches_pharmacy_idx on public.medicine_batches (pharmacy_id);
create index medicine_batches_medicine_idx on public.medicine_batches (medicine_id);
create index medicine_batches_expiry_idx on public.medicine_batches (pharmacy_id, expiry_date);

create trigger trg_medicine_batches_updated_at
  before update on public.medicine_batches
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 8. inventory_updates (Weekly stock publish workflow, R9)
-- -----------------------------------------------------------------------------
create table public.inventory_updates (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  status text not null default 'draft'
    check (status in ('draft', 'published')),
  confirm_no_changes boolean not null default false,
  confirmed_checkbox boolean not null default false,
  confirmed_by uuid references public.users(id) on delete set null,
  published_at timestamptz,
  due_at timestamptz,                                             -- published_at + 7 days (Asia/Kolkata)
  change_summary jsonb not null default '{}'::jsonb,
  notes text,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint inventory_updates_id_pharmacy_uq unique (id, pharmacy_id),
  constraint inventory_updates_publish_chk check (
    status = 'draft' or (confirmed_checkbox = true and confirmed_by is not null and published_at is not null and due_at is not null)
  )
);

-- At most one active draft update per pharmacy
create unique index inventory_updates_single_draft_idx
  on public.inventory_updates (pharmacy_id)
  where status = 'draft';

create index inventory_updates_pharmacy_published_idx
  on public.inventory_updates (pharmacy_id, published_at desc)
  where status = 'published';

create trigger trg_inventory_updates_updated_at
  before update on public.inventory_updates
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 9. published_stock (Public-safe snapshot ONLY — zero private fields, R8–R9)
-- -----------------------------------------------------------------------------
create table public.published_stock (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  inventory_update_id uuid not null,
  medicine_id uuid not null,
  medicine_name text not null,
  brand_name text,
  generic_name text,
  manufacturer_name text,
  strength text,
  dosage_form text,
  category text,
  availability_status text not null
    check (availability_status in ('available', 'limited_stock', 'currently_unavailable')),
  public_quantity integer check (public_quantity is null or public_quantity >= 0),
  is_featured boolean not null default false,
  image_path text,
  stock_updated_at timestamptz not null,
  created_at timestamptz not null default timezone('utc', now()),
  constraint published_stock_update_fk
    foreign key (inventory_update_id, pharmacy_id)
    references public.inventory_updates(id, pharmacy_id)
    on delete cascade,
  constraint published_stock_medicine_fk
    foreign key (medicine_id, pharmacy_id)
    references public.medicines(id, pharmacy_id)
    on delete cascade,
  constraint published_stock_update_medicine_uq
    unique (inventory_update_id, medicine_id)
);

create index published_stock_pharmacy_update_idx
  on public.published_stock (pharmacy_id, inventory_update_id);
create index published_stock_search_name_trgm_idx
  on public.published_stock using gin (medicine_name gin_trgm_ops);
create index published_stock_search_brand_trgm_idx
  on public.published_stock using gin (coalesce(brand_name, '') gin_trgm_ops);
create index published_stock_search_generic_trgm_idx
  on public.published_stock using gin (coalesce(generic_name, '') gin_trgm_ops);
create index published_stock_search_mfr_trgm_idx
  on public.published_stock using gin (coalesce(manufacturer_name, '') gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- 10. price_lists (Manufacturer/importer price-list docs, R13)
-- Note: published_at (online) and premises_confirmed_at (physical) are strictly separate.
-- -----------------------------------------------------------------------------
create table public.price_lists (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  title text not null check (length(trim(title)) >= 1),
  source_name text not null check (length(trim(source_name)) >= 1),
  file_path text,
  file_original_name text,
  file_mime_type text
    check (file_mime_type is null or file_mime_type in (
      'application/pdf',
      'text/csv',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel'
    )),
  file_size_bytes integer
    check (file_size_bytes is null or file_size_bytes between 1 and 10485760), -- max 10 MB
  effective_date date not null,
  notes text,
  status text not null default 'draft'
    check (status in ('draft', 'published', 'archived')),
  published_at timestamptz,
  published_by uuid references public.users(id) on delete set null,
  premises_confirmed_at timestamptz,
  premises_confirmed_by uuid references public.users(id) on delete set null,
  premises_notes text,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index price_lists_pharmacy_idx on public.price_lists (pharmacy_id, status, effective_date desc);

create trigger trg_price_lists_updated_at
  before update on public.price_lists
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 11. hospital_pricing (Hospital mode ONLY, H1–H6)
-- Reject negative prices; allow PTR > PTC at DB level (app warns, never blocks §5E).
-- -----------------------------------------------------------------------------
create table public.hospital_pricing (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  medicine_id uuid,
  manufacturer_name text not null check (length(trim(manufacturer_name)) >= 1), -- H1
  brand_name text not null check (length(trim(brand_name)) >= 1),               -- H2
  generic_name text not null check (length(trim(generic_name)) >= 1),           -- H3
  pack_unit text not null check (length(trim(pack_unit)) >= 1),
  ptr numeric(12, 2) not null check (ptr >= 0),                                 -- H4 (Price to Retailer)
  ptc numeric(12, 2) not null check (ptc >= 0),                                 -- H5 (Price to Consumer)
  effective_date date not null,
  is_published boolean not null default false,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint hospital_pricing_medicine_fk
    foreign key (medicine_id, pharmacy_id)
    references public.medicines(id, pharmacy_id)
    on delete set null (medicine_id)
);

create index hospital_pricing_pharmacy_idx on public.hospital_pricing (pharmacy_id, is_published);
create index hospital_pricing_search_mfr_trgm_idx
  on public.hospital_pricing using gin (manufacturer_name gin_trgm_ops);
create index hospital_pricing_search_brand_trgm_idx
  on public.hospital_pricing using gin (brand_name gin_trgm_ops);
create index hospital_pricing_search_generic_trgm_idx
  on public.hospital_pricing using gin (generic_name gin_trgm_ops);

create trigger trg_hospital_pricing_updated_at
  before update on public.hospital_pricing
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 12. compliance_items (One row per requirement ID: R1–R13, H1–H6)
-- Auto-data state and manual verification state are strictly separate (§5H).
-- -----------------------------------------------------------------------------
create table public.compliance_items (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  requirement_id text not null
    check (requirement_id in (
      'R1','R2','R3','R4','R5','R6','R7','R8','R9','R10','R11','R12','R13',
      'H1','H2','H3','H4','H5','H6'
    )),
  is_hospital_only boolean not null default false,
  is_manual_only boolean not null default false,
  auto_data_present boolean not null default false,
  auto_check_message text,
  auto_checked_at timestamptz,
  manual_status text not null default 'not_verified'
    check (manual_status in ('not_verified', 'verified', 'needs_review')),
  verified_by uuid references public.users(id) on delete set null,
  verified_at timestamptz,
  internal_notes text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint compliance_items_pharmacy_req_uq unique (pharmacy_id, requirement_id),
  constraint compliance_items_id_pharmacy_uq unique (id, pharmacy_id)
);

create index compliance_items_pharmacy_idx on public.compliance_items (pharmacy_id);

create trigger trg_compliance_items_updated_at
  before update on public.compliance_items
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 13. compliance_logs (Append-only history for Compliance Centre)
-- -----------------------------------------------------------------------------
create table public.compliance_logs (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid not null references public.pharmacies(id) on delete cascade,
  compliance_item_id uuid not null,
  requirement_id text not null,
  old_status text,
  new_status text not null,
  note text,
  changed_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  constraint compliance_logs_item_pharmacy_fk
    foreign key (compliance_item_id, pharmacy_id)
    references public.compliance_items(id, pharmacy_id)
    on delete cascade
);

create index compliance_logs_pharmacy_idx on public.compliance_logs (pharmacy_id, created_at desc);

create trigger trg_compliance_logs_no_update
  before update on public.compliance_logs
  for each row execute function public.prevent_log_mutation();

create trigger trg_compliance_logs_no_delete
  before delete on public.compliance_logs
  for each row execute function public.prevent_log_mutation();

-- -----------------------------------------------------------------------------
-- 14. activity_logs (Append-only audit trail across all admin operations)
-- -----------------------------------------------------------------------------
create table public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  pharmacy_id uuid references public.pharmacies(id) on delete set null,
  user_id uuid references public.users(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id text,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

create index activity_logs_pharmacy_idx on public.activity_logs (pharmacy_id, created_at desc);
create index activity_logs_user_idx on public.activity_logs (user_id, created_at desc);

create trigger trg_activity_logs_no_update
  before update on public.activity_logs
  for each row execute function public.prevent_log_mutation();

create trigger trg_activity_logs_no_delete
  before delete on public.activity_logs
  for each row execute function public.prevent_log_mutation();

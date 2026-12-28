-- =============================================================================
-- Migration 0005: Revoke Write Privileges on All Public-Safe Views
-- Target: Supabase (PostgreSQL 15+)
--
-- WHY THIS MIGRATION EXISTS:
--   Supabase default privileges on schema `public` automatically grant ALL
--   table/view privileges (including INSERT, UPDATE, DELETE, TRUNCATE,
--   REFERENCES, TRIGGER) to `anon` and `authenticated` when a view is created.
--   Migration 0002 ran GRANT SELECT without a preceding REVOKE ALL, leaving
--   all six public views writable by `anon` and `authenticated` on live DBs.
--
-- STANDING RULE FOR EVERY FUTURE VIEW MIGRATION:
--   Every future migration that executes CREATE [OR REPLACE] VIEW public.<name>
--   MUST immediately follow it with:
--     revoke all on table public.<name> from public, anon, authenticated;
--     grant select on table public.<name> to anon, authenticated;
--   This rule is enforced automatically by tests/securityAuthz.test.ts.
--
-- IDEMPOTENCY:
--   Safe to run on both fresh databases and live databases where the emergency
--   revoke was already executed manually.
--
-- ROLLBACK NOTE:
--   Do NOT roll this migration back in production — restoring write grants on
--   public views is a critical security regression. (All six views are strictly
--   read-only consumer disclosure views; writes go through authenticated API
--   routes and base tables protected by RLS.)
--   If a temporary non-production rollback were ever needed, PostgreSQL syntax:
--     -- grant <specific_priv> on table public.<view_name> to authenticated;
-- =============================================================================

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

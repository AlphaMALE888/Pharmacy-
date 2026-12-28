/**
 * Live PostgREST security test: verifies that `anon` (and optionally
 * `authenticated`) cannot INSERT, UPDATE, or DELETE through ANY public view.
 *
 * Run against a real Supabase project:
 *   SUPABASE_URL=https://<ref>.supabase.co \
 *   SUPABASE_ANON_KEY=<anon-key> \
 *   [TEST_AUTH_JWT=<user-jwt> | TEST_AUTH_EMAIL=<email> TEST_AUTH_PASSWORD=<password>] \
 *   npx --yes tsx --test tests/liveViewSecurity.test.ts
 *
 * Never uses SUPABASE_SERVICE_ROLE_KEY.
 * When SUPABASE_URL or SUPABASE_ANON_KEY are absent, tests are explicitly
 * skipped (never silently passed).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const PUBLIC_VIEWS = [
  'public_pharmacy_profile',
  'public_drug_licences',
  'public_pharmacists',
  'public_medicines_latest',
  'public_hospital_pricing',
  'public_price_lists',
] as const;

const SENTINEL_UUID = '00000000-0000-0000-0000-000000000000';

const INSERT_PAYLOAD_BY_VIEW: Record<(typeof PUBLIC_VIEWS)[number], Record<string, unknown>> = {
  public_pharmacy_profile: { id: SENTINEL_UUID, slug: 'security-probe-should-fail', name: 'Probe', is_published: false },
  public_drug_licences: { id: SENTINEL_UUID, pharmacy_id: SENTINEL_UUID, licence_number: 'PROBE-000' },
  public_pharmacists: { id: SENTINEL_UUID, pharmacy_id: SENTINEL_UUID, full_name: 'Probe' },
  public_medicines_latest: { id: SENTINEL_UUID, pharmacy_id: SENTINEL_UUID, medicine_name: 'Probe' },
  public_hospital_pricing: { id: SENTINEL_UUID, pharmacy_id: SENTINEL_UUID, brand_name: 'Probe' },
  public_price_lists: { id: SENTINEL_UUID, pharmacy_id: SENTINEL_UUID, title: 'Probe' },
};

const UPDATE_PAYLOAD_BY_VIEW: Record<(typeof PUBLIC_VIEWS)[number], Record<string, unknown>> = {
  public_pharmacy_profile: { name: 'Probe Updated' },
  public_drug_licences: { licence_number: 'PROBE-UPD' },
  public_pharmacists: { full_name: 'Probe Updated' },
  public_medicines_latest: { medicine_name: 'Probe Updated' },
  public_hospital_pricing: { brand_name: 'Probe Updated' },
  public_price_lists: { title: 'Probe Updated' },
};

const SUPABASE_URL = (process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? '').trim();
const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY ?? '').trim();
const HAS_LIVE_CONFIG = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

const UPDATABLE_SINGLE_TABLE_VIEWS = new Set<string>(['public_pharmacy_profile']);

function assertWriteBlocked(
  roleLabel: string,
  view: string,
  op: 'INSERT' | 'UPDATE' | 'DELETE',
  result: { error: { code?: string; message?: string } | null; status?: number }
) {
  assert.ok(
    result.error,
    `${roleLabel} ${op} on public.${view} unexpectedly succeeded (HTTP ${result.status ?? 'unknown'})`
  );
  const code = result.error.code ?? '';
  const msg = result.error.message ?? '';

  // Single-table views like public_pharmacy_profile are automatically updatable if
  // write privileges exist, so PostgreSQL MUST return 42501 (insufficient_privilege).
  // Joined views are non-updatable and may raise 55000 (object_not_in_prerequisite_state)
  // before/instead of 42501 — authoritative grant verification uses has_table_privilege().
  const allowedCodes = UPDATABLE_SINGLE_TABLE_VIEWS.has(view)
    ? new Set(['42501'])
    : new Set(['42501', '55000']);

  assert.ok(
    allowedCodes.has(code),
    `${roleLabel} ${op} on public.${view} returned unexpected code=${code || 'none'} (expected ${[...allowedCodes].join(' or ')}, status=${result.status ?? 'unknown'}, message=${msg})`
  );
}

async function assertAllPublicViewsReadOnly(roleLabel: string, client: SupabaseClient) {
  for (const view of PUBLIC_VIEWS) {
    const ins = await client.from(view).insert(INSERT_PAYLOAD_BY_VIEW[view]);
    assertWriteBlocked(roleLabel, view, 'INSERT', ins);

    const upd = await client.from(view).update(UPDATE_PAYLOAD_BY_VIEW[view]).eq('id', SENTINEL_UUID);
    assertWriteBlocked(roleLabel, view, 'UPDATE', upd);

    const del = await client.from(view).delete().eq('id', SENTINEL_UUID);
    assertWriteBlocked(roleLabel, view, 'DELETE', del);
  }
}

test(
  'live DB: anon cannot INSERT, UPDATE, or DELETE through any public view',
  { skip: !HAS_LIVE_CONFIG && 'Set SUPABASE_URL and SUPABASE_ANON_KEY to run live PostgREST write-denial check' },
  async () => {
    const anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    await assertAllPublicViewsReadOnly('anon', anonClient);
  }
);

test(
  'live DB: authenticated cannot INSERT, UPDATE, or DELETE through any public view',
  {
    skip:
      !(
        HAS_LIVE_CONFIG &&
        (Boolean(process.env.TEST_AUTH_JWT?.trim()) ||
          (Boolean(process.env.TEST_AUTH_EMAIL?.trim()) && Boolean(process.env.TEST_AUTH_PASSWORD?.trim())))
      ) &&
      'Set SUPABASE_URL, SUPABASE_ANON_KEY, and TEST_AUTH_JWT (or TEST_AUTH_EMAIL + TEST_AUTH_PASSWORD) to run authenticated write-denial check',
  },
  async () => {
    const explicitJwt = process.env.TEST_AUTH_JWT?.trim();
    const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: explicitJwt ? { headers: { Authorization: `Bearer ${explicitJwt}` } } : undefined,
    });

    if (!explicitJwt) {
      const { data, error } = await client.auth.signInWithPassword({
        email: process.env.TEST_AUTH_EMAIL!.trim(),
        password: process.env.TEST_AUTH_PASSWORD!.trim(),
      });
      assert.ifError(error);
      assert.ok(data.session?.access_token, 'Expected authenticated session token');
    }

    await assertAllPublicViewsReadOnly('authenticated', client);
  }
);

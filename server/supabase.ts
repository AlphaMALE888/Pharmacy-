/**
 * Server-only Supabase client factory.
 *
 * CRITICAL: Never import this module from src/.
 * The service-role client bypasses RLS and may ONLY be used after verifying the
 * caller's identity, active status, tenant membership, and capability in server/authz.ts.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getServerEnv } from './env.js';

let cachedAdminClient: SupabaseClient | null = null;
let cachedConfigFingerprint: string | null = null;

export function getSupabaseAdminClient(): SupabaseClient | null {
  const env = getServerEnv();
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    return null;
  }

  const fingerprint = `${env.supabaseUrl}:${env.supabaseServiceRoleKey.length}`;
  if (cachedAdminClient && cachedConfigFingerprint === fingerprint) {
    return cachedAdminClient;
  }

  cachedAdminClient = createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  cachedConfigFingerprint = fingerprint;
  return cachedAdminClient;
}

/**
 * Creates a per-request Supabase client scoped strictly to the signed-in caller's JWT.
 * Uses the public anon key (NEVER SUPABASE_SERVICE_ROLE_KEY) so PostgreSQL evaluates
 * auth.uid(), RLS policies, and SECURITY DEFINER caller checks as the real user.
 */
export function getSupabaseUserClient(accessToken: string): SupabaseClient | null {
  const env = getServerEnv();
  if (!env.supabaseUrl || !env.supabaseAnonKey || !accessToken.trim()) {
    return null;
  }

  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
      },
    },
  });
}

/**
 * Creates a stateless Supabase client using the public anon key for auth flows
 * (signInWithPassword, refreshSession). Never uses SUPABASE_SERVICE_ROLE_KEY.
 */
export function getSupabaseAnonClient(): SupabaseClient | null {
  const env = getServerEnv();
  if (!env.supabaseUrl || !env.supabaseAnonKey) {
    return null;
  }

  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function isClientSupabaseEnvConfigured(): boolean {
  const viteUrl = (process.env.VITE_SUPABASE_URL ?? '').trim();
  const viteAnon = (process.env.VITE_SUPABASE_ANON_KEY ?? '').trim();
  return Boolean(viteUrl && viteAnon);
}

export async function checkSupabaseReachability(): Promise<{
  configured: boolean;
  reachable: boolean;
  schemaReady: boolean;
}> {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    return { configured: false, reachable: false, schemaReady: false };
  }

  try {
    const { error } = await admin
      .from('public_pharmacy_profile')
      .select('id', { head: true, count: 'exact' })
      .limit(1);

    if (error) {
      return { configured: true, reachable: true, schemaReady: false };
    }
    return { configured: true, reachable: true, schemaReady: true };
  } catch {
    return { configured: true, reachable: false, schemaReady: false };
  }
}

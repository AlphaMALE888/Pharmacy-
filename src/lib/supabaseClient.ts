/**
 * Browser Supabase client configured strictly for in-memory session storage.
 *
 * Security notes:
 * - Reads ONLY VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.
 * - Never touches SUPABASE_SERVICE_ROLE_KEY.
 * - persistSession: false keeps the access token strictly in JS/React memory
 *   (no bearer tokens written to localStorage or sessionStorage).
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getClientPublicConfig } from './siteConfig';

let cachedClient: SupabaseClient | null = null;

export function getSupabaseBrowserClient(): SupabaseClient | null {
  const config = getClientPublicConfig();
  if (!config.isSupabaseClientConfigured || !config.supabaseUrl || !config.supabaseAnonKey) {
    return null;
  }

  if (cachedClient) return cachedClient;

  cachedClient = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });

  return cachedClient;
}

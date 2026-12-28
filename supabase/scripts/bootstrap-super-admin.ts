/**
 * ONE-TIME SUPER ADMIN BOOTSTRAP SCRIPT (CLI ONLY — NEVER IMPORT IN FRONTEND)
 *
 * Reads all credentials exclusively from runtime environment variables:
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *   BOOTSTRAP_ADMIN_EMAIL
 *   BOOTSTRAP_ADMIN_PASSWORD  (min 12 chars, never hardcoded or logged)
 *   BOOTSTRAP_ADMIN_NAME
 *
 * Usage (after migrations 0001–0004 are applied):
 *   npx tsx supabase/scripts/bootstrap-super-admin.ts
 *
 * Safety guarantees:
 * - Refuses to run if an active super_admin already exists in public.user_roles.
 * - Never ships a default password.
 * - Never logs secrets or passwords.
 */

export {};

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required runtime environment variable: ${name}`);
  }
  return value;
}

async function supabaseFetch(
  url: string,
  serviceRoleKey: string,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  return fetch(`${url.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      ...(init.headers ?? {}),
    },
  });
}

async function main(): Promise<void> {
  const supabaseUrl = requiredEnv('SUPABASE_URL');
  const serviceRoleKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
  const email = requiredEnv('BOOTSTRAP_ADMIN_EMAIL').toLowerCase();
  const password = requiredEnv('BOOTSTRAP_ADMIN_PASSWORD');
  const fullName = requiredEnv('BOOTSTRAP_ADMIN_NAME');

  if (!email.includes('@')) {
    throw new Error('BOOTSTRAP_ADMIN_EMAIL must be a valid email address.');
  }
  if (password.length < 12) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.');
  }

  // 1. Fail closed if any active super_admin already exists
  const existingRes = await supabaseFetch(
    supabaseUrl,
    serviceRoleKey,
    '/rest/v1/user_roles?role=eq.super_admin&is_active=eq.true&select=id&limit=1'
  );
  if (!existingRes.ok) {
    throw new Error(`Failed checking existing super_admin roles (HTTP ${existingRes.status}).`);
  }
  const existing = (await existingRes.json()) as Array<{ id: string }>;
  if (existing.length > 0) {
    throw new Error(
      'An active super_admin already exists. Aborting bootstrap to prevent duplicate privileged accounts.'
    );
  }

  // 2. Create confirmed Supabase Auth user (trigger creates inactive public.users row with zero roles)
  const createUserRes = await supabaseFetch(
    supabaseUrl,
    serviceRoleKey,
    '/auth/v1/admin/users',
    {
      method: 'POST',
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      }),
    }
  );
  if (!createUserRes.ok) {
    throw new Error(`Failed creating Supabase Auth user (HTTP ${createUserRes.status}).`);
  }
  const authUser = (await createUserRes.json()) as { id: string };
  if (!authUser.id) {
    throw new Error('Supabase Auth returned no user id.');
  }

  // 3. Upsert active profile mirror in public.users
  const profileRes = await supabaseFetch(
    supabaseUrl,
    serviceRoleKey,
    '/rest/v1/users?on_conflict=id',
    {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        id: authUser.id,
        email,
        full_name: fullName,
        is_active: true,
      }),
    }
  );
  if (!profileRes.ok) {
    throw new Error(`Failed activating public.users row (HTTP ${profileRes.status}).`);
  }

  // 4. Assign global super_admin role (pharmacy_id MUST be null per check constraint)
  const roleRes = await supabaseFetch(
    supabaseUrl,
    serviceRoleKey,
    '/rest/v1/user_roles',
    {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        user_id: authUser.id,
        pharmacy_id: null,
        role: 'super_admin',
        can_publish_weekly_stock: false,
        is_active: true,
      }),
    }
  );
  if (!roleRes.ok) {
    throw new Error(`Failed inserting super_admin role (HTTP ${roleRes.status}).`);
  }

  // 5. Record append-only audit entry
  await supabaseFetch(supabaseUrl, serviceRoleKey, '/rest/v1/activity_logs', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      pharmacy_id: null,
      user_id: authUser.id,
      action: 'super_admin_bootstrapped',
      entity_type: 'user_role',
      entity_id: authUser.id,
      after_data: { role: 'super_admin', email },
    }),
  });

  console.log(`Super Admin account provisioned successfully for ${email}.`);
  console.log('Remove BOOTSTRAP_ADMIN_PASSWORD from your environment immediately.');
}

main().catch((err) => {
  console.error('Bootstrap failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});

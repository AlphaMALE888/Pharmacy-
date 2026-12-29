/**
 * Express authentication & actor-resolution middleware.
 *
 * Supports:
 *  1. Encrypted, HTTP-only session cookie (`pp_session`) managed by the server,
 *     with automatic token refresh via Supabase anon client and CSRF protection
 *     on state-changing requests.
 *  2. Authorization: Bearer JWT header (for non-browser API clients / tests).
 *
 * Verifies every protected request's Supabase JWT on the server via auth.getUser(),
 * loads the caller's active flag from public.users and active role assignments from
 * public.user_roles, and attaches req.actor + req.accessToken. Never trusts
 * client-supplied roles or IDs.
 */

import type { Request, Response, NextFunction } from 'express';
import type { AuthenticatedActor, RoleAssignment, UserRole } from './authz.js';
import { extractBearerToken } from './routeHelpers.js';
import {
  clearSessionCookies,
  getSessionPayloadFromRequest,
  setSessionCookies,
  shouldRefreshSession,
  verifyCsrfForMutation,
} from './sessionCookies.js';
import { getSupabaseAdminClient, getSupabaseAnonClient } from './supabase.js';

export interface AuthenticatedRequest extends Request {
  actor?: AuthenticatedActor;
  accessToken?: string;
  authSource?: 'bearer' | 'cookie';
  csrfToken?: string;
}

interface DbUserRow {
  id: string;
  email: string;
  full_name: string | null;
  is_active: boolean;
}

interface DbUserRoleRow {
  pharmacy_id: string | null;
  role: string;
  can_publish_weekly_stock: boolean;
  is_active: boolean;
}

const VALID_ROLES = new Set<UserRole>([
  'super_admin',
  'pharmacy_owner',
  'pharmacist',
  'inventory_manager',
]);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function loadActorFromToken(token: string): Promise<{
  actor: AuthenticatedActor | null;
  fullName: string | null;
  status: 200 | 401 | 403 | 503;
  error: string | null;
}> {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    return {
      actor: null,
      fullName: null,
      status: 503,
      error: 'Backend database credentials are not configured yet.',
    };
  }

  const { data: userResult, error: authError } = await admin.auth.getUser(token);
  if (authError || !userResult?.user?.id) {
    return {
      actor: null,
      fullName: null,
      status: 401,
      error: 'Invalid or expired sign-in session. Please sign in again.',
    };
  }

  const authUser = userResult.user;
  const { data: profile, error: profileError } = await admin
    .from('users')
    .select('id, email, full_name, is_active')
    .eq('id', authUser.id)
    .maybeSingle<DbUserRow>();

  if (profileError || !profile) {
    return {
      actor: null,
      fullName: null,
      status: 403,
      error: 'Your account profile has not been activated yet. Contact a Super Admin.',
    };
  }

  const { data: roleRows, error: rolesError } = await admin
    .from('user_roles')
    .select('pharmacy_id, role, can_publish_weekly_stock, is_active')
    .eq('user_id', authUser.id)
    .eq('is_active', true);

  if (rolesError) {
    return {
      actor: null,
      fullName: profile.full_name,
      status: 503,
      error: 'Unable to verify account permissions right now.',
    };
  }

  const roles: RoleAssignment[] = ((roleRows ?? []) as DbUserRoleRow[])
    .filter((r) => VALID_ROLES.has(r.role as UserRole))
    .map((r) => ({
      pharmacyId: r.pharmacy_id,
      role: r.role as UserRole,
      canPublishWeeklyStock: Boolean(r.can_publish_weekly_stock),
      isActive: Boolean(r.is_active),
    }));

  const actor: AuthenticatedActor = {
    userId: profile.id,
    email: profile.email,
    isActive: Boolean(profile.is_active),
    roles,
  };

  if (!actor.isActive) {
    return {
      actor,
      fullName: profile.full_name,
      status: 403,
      error: 'This account is inactive and awaits administrator approval.',
    };
  }

  return {
    actor,
    fullName: profile.full_name,
    status: 200,
    error: null,
  };
}

export async function refreshSupabaseSession(refreshToken: string): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
} | null> {
  const anon = getSupabaseAnonClient();
  if (!anon || !refreshToken) return null;

  try {
    const { data, error } = await anon.auth.refreshSession({
      refresh_token: refreshToken,
    });
    if (error || !data?.session?.access_token || !data.session.refresh_token) {
      return null;
    }
    const expiresAt =
      typeof data.session.expires_at === 'number' && Number.isFinite(data.session.expires_at)
        ? data.session.expires_at
        : Math.floor(Date.now() / 1000) + (data.session.expires_in ?? 3600);

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt,
    };
  } catch {
    return null;
  }
}

export async function resolveAuthenticatedSession(
  req: AuthenticatedRequest,
  res: Response
): Promise<{
  actor: AuthenticatedActor | null;
  fullName: string | null;
  accessToken: string | null;
  source: 'bearer' | 'cookie' | null;
  status: 200 | 401 | 403 | 503;
  error: string | null;
}> {
  const bearerToken = extractBearerToken(req.headers.authorization);
  if (bearerToken) {
    const resolved = await loadActorFromToken(bearerToken);
    return {
      ...resolved,
      accessToken: resolved.status === 200 ? bearerToken : null,
      source: 'bearer',
    };
  }

  const cookieSession = getSessionPayloadFromRequest(req);
  if (!cookieSession) {
    return {
      actor: null,
      fullName: null,
      accessToken: null,
      source: null,
      status: 401,
      error: 'Authentication required.',
    };
  }

  let activeAccessToken = cookieSession.at;
  let refreshedOnce = false;

  if (shouldRefreshSession(cookieSession)) {
    const refreshed = await refreshSupabaseSession(cookieSession.rt);
    if (refreshed) {
      activeAccessToken = refreshed.accessToken;
      refreshedOnce = true;
      req.csrfToken = setSessionCookies(res, req, {
        at: refreshed.accessToken,
        rt: refreshed.refreshToken,
        exp: refreshed.expiresAt,
        iat: cookieSession.iat,
      });
    } else if (cookieSession.exp <= Math.floor(Date.now() / 1000)) {
      clearSessionCookies(res, req);
      return {
        actor: null,
        fullName: null,
        accessToken: null,
        source: 'cookie',
        status: 401,
        error: 'Your sign-in session has expired. Please sign in again.',
      };
    }
  }

  let resolved = await loadActorFromToken(activeAccessToken);

  if (resolved.status === 401 && !refreshedOnce) {
    const refreshed = await refreshSupabaseSession(cookieSession.rt);
    if (refreshed) {
      activeAccessToken = refreshed.accessToken;
      req.csrfToken = setSessionCookies(res, req, {
        at: refreshed.accessToken,
        rt: refreshed.refreshToken,
        exp: refreshed.expiresAt,
        iat: cookieSession.iat,
      });
      resolved = await loadActorFromToken(activeAccessToken);
    }
  }

  if (resolved.status === 401) {
    clearSessionCookies(res, req);
  }

  return {
    ...resolved,
    accessToken: resolved.status === 200 ? activeAccessToken : null,
    source: 'cookie',
  };
}

export async function requireAuthenticatedActor(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  // Enforce CSRF check before mutating state on cookie-authenticated requests
  const hasBearer = Boolean(extractBearerToken(req.headers.authorization));
  if (!hasBearer && !SAFE_METHODS.has(req.method.toUpperCase())) {
    const csrfCheck = verifyCsrfForMutation(req, { requireToken: true });
    if (!csrfCheck.ok) {
      res.status(403).json({ error: csrfCheck.reason ?? 'CSRF verification failed.' });
      return;
    }
  }

  try {
    const resolved = await resolveAuthenticatedSession(req, res);
    if (!resolved.actor || !resolved.accessToken || resolved.status !== 200) {
      res.status(resolved.status).json({ error: resolved.error ?? 'Authentication required.' });
      return;
    }

    req.actor = resolved.actor;
    req.accessToken = resolved.accessToken;
    req.authSource = resolved.source ?? undefined;
    next();
  } catch {
    res.status(503).json({ error: 'Authentication verification failed. Please retry.' });
  }
}

export async function optionalAuthenticatedActor(
  req: AuthenticatedRequest,
  res?: Response
): Promise<AuthenticatedActor | null> {
  try {
    if (res) {
      const resolved = await resolveAuthenticatedSession(req, res);
      return resolved.status === 200 ? resolved.actor : null;
    }
    const token = extractBearerToken(req.headers.authorization) ?? getSessionPayloadFromRequest(req)?.at ?? null;
    if (!token) return null;
    const resolved = await loadActorFromToken(token);
    return resolved.status === 200 ? resolved.actor : null;
  } catch {
    return null;
  }
}

/**
 * Typed frontend API helper for communicating with the Express backend (/api/*).
 * Uses server-managed HTTP-only session cookies (credentials: 'include') with
 * double-submit CSRF protection (X-CSRF-Token + X-Requested-With: fetch).
 * No auth tokens, passwords, or service keys are ever persisted in browser storage.
 */

const CSRF_COOKIE_NAME = 'pp_csrf';
let memoryCsrfToken: string | null = null;

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function setCsrfToken(token: string | null | undefined): void {
  memoryCsrfToken = token && token.trim() ? token.trim() : null;
}

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const pairs = document.cookie.split(';');
  for (const part of pairs) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name === CSRF_COOKIE_NAME) {
      const value = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(value) || null;
      } catch {
        return value || null;
      }
    }
  }
  return null;
}

export function getCsrfToken(): string | null {
  return readCsrfCookie() ?? memoryCsrfToken;
}

function attachCsrfHeaders(headers: Record<string, string>, method: string): void {
  const upper = method.toUpperCase();
  if (upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS') return;
  headers['X-Requested-With'] = 'fetch';
  const csrf = getCsrfToken();
  if (csrf) {
    headers['X-CSRF-Token'] = csrf;
  }
}

async function parseApiResponse<T>(response: Response): Promise<T> {
  let payload: unknown = null;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    payload = await response.json().catch(() => null);
  }

  if (
    payload &&
    typeof payload === 'object' &&
    'csrfToken' in payload &&
    typeof (payload as { csrfToken?: unknown }).csrfToken === 'string'
  ) {
    setCsrfToken((payload as { csrfToken: string }).csrfToken);
  }

  if (!response.ok) {
    const message =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `Request failed (${response.status}).`;
    throw new ApiError(response.status, message);
  }

  return payload as T;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    accessToken?: string | null;
    body?: unknown;
  } = {}
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  } else {
    attachCsrfHeaders(headers, method);
  }

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(options.body);
  }

  const response = await fetch(path, {
    method,
    headers,
    body: serializedBody,
    credentials: 'include',
  });

  return parseApiResponse<T>(response);
}

/**
 * Uploads a raw image file (JPEG, PNG, WebP) directly to a protected server endpoint.
 */
export async function apiUploadImage<T>(path: string, file: File): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': file.type || 'application/octet-stream',
  };
  attachCsrfHeaders(headers, 'POST');

  const response = await fetch(path, {
    method: 'POST',
    headers,
    body: file,
    credentials: 'include',
  });

  return parseApiResponse<T>(response);
}

/**
 * Uploads a raw document file (PDF, XLSX, XLS, CSV) directly to a protected server endpoint.
 */
export async function apiUploadFile<T>(path: string, file: File): Promise<T> {
  const lowerName = file.name.toLowerCase();
  const inferredMime =
    file.type ||
    (lowerName.endsWith('.pdf')
      ? 'application/pdf'
      : lowerName.endsWith('.csv')
        ? 'text/csv'
        : lowerName.endsWith('.xlsx')
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : lowerName.endsWith('.xls')
            ? 'application/vnd.ms-excel'
            : 'application/octet-stream');

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': inferredMime,
    'X-File-Name': encodeURIComponent(file.name),
  };
  attachCsrfHeaders(headers, 'POST');

  const response = await fetch(path, {
    method: 'POST',
    headers,
    body: file,
    credentials: 'include',
  });

  return parseApiResponse<T>(response);
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return 'Not recorded';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Not recorded';
  return parsed.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTimeIst(iso: string | null | undefined): string {
  if (!iso) return 'Not recorded';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Not recorded';
  return parsed.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRoleLabel(role: string): string {
  switch (role) {
    case 'super_admin':
      return 'Super Admin';
    case 'pharmacy_owner':
      return 'Pharmacy Owner';
    case 'pharmacist':
      return 'Pharmacist';
    case 'inventory_manager':
      return 'Inventory Manager';
    default:
      return role;
  }
}

export function formatAvailabilityLabel(status: string): string {
  switch (status) {
    case 'available':
      return 'Available';
    case 'limited_stock':
      return 'Limited stock';
    case 'currently_unavailable':
      return 'Currently unavailable';
    case 'availability_not_confirmed':
      return 'Availability not confirmed';
    default:
      return status.replace(/_/g, ' ');
  }
}

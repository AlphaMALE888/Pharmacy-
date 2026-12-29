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

const MAX_DIRECT_SERVER_UPLOAD_BYTES = Math.floor(3.8 * 1024 * 1024); // Stay safely under Vercel's 4.5 MB limit

async function compressImageIfOverLimit(file: File, maxBytes: number): Promise<File> {
  if (file.size <= maxBytes || typeof document === 'undefined') {
    return file;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read image.'));
      el.src = objectUrl;
    });

    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) return file;

    const attempts: Array<{ maxDim: number; quality: number }> = [
      { maxDim: 1600, quality: 0.86 },
      { maxDim: 1280, quality: 0.78 },
      { maxDim: 1024, quality: 0.72 },
    ];

    for (const attempt of attempts) {
      const scale = Math.min(1, attempt.maxDim / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', attempt.quality)
      );
      if (blob && blob.size > 0 && blob.size <= maxBytes) {
        const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
        return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
      }
    }
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Uploads a raw image file (JPEG, PNG, WebP) directly to a protected server endpoint.
 * Automatically compresses images larger than 3.8 MB to stay safely under Vercel's 4.5 MB limit.
 */
export async function apiUploadImage<T>(path: string, file: File): Promise<T> {
  const prepared = await compressImageIfOverLimit(file, MAX_DIRECT_SERVER_UPLOAD_BYTES);
  if (prepared.size > MAX_DIRECT_SERVER_UPLOAD_BYTES) {
    throw new ApiError(
      413,
      'This image is still too large after resizing. Please choose a smaller photo (under 4 MB).'
    );
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': prepared.type || 'application/octet-stream',
  };
  attachCsrfHeaders(headers, 'POST');

  const response = await fetch(path, {
    method: 'POST',
    headers,
    body: prepared,
    credentials: 'include',
  });

  return parseApiResponse<T>(response);
}

/**
 * Uploads a raw document file (PDF, XLSX, XLS, CSV) directly to a protected server endpoint.
 * For files over 3.8 MB (up to 10 MB), uses a signed Supabase Storage upload URL followed
 * by server-side magic-byte verification to avoid Vercel's 4.5 MB request body limit.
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

  if (file.size > MAX_DIRECT_SERVER_UPLOAD_BYTES) {
    const init = await apiRequest<{ path: string; signedUrl: string; displayFileName: string }>(
      `${path}/upload-url`,
      {
        method: 'POST',
        body: {
          fileName: file.name,
          mimeType: inferredMime,
          sizeBytes: file.size,
        },
      }
    );

    const putRes = await fetch(init.signedUrl, {
      method: 'PUT',
      headers: { 'Content-Type': inferredMime },
      body: file,
    });
    if (!putRes.ok) {
      throw new ApiError(putRes.status, 'Direct document upload failed. Please try again.');
    }

    return apiRequest<T>(`${path}/confirm`, {
      method: 'POST',
      body: {
        path: init.path,
        fileName: init.displayFileName || file.name,
        mimeType: inferredMime,
      },
    });
  }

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

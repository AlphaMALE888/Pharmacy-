/**
 * Pure formatting and safe-link helpers for a single pharmacy's public website.
 */

import { matchesPublicMedicineSearch } from '../../shared/priceListImportHelpers';
import type { PublicPharmacyDetail, PublicPharmacySummary } from '../types/portal';

export function pickPrimaryPharmacy(pharmacies: PublicPharmacySummary[]): PublicPharmacySummary | null {
  if (!pharmacies || pharmacies.length === 0) return null;
  return pharmacies.find((p) => p.is_primary === true) ?? pharmacies[0] ?? null;
}

export function formatPharmacyAddress(
  profile: Partial<PublicPharmacyDetail['profile']>
): string {
  const parts = [
    profile.address_line1,
    profile.address_line2,
    profile.locality,
    profile.city,
    profile.district && profile.district !== profile.city ? profile.district : null,
    profile.state,
  ]
    .filter((part): part is string => Boolean(part && part.trim()))
    .map((part) => part.trim());

  const joined = parts.join(', ');
  const pin = profile.postal_code?.trim();
  if (!joined) return pin ?? '';
  return pin ? `${joined} – ${pin}` : joined;
}

export function formatPharmacyLocality(
  profile: Partial<PublicPharmacySummary>
): string {
  const parts = [profile.locality, profile.city, profile.state]
    .filter((part): part is string => Boolean(part && part.trim()))
    .map((part) => part.trim());
  if (parts.length >= 2) {
    return parts.slice(0, 2).join(', ');
  }
  return parts[0] ?? '';
}

const HOUR_KEY_LABELS: Record<string, string> = {
  mon_sat: 'Mon – Sat',
  mon_fri: 'Mon – Fri',
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday',
  sunday: 'Sunday',
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
  daily: 'Daily',
  everyday: 'Every day',
  holidays: 'Holidays',
};

const HOUR_KEY_ORDER: Record<string, number> = {
  daily: 0,
  everyday: 0,
  mon_fri: 1,
  mon_sat: 2,
  monday: 3,
  mon: 3,
  tuesday: 4,
  tue: 4,
  wednesday: 5,
  wed: 5,
  thursday: 6,
  thu: 6,
  friday: 7,
  fri: 7,
  saturday: 8,
  sat: 8,
  sunday: 9,
  sun: 9,
  holidays: 10,
};

export function formatOperatingHours(
  hours: PublicPharmacySummary['operating_hours']
): Array<{ label: string; value: string }> {
  if (!hours) return [];
  if (typeof hours === 'string') {
    const trimmed = hours.trim();
    return trimmed ? [{ label: 'Hours', value: trimmed }] : [];
  }
  if (typeof hours === 'object') {
    return Object.entries(hours)
      .filter(([, value]) => typeof value === 'string' && value.trim().length > 0)
      .sort(([a], [b]) => (HOUR_KEY_ORDER[a.toLowerCase()] ?? 50) - (HOUR_KEY_ORDER[b.toLowerCase()] ?? 50))
      .map(([key, value]) => ({
        label: HOUR_KEY_LABELS[key.toLowerCase()] ?? key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        value: value.trim(),
      }));
  }
  return [];
}

export function buildPhoneHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const cleaned = phone.trim().replace(/[^+\d]/g, '');
  if (cleaned.replace(/\D/g, '').length < 6) return null;
  return `tel:${cleaned}`;
}

export function toSafeHttpHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildDirectionsHref(
  profile: Partial<PublicPharmacyDetail['profile']>
): string | null {
  const safeMap = toSafeHttpHref(profile.map_url);
  if (safeMap) return safeMap;

  const address = formatPharmacyAddress(profile);
  const query = [profile.name, address].filter(Boolean).join(', ').trim();
  if (!query) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export function getShortHeroLine(profile: PublicPharmacySummary): string {
  const place = profile.locality?.trim() || profile.city?.trim() || '';
  if (profile.is_demo) {
    return place
      ? `Sample pharmacy profile for ${place}.`
      : 'Sample pharmacy profile for preview.';
  }
  const intro = profile.introduction?.trim();
  if (intro) {
    const firstSentence = intro.split(/(?<=[.!?])\s+/)[0]?.trim() ?? intro;
    if (firstSentence.length <= 120) return firstSentence;
    return `${firstSentence.slice(0, 117).trimEnd()}…`;
  }
  return place
    ? `Medicines, pharmacist details, and store hours in ${place}.`
    : 'Medicines, pharmacist details, and store hours.';
}

export function formatMrpLabel(mrp: number | null | undefined): string | null {
  if (typeof mrp !== 'number' || !Number.isFinite(mrp) || mrp < 0) return null;
  const formatted = Number.isInteger(mrp) ? String(mrp) : mrp.toFixed(2);
  return `MRP up to ₹${formatted} (check the printed pack)`;
}

/**
 * Formats a medicine heading without repeating the strength when it already
 * appears inside medicine_name (e.g. avoids "Paracetamol 500 mg 500 mg").
 */
export function formatMedicineHeading(
  medicineName: string,
  strength: string | null | undefined
): string {
  const name = (medicineName ?? '').trim();
  const str = (strength ?? '').trim();
  if (!str) return name;
  if (!name) return str;
  const compact = (value: string) => value.toLowerCase().replace(/\s+/g, '');
  if (compact(name).includes(compact(str))) {
    return name;
  }
  return `${name} ${str}`;
}

export function isValidQrCode(code: string | null | undefined): boolean {
  if (!code) return false;
  return /^[a-zA-Z0-9_-]{6,64}$/.test(code.trim());
}

export function buildQrTargetUrl(profile: {
  slug: string;
  public_url?: string | null;
  qr_code?: string | null;
}): string | null {
  let origin: string | null = null;
  const safeCanonical = toSafeHttpHref(profile.public_url);
  if (safeCanonical) {
    try {
      origin = new URL(safeCanonical).origin;
    } catch {
      origin = null;
    }
  }
  if (!origin && typeof window !== 'undefined' && window.location?.origin) {
    origin = window.location.origin;
  }
  if (!origin) return null;

  const cleanCode = profile.qr_code?.trim();
  if (cleanCode && isValidQrCode(cleanCode)) {
    return `${origin}/q/${encodeURIComponent(cleanCode)}`;
  }
  return `${origin}/p/${encodeURIComponent(profile.slug)}/disclosure`;
}

export function getMediaProxyPath(
  bucket: 'pharmacy-logos' | 'pharmacist-photos' | 'medicine-images',
  path: string | null | undefined
): string | null {
  if (!path) return null;
  const trimmed = path.trim().replace(/^\/+/, '');
  if (!trimmed || trimmed.includes('..')) return null;
  const encoded = trimmed
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `/api/media/${bucket}/${encoded}`;
}

export function getPharmacistPublicPhoto(pharmacist: {
  has_photo_consent?: boolean;
  photo_path?: string | null;
}): string | null {
  if (pharmacist.has_photo_consent !== true || !pharmacist.photo_path) return null;
  return getMediaProxyPath('pharmacist-photos', pharmacist.photo_path);
}

export function getPharmacistPublicQualification(pharmacist: {
  qualifications_verified?: boolean;
  qualifications?: string | null;
}): string | null {
  if (pharmacist.qualifications_verified !== true) return null;
  const trimmed = pharmacist.qualifications?.trim();
  return trimmed ? trimmed : null;
}

export function filterMedicines(
  medicines: PublicPharmacyDetail['medicines'],
  query: string,
  availability: string = 'all'
): PublicPharmacyDetail['medicines'] {
  const avail = availability.trim().toLowerCase();
  return medicines.filter((m) => {
    if (avail && avail !== 'all' && m.availability_status.toLowerCase() !== avail) {
      return false;
    }
    return matchesPublicMedicineSearch(m, query);
  });
}

export function paginateItems<T>(
  items: T[],
  page: number,
  pageSize: number
): { items: T[]; page: number; totalPages: number; totalItems: number; startIndex: number; endIndex: number } {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const safePage = Math.min(Math.max(1, Math.floor(page)), totalPages);
  const startIndex = (safePage - 1) * safeSize;
  const endIndex = Math.min(startIndex + safeSize, totalItems);
  return {
    items: items.slice(startIndex, endIndex),
    page: safePage,
    totalPages,
    totalItems,
    startIndex,
    endIndex,
  };
}

export function buildPharmacyNavLinks(
  slug: string,
  options: { isPrimary?: boolean } = {}
): Array<{ id: 'home' | 'medicines' | 'pharmacist' | 'licence' | 'contact'; label: string; href: string }> {
  const encodedSlug = encodeURIComponent(slug);
  const homeHref = options.isPrimary ? '/' : `/p/${encodedSlug}`;
  return [
    { id: 'home', label: 'Home', href: homeHref },
    { id: 'medicines', label: 'Medicines', href: `/p/${encodedSlug}/medicines` },
    { id: 'pharmacist', label: 'Pharmacist', href: `/p/${encodedSlug}/pharmacist` },
    { id: 'licence', label: 'Licence', href: `/p/${encodedSlug}/licence` },
    { id: 'contact', label: 'Contact', href: `${homeHref}#visit` },
  ];
}

export const NOT_PUBLISHED_TEXT = 'Information not yet published';


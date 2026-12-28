import { type ChangeEvent, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Building2, ImagePlus, Trash2, Upload } from 'lucide-react';
import {
  MAX_IMAGE_UPLOAD_BYTES,
  OPERATING_DAY_KEYS,
  getPharmacyRemovalWarnings,
  normalizeOperatingHoursForForm,
} from '../../shared/pharmacyDetailsHelpers';
import { ApiError, apiRequest, apiUploadImage } from '../lib/api';
import type { AdminPharmacyDetail } from '../types/portal';
import { ConfirmDialog } from './ConfirmDialog';

interface AdminPharmacyDetailsPanelProps {
  pharmacyId: string;
  canUpdate: boolean;
  onDataChanged: () => void;
}

interface PharmacyFormState {
  name: string;
  licence_holder_name: string;
  address_line1: string;
  address_line2: string;
  locality: string;
  city: string;
  district: string;
  state: string;
  postal_code: string;
  phone: string;
  email: string;
  introduction: string;
  map_url: string;
  hours: Record<string, string>;
}

function toFormState(row: AdminPharmacyDetail): PharmacyFormState {
  return {
    name: row.name ?? '',
    licence_holder_name: row.licence_holder_name ?? '',
    address_line1: row.address_line1 ?? '',
    address_line2: row.address_line2 ?? '',
    locality: row.locality ?? '',
    city: row.city ?? '',
    district: row.district ?? '',
    state: row.state ?? '',
    postal_code: row.postal_code ?? '',
    phone: row.phone ?? '',
    email: row.email ?? '',
    introduction: row.introduction ?? '',
    map_url: row.map_url ?? '',
    hours: normalizeOperatingHoursForForm(row.operating_hours),
  };
}

function buildHoursPayload(hours: Record<string, string>): Record<string, string> | null {
  const clean: Record<string, string> = {};
  for (const day of OPERATING_DAY_KEYS) {
    const val = (hours[day.key] ?? '').trim();
    if (val) clean[day.key] = val;
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

export function AdminPharmacyDetailsPanel({
  pharmacyId,
  canUpdate,
  onDataChanged,
}: AdminPharmacyDetailsPanelProps) {
  const [detail, setDetail] = useState<AdminPharmacyDetail | null>(null);
  const [form, setForm] = useState<PharmacyFormState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [logoUploading, setLogoUploading] = useState(false);
  const [logoRemoving, setLogoRemoving] = useState(false);
  const [confirmLogoRemove, setConfirmLogoRemove] = useState(false);
  const [logoCacheBust, setLogoCacheBust] = useState<number>(Date.now());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pendingWarnings, setPendingWarnings] = useState<string[] | null>(null);
  const [pendingPayload, setPendingPayload] = useState<Record<string, unknown> | null>(null);

  const loadDetails = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ pharmacy: AdminPharmacyDetail }>(
        `/api/admin/pharmacies/${pharmacyId}/details`
      );
      setDetail(res.pharmacy);
      setForm(toFormState(res.pharmacy));
      setLogoCacheBust(Date.now());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load pharmacy details.');
    } finally {
      setLoading(false);
    }
  }, [pharmacyId]);

  useEffect(() => {
    loadDetails();
  }, [loadDetails]);

  async function persistChanges(payload: Record<string, unknown>) {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiRequest<{ pharmacy: AdminPharmacyDetail }>(
        `/api/admin/pharmacies/${pharmacyId}`,
        {
          method: 'PATCH',
          body: payload,
        }
      );
      setDetail(res.pharmacy);
      setForm(toFormState(res.pharmacy));
      setSuccess('Pharmacy details saved.');
      setPendingPayload(null);
      setPendingWarnings(null);
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save pharmacy details.');
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!form || !detail || !canUpdate) return;
    setError(null);
    setSuccess(null);

    const trimmedName = form.name.trim();
    if (trimmedName.length < 2) {
      setError('Pharmacy name must be at least 2 characters.');
      return;
    }

    const trimmedPin = form.postal_code.trim();
    if (trimmedPin && !/^[0-9]{6}$/.test(trimmedPin)) {
      setError('Postal code (PIN) must be exactly 6 digits.');
      return;
    }

    const payload: Record<string, unknown> = {
      name: trimmedName,
      licence_holder_name: form.licence_holder_name.trim() || null,
      address_line1: form.address_line1.trim() || null,
      address_line2: form.address_line2.trim() || null,
      locality: form.locality.trim() || null,
      city: form.city.trim() || null,
      district: form.district.trim() || null,
      state: form.state.trim() || null,
      postal_code: trimmedPin || null,
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      introduction: form.introduction.trim() || null,
      map_url: form.map_url.trim() || null,
      operating_hours: buildHoursPayload(form.hours),
    };

    const warnings = getPharmacyRemovalWarnings(detail, payload);
    if (warnings.length > 0) {
      setPendingPayload(payload);
      setPendingWarnings(warnings);
      return;
    }

    persistChanges(payload);
  }

  async function handleLogoSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !canUpdate) return;

    setError(null);
    setSuccess(null);

    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Please select a JPEG, PNG, or WebP image for the logo.');
      return;
    }
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setError('Logo file must be 5 MB or smaller.');
      return;
    }

    setLogoUploading(true);
    try {
      const res = await apiUploadImage<{ logo_path: string | null; logo_preview_url: string | null }>(
        `/api/admin/pharmacies/${pharmacyId}/logo`,
        file
      );
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              logo_path: res.logo_path,
              logo_preview_url: res.logo_preview_url,
            }
          : prev
      );
      setLogoCacheBust(Date.now());
      setSuccess('Pharmacy logo uploaded.');
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not upload pharmacy logo.');
    } finally {
      setLogoUploading(false);
    }
  }

  async function handleConfirmRemoveLogo() {
    setLogoRemoving(true);
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/api/admin/pharmacies/${pharmacyId}/logo`, { method: 'DELETE' });
      setDetail((prev) => (prev ? { ...prev, logo_path: null, logo_preview_url: null } : prev));
      setConfirmLogoRemove(false);
      setSuccess('Pharmacy logo removed.');
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove logo.');
    } finally {
      setLogoRemoving(false);
    }
  }

  function applyMonToWeekdays() {
    if (!form) return;
    const monHours = form.hours.mon ?? '';
    setForm({
      ...form,
      hours: {
        ...form.hours,
        tue: monHours,
        wed: monHours,
        thu: monHours,
        fri: monHours,
        sat: monHours,
      },
    });
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-56 animate-pulse rounded bg-[#E2E0D6]" />
        <div className="h-64 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
      </div>
    );
  }

  if (!detail || !form) {
    return (
      <div role="alert" className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-5 text-sm text-[#991B1B]">
        {error ?? 'Unable to load pharmacy details.'}
        <button
          type="button"
          onClick={loadDetails}
          className="ml-3 underline underline-offset-4 hover:text-[#7F1D1D]"
        >
          Retry
        </button>
      </div>
    );
  }

  const previewUrl = detail.logo_preview_url
    ? `${detail.logo_preview_url}?t=${logoCacheBust}`
    : null;

  return (
    <section className="space-y-6">
      <div className="border-b border-[#E2E0D6] pb-5">
        <p className="text-xs font-medium text-[#0E6F56]">Public website profile</p>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-[#143A2E] sm:text-3xl">
          Pharmacy details
        </h1>
        <p className="mt-1.5 text-sm text-[#43524A]">
          Updates appear on the public website once saved.{' '}
          {!canUpdate && 'You have view-only access to these settings.'}
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          {error}
        </div>
      )}

      {success && (
        <div role="status" className="rounded-xl border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#14532D]">
          {success}
        </div>
      )}

      {/* Logo section */}
      <div className="rounded-xl border border-[#E2E0D6] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#E2E0D6] bg-[#FAF9F6]">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Pharmacy logo preview"
                  className="h-full w-full object-contain p-1.5"
                />
              ) : (
                <Building2 className="h-7 w-7 text-[#606F66]" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-lg font-semibold text-[#17211C]">Pharmacy logo</h2>
              <p className="mt-0.5 text-xs text-[#606F66]">
                JPEG, PNG, or WebP up to 5 MB. Stored privately and served securely.
              </p>
            </div>
          </div>

          {canUpdate && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleLogoSelected}
                className="sr-only"
                aria-label="Upload pharmacy logo"
              />
              <button
                type="button"
                disabled={logoUploading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22] disabled:opacity-60"
              >
                {previewUrl ? (
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {logoUploading ? 'Uploading…' : previewUrl ? 'Replace logo' : 'Upload logo'}
              </button>
              {previewUrl && (
                <button
                  type="button"
                  disabled={logoRemoving}
                  onClick={() => setConfirmLogoRemove(true)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#E5C5C0] bg-white px-3.5 py-2 text-xs font-medium text-[#991B1B] transition-colors hover:bg-[#FEF2F2] disabled:opacity-60"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Remove
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Main details form */}
      <form onSubmit={handleSubmit} className="space-y-6 rounded-xl border border-[#E2E0D6] bg-white p-5 sm:p-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ph-name" className="block text-xs font-medium text-[#17211C]">
              Pharmacy name *
            </label>
            <input
              id="ph-name"
              type="text"
              required
              disabled={!canUpdate}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20 disabled:bg-[#F3F1EA]"
            />
          </div>

          <div>
            <label htmlFor="ph-holder" className="block text-xs font-medium text-[#17211C]">
              Licence holder name
            </label>
            <input
              id="ph-holder"
              type="text"
              disabled={!canUpdate}
              value={form.licence_holder_name}
              onChange={(e) => setForm({ ...form, licence_holder_name: e.target.value })}
              placeholder="Proprietor or firm name"
              className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20 disabled:bg-[#F3F1EA]"
            />
          </div>
        </div>

        <div>
          <label htmlFor="ph-intro" className="block text-xs font-medium text-[#17211C]">
            Short introduction
          </label>
          <textarea
            id="ph-intro"
            rows={3}
            maxLength={600}
            disabled={!canUpdate}
            value={form.introduction}
            onChange={(e) => setForm({ ...form, introduction: e.target.value })}
            placeholder="One or two lines shown below the pharmacy name on the home page."
            className="mt-1 w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20 disabled:bg-[#F3F1EA]"
          />
          <p className="mt-1 text-[11px] text-[#606F66]">{form.introduction.length}/600 characters</p>
        </div>

        {/* Address */}
        <div className="border-t border-[#E2E0D6] pt-5">
          <h2 className="font-display text-base font-semibold text-[#17211C]">Address</h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="ph-addr1" className="block text-xs font-medium text-[#17211C]">
                Street address line 1
              </label>
              <input
                id="ph-addr1"
                type="text"
                disabled={!canUpdate}
                value={form.address_line1}
                onChange={(e) => setForm({ ...form, address_line1: e.target.value })}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="ph-addr2" className="block text-xs font-medium text-[#17211C]">
                Address line 2
              </label>
              <input
                id="ph-addr2"
                type="text"
                disabled={!canUpdate}
                value={form.address_line2}
                onChange={(e) => setForm({ ...form, address_line2: e.target.value })}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>

            <div>
              <label htmlFor="ph-locality" className="block text-xs font-medium text-[#17211C]">
                Locality / neighbourhood
              </label>
              <input
                id="ph-locality"
                type="text"
                disabled={!canUpdate}
                value={form.locality}
                onChange={(e) => setForm({ ...form, locality: e.target.value })}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>

            <div>
              <label htmlFor="ph-city" className="block text-xs font-medium text-[#17211C]">
                City
              </label>
              <input
                id="ph-city"
                type="text"
                disabled={!canUpdate}
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>

            <div>
              <label htmlFor="ph-district" className="block text-xs font-medium text-[#17211C]">
                District
              </label>
              <input
                id="ph-district"
                type="text"
                disabled={!canUpdate}
                value={form.district}
                onChange={(e) => setForm({ ...form, district: e.target.value })}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>

            <div>
              <label htmlFor="ph-state" className="block text-xs font-medium text-[#17211C]">
                State
              </label>
              <input
                id="ph-state"
                type="text"
                disabled={!canUpdate}
                value={form.state}
                onChange={(e) => setForm({ ...form, state: e.target.value })}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>

            <div>
              <label htmlFor="ph-pin" className="block text-xs font-medium text-[#17211C]">
                PIN code (6 digits)
              </label>
              <input
                id="ph-pin"
                type="text"
                inputMode="numeric"
                maxLength={6}
                disabled={!canUpdate}
                value={form.postal_code}
                onChange={(e) =>
                  setForm({
                    ...form,
                    postal_code: e.target.value.replace(/[^0-9]/g, '').slice(0, 6),
                  })
                }
                placeholder="226001"
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>
          </div>
        </div>

        {/* Contact & map */}
        <div className="border-t border-[#E2E0D6] pt-5">
          <h2 className="font-display text-base font-semibold text-[#17211C]">Contact &amp; directions</h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="ph-phone" className="block text-xs font-medium text-[#17211C]">
                Phone number
              </label>
              <input
                id="ph-phone"
                type="tel"
                disabled={!canUpdate}
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="+91 522 000 0000"
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>

            <div>
              <label htmlFor="ph-email" className="block text-xs font-medium text-[#17211C]">
                Email address
              </label>
              <input
                id="ph-email"
                type="email"
                disabled={!canUpdate}
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="contact@pharmacy.in"
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="ph-map" className="block text-xs font-medium text-[#17211C]">
                Map / directions link
              </label>
              <input
                id="ph-map"
                type="url"
                disabled={!canUpdate}
                value={form.map_url}
                onChange={(e) => setForm({ ...form, map_url: e.target.value })}
                placeholder="https://maps.google.com/..."
                className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
              />
            </div>
          </div>
        </div>

        {/* Operating hours */}
        <div className="border-t border-[#E2E0D6] pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-[#17211C]">Opening hours</h2>
            {canUpdate && (
              <button
                type="button"
                onClick={applyMonToWeekdays}
                className="text-xs font-medium text-[#0E6F56] underline underline-offset-4 hover:text-[#143A2E]"
              >
                Copy Monday to Tue–Sat
              </button>
            )}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {OPERATING_DAY_KEYS.map((day) => (
              <div key={day.key} className="flex items-center gap-3">
                <label
                  htmlFor={`hours-${day.key}`}
                  className="w-20 shrink-0 text-xs font-medium text-[#43524A]"
                >
                  {day.label}
                </label>
                <input
                  id={`hours-${day.key}`}
                  type="text"
                  disabled={!canUpdate}
                  value={form.hours[day.key] ?? ''}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      hours: { ...form.hours, [day.key]: e.target.value },
                    })
                  }
                  placeholder="9:00 AM – 9:00 PM"
                  className="min-h-[38px] min-w-0 flex-1 rounded-lg border border-[#CBC8BC] bg-white px-3 py-1.5 text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none disabled:bg-[#F3F1EA]"
                />
              </div>
            ))}
          </div>
        </div>

        {canUpdate && (
          <div className="flex flex-col gap-2 border-t border-[#E2E0D6] pt-5 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={() => {
                setForm(toFormState(detail));
                setError(null);
                setSuccess(null);
              }}
              className="min-h-[42px] rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
            >
              Reset changes
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[42px] rounded-lg bg-[#143A2E] px-5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22] disabled:opacity-60"
            >
              {saving ? 'Saving…' : 'Save pharmacy details'}
            </button>
          </div>
        )}
      </form>

      {/* Public info removal warning dialog */}
      <ConfirmDialog
        open={Boolean(pendingWarnings && pendingPayload)}
        title="Confirm removal of public details"
        description={(pendingWarnings ?? []).join(' ')}
        confirmLabel="Save changes anyway"
        tone="danger"
        busy={saving}
        onConfirm={() => {
          if (pendingPayload) persistChanges(pendingPayload);
        }}
        onCancel={() => {
          setPendingPayload(null);
          setPendingWarnings(null);
        }}
      />

      {/* Logo removal warning dialog */}
      <ConfirmDialog
        open={confirmLogoRemove}
        title="Remove pharmacy logo?"
        description="This removes the logo from the header and deletes the stored file."
        confirmLabel="Remove logo"
        tone="danger"
        busy={logoRemoving}
        onConfirm={handleConfirmRemoveLogo}
        onCancel={() => setConfirmLogoRemove(false)}
      />
    </section>
  );
}

import { type ChangeEvent, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  MAX_IMAGE_UPLOAD_BYTES,
  getPharmacistRemovalWarnings,
} from '../../shared/pharmacyDetailsHelpers';
import {
  ApiError,
  apiRequest,
  apiUploadImage,
  formatDateTimeIst,
  formatShortDate,
} from '../lib/api';
import type { AdminPharmacist } from '../types/portal';
import { ConfirmDialog } from './ConfirmDialog';

interface AdminPharmacistsPanelProps {
  pharmacyId: string;
  canCreate: boolean;
  canUpdateAny: boolean;
  canManageOwnerControls: boolean;
  canDelete: boolean;
  onDataChanged: () => void;
}

interface PharmacistFormState {
  full_name: string;
  registration_number: string;
  registration_council: string;
  designation: string;
  qualifications: string;
  professional_bio: string;
  appointment_date: string;
  is_active: boolean;
  is_published: boolean;
}

const EMPTY_FORM: PharmacistFormState = {
  full_name: '',
  registration_number: '',
  registration_council: '',
  designation: 'Registered Pharmacist',
  qualifications: '',
  professional_bio: '',
  appointment_date: '',
  is_active: true,
  is_published: false,
};

export function AdminPharmacistsPanel({
  pharmacyId,
  canCreate,
  canUpdateAny,
  canManageOwnerControls,
  canDelete,
  onDataChanged,
}: AdminPharmacistsPanelProps) {
  const [pharmacists, setPharmacists] = useState<AdminPharmacist[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminPharmacist | null>(null);
  const [form, setForm] = useState<PharmacistFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [uploadingForId, setUploadingForId] = useState<string | null>(null);
  const [photoCacheBust, setPhotoCacheBust] = useState<number>(Date.now());
  const pendingPhotoFileRef = useRef<{ pharmacistId: string; file: File } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeUploadTargetRef = useRef<string | null>(null);

  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    tone: 'danger' | 'primary';
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const loadPharmacists = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ pharmacists: AdminPharmacist[] }>(
        `/api/admin/pharmacies/${pharmacyId}/pharmacists`
      );
      setPharmacists(res.pharmacists ?? []);
      setPhotoCacheBust(Date.now());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load pharmacists.');
    } finally {
      setLoading(false);
    }
  }, [pharmacyId]);

  useEffect(() => {
    loadPharmacists();
  }, [loadPharmacists]);

  const publishedActiveCount = pharmacists.filter((p) => p.is_active && p.is_published).length;

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(ph: AdminPharmacist) {
    setEditing(ph);
    setForm({
      full_name: ph.full_name,
      registration_number: ph.registration_number ?? '',
      registration_council: ph.registration_council ?? '',
      designation: ph.designation ?? '',
      qualifications: ph.qualifications ?? '',
      professional_bio: ph.professional_bio ?? '',
      appointment_date: ph.appointment_date ?? '',
      is_active: ph.is_active,
      is_published: ph.is_published,
    });
    setFormError(null);
    setFormOpen(true);
  }

  async function persistPharmacistForm(payload: Record<string, unknown>) {
    setSaving(true);
    setFormError(null);
    setError(null);
    setSuccess(null);
    try {
      if (editing) {
        const res = await apiRequest<{ clearedVerification?: boolean }>(
          `/api/admin/pharmacists/${editing.id}`,
          { method: 'PATCH', body: payload }
        );
        setSuccess(
          res.clearedVerification
            ? 'Pharmacist updated. Qualification verification was cleared because the qualifications changed.'
            : 'Pharmacist profile updated.'
        );
      } else {
        await apiRequest(`/api/admin/pharmacies/${pharmacyId}/pharmacists`, {
          method: 'POST',
          body: payload,
        });
        setSuccess('Pharmacist added.');
      }
      setFormOpen(false);
      await loadPharmacists();
      onDataChanged();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not save pharmacist.');
    } finally {
      setSaving(false);
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (form.full_name.trim().length < 2) {
      setFormError('Full name is required.');
      return;
    }

    const payload: Record<string, unknown> = {
      full_name: form.full_name.trim(),
      registration_number: form.registration_number.trim() || null,
      registration_council: form.registration_council.trim() || null,
      designation: form.designation.trim() || null,
      qualifications: form.qualifications.trim() || null,
      professional_bio: form.professional_bio.trim() || null,
      appointment_date: form.appointment_date || null,
    };

    if (canManageOwnerControls) {
      payload.is_active = form.is_active;
      payload.is_published = form.is_active ? form.is_published : false;
    }

    if (editing) {
      const warnings = getPharmacistRemovalWarnings(
        editing,
        {
          action: 'update',
          is_active: payload.is_active as boolean | undefined,
          is_published: payload.is_published as boolean | undefined,
          registration_number: payload.registration_number as string | null,
          registration_council: payload.registration_council as string | null,
          qualifications: payload.qualifications as string | null,
        },
        publishedActiveCount
      );

      if (warnings.length > 0) {
        setConfirmState({
          title: 'Confirm public profile change',
          description: warnings.join(' '),
          confirmLabel: 'Save changes',
          tone: 'danger',
          onConfirm: async () => {
            setConfirmState(null);
            await persistPharmacistForm(payload);
          },
        });
        return;
      }
    }

    persistPharmacistForm(payload);
  }

  function triggerPhotoUpload(pharmacistId: string) {
    activeUploadTargetRef.current = pharmacistId;
    fileInputRef.current?.click();
  }

  async function uploadPhotoFile(pharmacistId: string, file: File) {
    setUploadingForId(pharmacistId);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiUploadImage<{ consentCleared?: boolean }>(
        `/api/admin/pharmacists/${pharmacistId}/photo`,
        file
      );
      setSuccess(
        res.consentCleared
          ? 'Photo updated. Previous photo consent was cleared — please record consent again before it shows publicly.'
          : 'Photo uploaded. Record owner photo consent when ready to show it publicly.'
      );
      await loadPharmacists();
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not upload pharmacist photo.');
    } finally {
      setUploadingForId(null);
    }
  }

  function handlePhotoSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    const pharmacistId = activeUploadTargetRef.current;
    e.target.value = '';
    if (!file || !pharmacistId) return;

    setError(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Please select a JPEG, PNG, or WebP photo.');
      return;
    }
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setError('Photo file must be 5 MB or smaller.');
      return;
    }

    const ph = pharmacists.find((p) => p.id === pharmacistId);
    if (!ph) return;

    const warnings = getPharmacistRemovalWarnings(ph, { action: 'replace_photo' }, publishedActiveCount);
    if (warnings.length > 0) {
      pendingPhotoFileRef.current = { pharmacistId, file };
      setConfirmState({
        title: 'Replace photo and clear consent?',
        description: warnings.join(' '),
        confirmLabel: 'Replace photo',
        tone: 'danger',
        onConfirm: async () => {
          const pending = pendingPhotoFileRef.current;
          pendingPhotoFileRef.current = null;
          setConfirmState(null);
          if (pending) await uploadPhotoFile(pending.pharmacistId, pending.file);
        },
      });
      return;
    }

    uploadPhotoFile(pharmacistId, file);
  }

  async function runAction(fn: () => Promise<void>) {
    setBusyAction(true);
    setError(null);
    setSuccess(null);
    try {
      await fn();
      setConfirmState(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action failed. Please try again.');
    } finally {
      setBusyAction(false);
    }
  }

  return (
    <section className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={handlePhotoSelected}
        className="sr-only"
        aria-label="Upload pharmacist photo"
      />

      <div className="flex flex-col gap-4 border-b border-[#E2E0D6] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-medium text-[#0E6F56]">Pharmacy team</p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-[#143A2E] sm:text-3xl">
            Pharmacists
          </h1>
          <p className="mt-1.5 text-sm text-[#43524A]">
            Photos stay private until the owner records consent. Qualifications show publicly only once verified.
          </p>
        </div>

        {canCreate && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add pharmacist
          </button>
        )}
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

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
      ) : pharmacists.length === 0 ? (
        <div className="rounded-xl border border-[#E2E0D6] bg-white p-8 text-center">
          <p className="text-sm text-[#43524A]">No pharmacist profiles added yet.</p>
          {canCreate && (
            <button
              type="button"
              onClick={openCreate}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add first pharmacist
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {pharmacists.map((ph) => {
            const photoUrl = ph.photo_preview_url
              ? `${ph.photo_preview_url}?t=${photoCacheBust}`
              : null;
            const hasConsent = Boolean(ph.photo_consent_recorded_at);

            return (
              <article key={ph.id} className="rounded-xl border border-[#E2E0D6] bg-white p-4 sm:p-6">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex items-start gap-4">
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#E2E0D6] bg-[#143A2E] font-display text-xl font-medium text-[#FAF9F6] sm:h-20 sm:w-20">
                      {photoUrl ? (
                        <img
                          src={photoUrl}
                          alt={`Preview for ${ph.full_name}`}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        ph.full_name.slice(0, 1).toUpperCase()
                      )}
                    </div>

                    <div className="min-w-0">
                      <h2 className="font-display text-lg font-semibold text-[#143A2E]">
                        {ph.full_name}
                      </h2>
                      <p className="text-xs font-medium text-[#0E6F56]">
                        {ph.designation || 'Registered Pharmacist'}
                      </p>
                      <p className="mt-1 font-mono text-xs text-[#43524A] tabular-nums">
                        Reg. {ph.registration_number || 'Not recorded'}
                        {ph.registration_council ? ` · ${ph.registration_council}` : ''}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] font-medium">
                        <span
                          className={`rounded-full px-2 py-0.5 ${
                            ph.is_active
                              ? 'bg-[#EEF4F1] text-[#143A2E]'
                              : 'bg-[#F3F1EA] text-[#606F66]'
                          }`}
                        >
                          {ph.is_active ? 'Active' : 'Inactive'}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 ${
                            ph.is_published && ph.is_active
                              ? 'bg-[#ECFDF3] text-[#14532D]'
                              : 'bg-[#F3F1EA] text-[#606F66]'
                          }`}
                        >
                          {ph.is_published && ph.is_active ? 'Published' : 'Hidden'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {canUpdateAny && (
                    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end">
                      <button
                        type="button"
                        onClick={() => openEdit(ph)}
                        className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-[#CBC8BC] bg-white px-3 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={uploadingForId === ph.id}
                        onClick={() => triggerPhotoUpload(ph.id)}
                        className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-[#CBC8BC] bg-white px-3 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA] disabled:opacity-60"
                      >
                        <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                        {uploadingForId === ph.id
                          ? 'Uploading…'
                          : photoUrl
                            ? 'Replace photo'
                            : 'Upload photo'}
                      </button>
                      {photoUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            const warnings = getPharmacistRemovalWarnings(
                              ph,
                              { action: 'remove_photo' },
                              publishedActiveCount
                            );
                            setConfirmState({
                              title: 'Remove pharmacist photo?',
                              description: warnings.join(' '),
                              confirmLabel: 'Remove photo',
                              tone: 'danger',
                              onConfirm: () =>
                                runAction(async () => {
                                  await apiRequest(`/api/admin/pharmacists/${ph.id}/photo`, {
                                    method: 'DELETE',
                                  });
                                  setSuccess('Photo removed.');
                                  await loadPharmacists();
                                  onDataChanged();
                                }),
                            });
                          }}
                          className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-[#E5C5C0] bg-white px-3 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                        >
                          Remove photo
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => {
                            const warnings = getPharmacistRemovalWarnings(
                              ph,
                              { action: 'delete' },
                              publishedActiveCount
                            );
                            if (warnings.length === 0) {
                              warnings.push(`Delete "${ph.full_name}" permanently? This cannot be undone.`);
                            }
                            setConfirmState({
                              title: 'Delete pharmacist?',
                              description: warnings.join(' '),
                              confirmLabel: 'Delete',
                              tone: 'danger',
                              onConfirm: () =>
                                runAction(async () => {
                                  await apiRequest(`/api/admin/pharmacists/${ph.id}`, {
                                    method: 'DELETE',
                                  });
                                  setSuccess(`Removed "${ph.full_name}".`);
                                  await loadPharmacists();
                                  onDataChanged();
                                }),
                            });
                          }}
                          className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-[#E5C5C0] bg-white px-3 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2] ${
                            !photoUrl ? 'col-span-2 sm:col-span-1' : ''
                          }`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Delete
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {ph.appointment_date && (
                  <p className="mt-3 text-xs text-[#606F66]">
                    Appointed:{' '}
                    <span className="font-mono tabular-nums text-[#17211C]">
                      {formatShortDate(ph.appointment_date)}
                    </span>
                  </p>
                )}

                {ph.professional_bio && (
                  <p className="mt-2.5 text-sm leading-relaxed text-[#43524A]">
                    {ph.professional_bio}
                  </p>
                )}

                {/* Owner-only controls: Photo consent + Qualification verification */}
                <div className="mt-5 grid gap-3 border-t border-[#E2E0D6] pt-4 md:grid-cols-2">
                  {/* Photo consent */}
                  <div className="rounded-lg border border-[#E2E0D6] bg-[#FAF9F6] p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[#17211C]">
                        <CheckCircle2
                          className={`h-4 w-4 ${hasConsent ? 'text-[#0E6F56]' : 'text-[#9CA3AF]'}`}
                          aria-hidden="true"
                        />
                        Photo consent
                      </div>
                      <span
                        className={`text-[11px] font-medium ${
                          hasConsent ? 'text-[#14532D]' : 'text-[#606F66]'
                        }`}
                      >
                        {hasConsent ? 'Recorded' : photoUrl ? 'Not recorded' : 'No photo'}
                      </span>
                    </div>

                    {hasConsent ? (
                      <p className="mt-1.5 text-[11px] text-[#43524A]">
                        By <span className="font-medium text-[#17211C]">{ph.photo_consent_by_name ?? 'Owner'}</span>{' '}
                        on <span className="font-mono tabular-nums">{formatDateTimeIst(ph.photo_consent_recorded_at)}</span>
                      </p>
                    ) : (
                      <p className="mt-1.5 text-[11px] text-[#606F66]">
                        {photoUrl
                          ? 'Photo is hidden publicly until owner records consent.'
                          : 'Upload a photo first to record consent.'}
                      </p>
                    )}

                    {canManageOwnerControls && photoUrl && (
                      <div className="mt-3">
                        {hasConsent ? (
                          <button
                            type="button"
                            onClick={() => {
                              const warnings = getPharmacistRemovalWarnings(
                                ph,
                                { action: 'revoke_consent' },
                                publishedActiveCount
                              );
                              setConfirmState({
                                title: 'Remove photo consent?',
                                description: warnings.join(' '),
                                confirmLabel: 'Remove consent',
                                tone: 'danger',
                                onConfirm: () =>
                                  runAction(async () => {
                                    await apiRequest(`/api/admin/pharmacists/${ph.id}/photo-consent`, {
                                      method: 'POST',
                                      body: { granted: false },
                                    });
                                    setSuccess('Photo consent removed.');
                                    await loadPharmacists();
                                    onDataChanged();
                                  }),
                              });
                            }}
                            className="rounded-md border border-[#E5C5C0] bg-white px-3 py-1.5 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                          >
                            Revoke consent
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              runAction(async () => {
                                await apiRequest(`/api/admin/pharmacists/${ph.id}/photo-consent`, {
                                  method: 'POST',
                                  body: { granted: true },
                                });
                                setSuccess('Photo consent recorded.');
                                await loadPharmacists();
                                onDataChanged();
                              })
                            }
                            className="rounded-md bg-[#143A2E] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0E2B22]"
                          >
                            Record photo consent
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Qualification verification */}
                  <div className="rounded-lg border border-[#E2E0D6] bg-[#FAF9F6] p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[#17211C]">
                        <ShieldCheck
                          className={`h-4 w-4 ${
                            ph.qualifications_verified ? 'text-[#0E6F56]' : 'text-[#9CA3AF]'
                          }`}
                          aria-hidden="true"
                        />
                        Qualification verification
                      </div>
                      <span
                        className={`text-[11px] font-medium ${
                          ph.qualifications_verified ? 'text-[#14532D]' : 'text-[#606F66]'
                        }`}
                      >
                        {ph.qualifications_verified ? 'Verified' : 'Not verified'}
                      </span>
                    </div>

                    <p className="mt-1.5 text-xs text-[#17211C]">
                      {ph.qualifications || 'No qualification entered'}
                    </p>

                    {ph.qualifications_verified ? (
                      <p className="mt-1 text-[11px] text-[#43524A]">
                        By{' '}
                        <span className="font-medium text-[#17211C]">
                          {ph.qualifications_verified_by_name ?? 'Owner'}
                        </span>{' '}
                        on{' '}
                        <span className="font-mono tabular-nums">
                          {formatDateTimeIst(ph.qualifications_verified_at)}
                        </span>
                      </p>
                    ) : (
                      <p className="mt-1 text-[11px] text-[#606F66]">
                        Shown publicly only after owner verification.
                      </p>
                    )}

                    {canManageOwnerControls && ph.qualifications && (
                      <div className="mt-3">
                        {ph.qualifications_verified ? (
                          <button
                            type="button"
                            onClick={() => {
                              const warnings = getPharmacistRemovalWarnings(
                                ph,
                                { action: 'unverify_qualifications' },
                                publishedActiveCount
                              );
                              setConfirmState({
                                title: 'Remove qualification verification?',
                                description: warnings.join(' '),
                                confirmLabel: 'Remove verification',
                                tone: 'danger',
                                onConfirm: () =>
                                  runAction(async () => {
                                    await apiRequest(
                                      `/api/admin/pharmacists/${ph.id}/verify-qualifications`,
                                      { method: 'POST', body: { verified: false } }
                                    );
                                    setSuccess('Qualification verification removed.');
                                    await loadPharmacists();
                                    onDataChanged();
                                  }),
                              });
                            }}
                            className="rounded-md border border-[#E5C5C0] bg-white px-3 py-1.5 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                          >
                            Remove verification
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              runAction(async () => {
                                await apiRequest(
                                  `/api/admin/pharmacists/${ph.id}/verify-qualifications`,
                                  { method: 'POST', body: { verified: true } }
                                );
                                setSuccess('Qualifications marked verified.');
                                await loadPharmacists();
                                onDataChanged();
                              })
                            }
                            className="rounded-md bg-[#143A2E] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0E2B22]"
                          >
                            Verify qualifications
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Add / Edit Pharmacist Dialog */}
      {formOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pharmacist-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/45 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#E2E0D6] bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-center justify-between">
              <h2 id="pharmacist-dialog-title" className="font-display text-lg font-semibold text-[#17211C]">
                {editing ? 'Edit pharmacist' : 'Add pharmacist'}
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setFormOpen(false)}
                className="rounded-md p-1 text-[#606F66] hover:bg-[#F3F1EA]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {formError && (
              <div role="alert" className="mt-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                {formError}
              </div>
            )}

            <form onSubmit={handleFormSubmit} className="mt-4 space-y-4">
              <div>
                <label htmlFor="phc-name" className="block text-xs font-medium text-[#17211C]">
                  Full name *
                </label>
                <input
                  id="phc-name"
                  type="text"
                  required
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="phc-reg" className="block text-xs font-medium text-[#17211C]">
                    Registration number
                  </label>
                  <input
                    id="phc-reg"
                    type="text"
                    value={form.registration_number}
                    onChange={(e) => setForm({ ...form, registration_number: e.target.value })}
                    className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 font-mono text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="phc-council" className="block text-xs font-medium text-[#17211C]">
                    Registration council
                  </label>
                  <input
                    id="phc-council"
                    type="text"
                    value={form.registration_council}
                    onChange={(e) => setForm({ ...form, registration_council: e.target.value })}
                    placeholder="UP Pharmacy Council"
                    className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="phc-desig" className="block text-xs font-medium text-[#17211C]">
                    Designation
                  </label>
                  <input
                    id="phc-desig"
                    type="text"
                    value={form.designation}
                    onChange={(e) => setForm({ ...form, designation: e.target.value })}
                    className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="phc-date" className="block text-xs font-medium text-[#17211C]">
                    Appointment date
                  </label>
                  <input
                    id="phc-date"
                    type="date"
                    value={form.appointment_date}
                    onChange={(e) => setForm({ ...form, appointment_date: e.target.value })}
                    className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="phc-qual" className="block text-xs font-medium text-[#17211C]">
                  Qualifications
                </label>
                <input
                  id="phc-qual"
                  type="text"
                  value={form.qualifications}
                  onChange={(e) => setForm({ ...form, qualifications: e.target.value })}
                  placeholder="B.Pharm, D.Pharm"
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                />
                {editing?.qualifications_verified && (
                  <p className="mt-1 text-[11px] text-[#92400E]">
                    Editing verified qualifications clears verification until verified again.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="phc-bio" className="block text-xs font-medium text-[#17211C]">
                  Introduction
                </label>
                <textarea
                  id="phc-bio"
                  rows={3}
                  maxLength={1000}
                  value={form.professional_bio}
                  onChange={(e) => setForm({ ...form, professional_bio: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                />
              </div>

              {canManageOwnerControls && (
                <div className="space-y-2 border-t border-[#E2E0D6] pt-3">
                  <label className="flex items-start gap-2.5 text-xs text-[#17211C]">
                    <input
                      type="checkbox"
                      checked={form.is_active}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          is_active: e.target.checked,
                          is_published: e.target.checked ? form.is_published : false,
                        })
                      }
                      className="mt-0.5 h-4 w-4 rounded border-[#CBC8BC] accent-[#143A2E]"
                    />
                    <span>Active staff member</span>
                  </label>

                  <label className="flex items-start gap-2.5 text-xs text-[#17211C]">
                    <input
                      type="checkbox"
                      disabled={!form.is_active}
                      checked={form.is_active && form.is_published}
                      onChange={(e) => setForm({ ...form, is_published: e.target.checked })}
                      className="mt-0.5 h-4 w-4 rounded border-[#CBC8BC] accent-[#143A2E] disabled:opacity-50"
                    />
                    <span>Show on the public website</span>
                  </label>
                </div>
              )}

              <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="min-h-[40px] rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[40px] rounded-lg bg-[#143A2E] px-5 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:opacity-60"
                >
                  {saving ? 'Saving…' : editing ? 'Save changes' : 'Add pharmacist'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        description={confirmState?.description ?? ''}
        confirmLabel={confirmState?.confirmLabel ?? 'Confirm'}
        tone={confirmState?.tone ?? 'primary'}
        busy={busyAction}
        onConfirm={() => {
          confirmState?.onConfirm();
        }}
        onCancel={() => {
          pendingPhotoFileRef.current = null;
          setConfirmState(null);
        }}
      />
    </section>
  );
}

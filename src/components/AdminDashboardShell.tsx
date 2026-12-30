import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CalendarCheck,
  ClipboardCheck,
  ExternalLink,
  FileBadge2,
  FileText,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Pill,
  Plus,
  QrCode,
  UserRound,
  X,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatDateTimeIst,
  formatRoleLabel,
} from '../lib/api';
import { useNavigate } from '../lib/router';
import { AdminActivityPanel } from './AdminActivityPanel';
import { AdminCompliancePanel } from './AdminCompliancePanel';
import { AdminInstallButton } from './AdminInstallButton';
import { AdminLicencesPanel } from './AdminLicencesPanel';
import { AdminMedicinesPanel } from './AdminMedicinesPanel';
import { AdminPharmacistsPanel } from './AdminPharmacistsPanel';
import { AdminPharmacyDetailsPanel } from './AdminPharmacyDetailsPanel';
import { AdminPriceListsPanel } from './AdminPriceListsPanel';
import { AdminQrCodePanel } from './AdminQrCodePanel';
import { AdminWeeklyUpdatePanel } from './AdminWeeklyUpdatePanel';
import { ConfirmDialog } from './ConfirmDialog';
import type {
  AdminPharmacySummary,
  AuthSessionProfile,
  HealthResponse,
  PharmacyOverviewResponse,
} from '../types/portal';

type AdminTab =
  | 'overview'
  | 'details'
  | 'licences'
  | 'pharmacists'
  | 'medicines'
  | 'weekly_update'
  | 'price_lists'
  | 'qr_code'
  | 'compliance'
  | 'activity';

interface AdminDashboardShellProps {
  profile: AuthSessionProfile;
  health: HealthResponse | null;
  onProfileUpdated: (profile: AuthSessionProfile) => void;
  onSignOut: () => void;
}

export function AdminDashboardShell({
  profile,
  health,
  onProfileUpdated,
  onSignOut,
}: AdminDashboardShellProps) {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedPharmacyId, setSelectedPharmacyId] = useState<string>(
    profile.pharmacies[0]?.id ?? ''
  );
  const [overview, setOverview] = useState<PharmacyOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [confirmUnpublishOpen, setConfirmUnpublishOpen] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  // Create Pharmacy modal state (Super Admin only)
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newCity, setNewCity] = useState('Lucknow');
  const [newPostalCode, setNewPostalCode] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const selectedPharmacy: AdminPharmacySummary | null = useMemo(
    () => profile.pharmacies.find((p) => p.id === selectedPharmacyId) ?? profile.pharmacies[0] ?? null,
    [profile.pharmacies, selectedPharmacyId]
  );

  const capabilities = useMemo(() => {
    if (!selectedPharmacy) return new Set<string>(profile.globalCapabilities);
    return new Set<string>([
      ...profile.globalCapabilities,
      ...(profile.capabilitiesByPharmacy[selectedPharmacy.id] ?? []),
    ]);
  }, [profile, selectedPharmacy]);

  const roleSummary = useMemo(() => {
    if (profile.isSuperAdmin) return 'Super Admin';
    const matching = selectedPharmacy
      ? profile.roles.find((r) => r.isActive && r.pharmacyId === selectedPharmacy.id)
      : profile.roles.find((r) => r.isActive);
    return matching ? formatRoleLabel(matching.role) : 'Staff';
  }, [profile, selectedPharmacy]);

  const loadOverview = useCallback(async () => {
    if (!selectedPharmacy) {
      setOverview(null);
      return;
    }
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const res = await apiRequest<PharmacyOverviewResponse>(
        `/api/admin/overview/${selectedPharmacy.id}`
      );
      setOverview(res);
    } catch (err) {
      setOverviewError(err instanceof ApiError ? err.message : 'Unable to load overview.');
    } finally {
      setLoadingOverview(false);
    }
  }, [selectedPharmacy]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  async function refreshSession() {
    const updated = await apiRequest<AuthSessionProfile>('/api/auth/me');
    onProfileUpdated(updated);
    if (!selectedPharmacyId && updated.pharmacies[0]?.id) {
      setSelectedPharmacyId(updated.pharmacies[0].id);
    }
  }

  async function handleTogglePublish(nextPublished: boolean) {
    if (!selectedPharmacy) return;
    setPublishing(true);
    setActionMessage(null);
    setOverviewError(null);
    try {
      await apiRequest(`/api/admin/pharmacies/${selectedPharmacy.id}`, {
        method: 'PATCH',
        body: { is_published: nextPublished },
      });
      await refreshSession();
      await loadOverview();
      setConfirmUnpublishOpen(false);
      setActionMessage(
        nextPublished
          ? 'Pharmacy profile published. Approved records are now visible on the public website.'
          : 'Pharmacy profile unpublished and hidden from public access.'
      );
    } catch (err) {
      setOverviewError(err instanceof ApiError ? err.message : 'Could not change publication state.');
    } finally {
      setPublishing(false);
    }
  }

  async function handleCreatePharmacy(e: FormEvent) {
    e.preventDefault();
    setCreateError(null);
    const trimmedName = newName.trim();
    const cleanedSlug = newSlug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');

    if (trimmedName.length < 2) {
      setCreateError('Pharmacy name must be at least 2 characters.');
      return;
    }
    if (!cleanedSlug) {
      setCreateError('Provide a URL slug using lowercase letters, numbers, and hyphens.');
      return;
    }

    const trimmedPin = newPostalCode.trim();
    if (trimmedPin && !/^[0-9]{6}$/.test(trimmedPin)) {
      setCreateError('Postal code (PIN) must be exactly 6 digits.');
      return;
    }

    setCreating(true);
    try {
      const res = await apiRequest<{ pharmacy: AdminPharmacySummary }>('/api/admin/pharmacies', {
        method: 'POST',
        body: {
          name: trimmedName,
          slug: cleanedSlug,
          city: newCity.trim() || 'Lucknow',
          postal_code: trimmedPin || null,
          pharmacy_type: 'retail',
          is_published: false,
        },
      });
      await refreshSession();
      setSelectedPharmacyId(res.pharmacy.id);
      setCreateOpen(false);
      setNewName('');
      setNewSlug('');
      setNewPostalCode('');
      setActionMessage(`Created "${res.pharmacy.name}" as an unpublished draft.`);
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : 'Unable to create pharmacy.');
    } finally {
      setCreating(false);
    }
  }

  const navItems: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'details', label: 'Pharmacy details', icon: Building2 },
    { id: 'licences', label: 'Drug licences', icon: FileBadge2 },
    { id: 'pharmacists', label: 'Pharmacists', icon: UserRound },
    { id: 'medicines', label: 'Medicines', icon: Pill },
    { id: 'weekly_update', label: 'Weekly update', icon: CalendarCheck },
    { id: 'price_lists', label: 'Price lists', icon: FileText },
    { id: 'qr_code', label: 'QR code', icon: QrCode },
    { id: 'compliance', label: 'Compliance', icon: ClipboardCheck },
    { id: 'activity', label: 'Activity log', icon: History },
  ];

  const stockLabel = (() => {
    const st = overview?.stockUpdateStatus.status;
    if (st === 'up_to_date') return { text: 'Up to date', cls: 'text-[#14532D]' };
    if (st === 'due_soon') return { text: 'Due soon', cls: 'text-[#92400E]' };
    if (st === 'overdue') return { text: 'Overdue', cls: 'text-[#991B1B]' };
    return { text: 'Never published', cls: 'text-[#43524A]' };
  })();

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-white">
      <div>
        <div className="flex h-16 items-center justify-between border-b border-[#E2E0D6] px-5">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigate('/');
            }}
            className="font-display text-base font-semibold tracking-tight text-[#143A2E] whitespace-nowrap"
          >
            Staff Workspace
          </a>
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-md p-1 text-[#43524A] hover:bg-[#F3F1EA] lg:hidden"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <nav aria-label="Dashboard navigation" className="p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors duration-150 ${
                  active
                    ? 'bg-[#EEF4F1] text-[#143A2E]'
                    : 'text-[#43524A] hover:bg-[#FAF9F6] hover:text-[#17211C]'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? 'text-[#0E6F56]' : 'text-[#606F66]'}`}
                  aria-hidden="true"
                />
                <span className="whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-[#E2E0D6] p-4">
        <p className="truncate text-sm font-medium text-[#17211C]">{profile.user.fullName}</p>
        <p className="truncate text-xs text-[#606F66]">
          {roleSummary} · {profile.user.email}
        </p>
        <AdminInstallButton />
        <button
          type="button"
          onClick={onSignOut}
          className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-xs font-medium text-[#17211C] transition-colors hover:bg-[#F3F1EA]"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#FAF9F6] text-[#17211C]">
      {/* Desktop sidebar */}
      <aside className="no-print hidden w-[248px] shrink-0 border-r border-[#E2E0D6] lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile drawer */}
      {mobileMenuOpen && (
        <div className="no-print fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-[#17211C]/35"
            aria-hidden="true"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-[264px] max-w-[85vw] border-r border-[#E2E0D6] bg-white">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-[#E2E0D6] bg-white/95 px-4 backdrop-blur sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-md p-1.5 text-[#43524A] hover:bg-[#F3F1EA] lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="min-w-0 truncate text-sm text-[#606F66]">
              <span className="hidden sm:inline">Admin / </span>
              <span className="font-medium text-[#17211C]">
                {selectedPharmacy ? selectedPharmacy.name : 'Workspace'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 sm:gap-3">
            {profile.pharmacies.length > 1 && (
              <select
                aria-label="Select active pharmacy"
                value={selectedPharmacy?.id ?? ''}
                onChange={(e) => setSelectedPharmacyId(e.target.value)}
                className="max-w-[140px] rounded-lg border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-xs font-medium text-[#17211C] focus:border-[#0E6F56] focus:outline-none sm:max-w-[200px]"
              >
                {profile.pharmacies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            {profile.isSuperAdmin && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#143A2E] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22] sm:px-3.5"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">New pharmacy</span>
                <span className="sm:hidden">New</span>
              </button>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1120px] flex-1 px-4 py-6 sm:px-6 sm:py-8 print:max-w-none print:p-0">
          {health?.site.warning && (
            <div className="no-print mb-6 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs leading-relaxed text-[#92400E]">
              {health.site.warning}
            </div>
          )}

          {actionMessage && (
            <div className="no-print mb-6 rounded-xl border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#14532D]">
              {actionMessage}
            </div>
          )}

          {!selectedPharmacy ? (
            <section className="rounded-xl border border-[#E2E0D6] bg-white p-10 text-center">
              <h1 className="font-display text-2xl font-semibold text-[#17211C]">
                No pharmacies assigned yet
              </h1>
              <p className="mx-auto mt-2 max-w-md text-sm text-[#43524A]">
                {profile.isSuperAdmin
                  ? 'Create your first pharmacy record (created unpublished by default) to initialize its compliance checklist.'
                  : 'Your account is active, but no pharmacy membership has been assigned yet. Contact a Super Admin.'}
              </p>
              {profile.isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#143A2E] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0E2B22]"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create first pharmacy
                </button>
              )}
            </section>
          ) : activeTab === 'overview' ? (
            <section>
              <div className="flex flex-col gap-4 border-b border-[#E2E0D6] pb-6 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#606F66]">
                    <span>
                      {selectedPharmacy.pharmacy_type === 'hospital'
                        ? 'Hospital pharmacy'
                        : 'Retail pharmacy'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {selectedPharmacy.city}, {selectedPharmacy.state}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`font-medium ${
                        selectedPharmacy.is_published ? 'text-[#14532D]' : 'text-[#92400E]'
                      }`}
                    >
                      {selectedPharmacy.is_published ? 'Published' : 'Unpublished draft'}
                    </span>
                  </div>
                  <h1 className="mt-1.5 font-display text-2xl font-semibold tracking-tight text-[#17211C] sm:text-3xl">
                    {selectedPharmacy.name}
                  </h1>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {selectedPharmacy.is_published && (
                    <a
                      href={`/p/${encodeURIComponent(selectedPharmacy.slug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#17211C] transition-colors hover:bg-[#F3F1EA]"
                    >
                      View public page
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  )}
                  {capabilities.has('pharmacy:publish') && (
                    <button
                      type="button"
                      disabled={publishing}
                      onClick={() => {
                        if (selectedPharmacy.is_published) {
                          setConfirmUnpublishOpen(true);
                        } else {
                          handleTogglePublish(true);
                        }
                      }}
                      className={`whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition-colors disabled:opacity-60 ${
                        selectedPharmacy.is_published
                          ? 'border border-[#CBC8BC] bg-white text-[#17211C] hover:bg-[#F3F1EA]'
                          : 'bg-[#143A2E] text-white hover:bg-[#0E2B22]'
                      }`}
                    >
                      {publishing
                        ? 'Updating…'
                        : selectedPharmacy.is_published
                          ? 'Unpublish profile'
                          : 'Publish profile'}
                    </button>
                  )}
                </div>
              </div>

              {overviewError && (
                <div role="alert" className="mt-6 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
                  {overviewError}
                </div>
              )}

              {loadingOverview ? (
                <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="h-24 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
                  ))}
                </div>
              ) : overview ? (
                <>
                  <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl border border-[#E2E0D6] bg-white p-5">
                      <p className="text-xs text-[#606F66]">Drug licences</p>
                      <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#17211C]">
                        {overview.counts.licencesPublished}/{overview.counts.licencesTotal}
                      </p>
                      <p className="mt-1 text-xs text-[#606F66]">Published of total</p>
                    </div>
                    <div className="rounded-xl border border-[#E2E0D6] bg-white p-5">
                      <p className="text-xs text-[#606F66]">Appointed pharmacists</p>
                      <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#17211C]">
                        {overview.counts.pharmacistsPublished}/{overview.counts.pharmacistsTotal}
                      </p>
                      <p className="mt-1 text-xs text-[#606F66]">Published active staff</p>
                    </div>
                    <div className="rounded-xl border border-[#E2E0D6] bg-white p-5">
                      <p className="text-xs text-[#606F66]">Public medicines</p>
                      <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#17211C]">
                        {overview.counts.medicinesPublic}/{overview.counts.medicinesActive}
                      </p>
                      <p className="mt-1 text-xs text-[#606F66]">Shown publicly</p>
                    </div>
                    <div className="rounded-xl border border-[#E2E0D6] bg-white p-5">
                      <p className="text-xs text-[#606F66]">Compliance verified</p>
                      <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#17211C]">
                        {overview.counts.complianceVerified}/{overview.counts.complianceTotal}
                      </p>
                      <p className="mt-1 text-xs text-[#606F66]">
                        {overview.counts.complianceNeedsReview} need review
                      </p>
                    </div>
                  </div>

                  <div className="mt-6 grid gap-4 md:grid-cols-2">
                    <div className="rounded-xl border border-[#E2E0D6] bg-white p-5 sm:p-6">
                      <h2 className="font-display text-lg font-semibold text-[#17211C]">
                        Weekly stock update cycle
                      </h2>
                      <p className={`mt-2 text-sm font-semibold ${stockLabel.cls}`}>
                        {stockLabel.text}
                      </p>
                      <p className="mt-1 font-mono text-xs tabular-nums text-[#606F66]">
                        Last published: {formatDateTimeIst(overview.stockUpdateStatus.last_published_at)}
                      </p>
                      <p className="mt-0.5 font-mono text-xs tabular-nums text-[#606F66]">
                        Next due: {formatDateTimeIst(overview.stockUpdateStatus.next_due_at)}
                      </p>
                      <div className="mt-4 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveTab('medicines')}
                          className="rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                        >
                          Manage medicines
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('weekly_update')}
                          className="rounded-lg bg-[#143A2E] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0E2B22]"
                        >
                          Open weekly update
                        </button>
                      </div>
                    </div>

                    <div className="rounded-xl border border-[#E2E0D6] bg-white p-5 sm:p-6">
                      <h2 className="font-display text-lg font-semibold text-[#17211C]">
                        Published documents &amp; QR
                      </h2>
                      <dl className="mt-3 grid grid-cols-2 gap-4 text-sm">
                        <div>
                          <dt className="text-xs text-[#606F66]">Published price lists</dt>
                          <dd className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#17211C]">
                            {overview.counts.priceListsPublished}
                          </dd>
                        </div>
                        {selectedPharmacy.pharmacy_type === 'hospital' && (
                          <div>
                            <dt className="text-xs text-[#606F66]">Hospital pricing rows</dt>
                            <dd className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#17211C]">
                              {overview.counts.hospitalPricingPublished}
                            </dd>
                          </div>
                        )}
                      </dl>
                      <div className="mt-4 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveTab('price_lists')}
                          className="rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                        >
                          Manage price lists
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('qr_code')}
                          className="rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                        >
                          QR code &amp; poster
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              ) : null}
            </section>
          ) : activeTab === 'details' ? (
            <AdminPharmacyDetailsPanel
              pharmacyId={selectedPharmacy.id}
              canUpdate={capabilities.has('pharmacy:update')}
              onDataChanged={() => {
                refreshSession();
                loadOverview();
              }}
            />
          ) : activeTab === 'licences' ? (
            <AdminLicencesPanel
              pharmacyId={selectedPharmacy.id}
              canWrite={capabilities.has('licences:write')}
              onDataChanged={loadOverview}
            />
          ) : activeTab === 'pharmacists' ? (
            <AdminPharmacistsPanel
              pharmacyId={selectedPharmacy.id}
              canCreate={capabilities.has('pharmacist:create')}
              canUpdateAny={capabilities.has('pharmacist:update_any')}
              canManageOwnerControls={capabilities.has('pharmacist:publish')}
              canDelete={capabilities.has('pharmacist:delete')}
              onDataChanged={loadOverview}
            />
          ) : activeTab === 'medicines' ? (
            <AdminMedicinesPanel
              pharmacyId={selectedPharmacy.id}
              canWrite={capabilities.has('medicines:write')}
              onDataChanged={loadOverview}
            />
          ) : activeTab === 'weekly_update' ? (
            <AdminWeeklyUpdatePanel
              pharmacyId={selectedPharmacy.id}
              canPublish={capabilities.has('stock:publish')}
              onPublished={loadOverview}
            />
          ) : activeTab === 'price_lists' ? (
            <AdminPriceListsPanel
              pharmacyId={selectedPharmacy.id}
              canDraft={capabilities.has('price_list:draft')}
              canPublish={capabilities.has('price_list:publish')}
              canDelete={capabilities.has('price_list:delete')}
              onDataChanged={loadOverview}
            />
          ) : activeTab === 'qr_code' ? (
            <AdminQrCodePanel pharmacyId={selectedPharmacy.id} />
          ) : activeTab === 'compliance' ? (
            <AdminCompliancePanel
              pharmacyId={selectedPharmacy.id}
              pharmacyType={selectedPharmacy.pharmacy_type}
              canVerify={capabilities.has('compliance:verify')}
              canEditNotes={capabilities.has('compliance:note')}
            />
          ) : (
            <AdminActivityPanel
              pharmacyId={selectedPharmacy.id}
              canViewPharmacyWide={capabilities.has('activity:view_pharmacy')}
            />
          )}
        </main>
      </div>

      <ConfirmDialog
        open={confirmUnpublishOpen}
        title="Unpublish pharmacy website?"
        description="This immediately hides the pharmacy page, licences, pharmacist details, and medicine stock from customers."
        confirmLabel="Unpublish profile"
        tone="danger"
        busy={publishing}
        onConfirm={() => handleTogglePublish(false)}
        onCancel={() => setConfirmUnpublishOpen(false)}
      />

      {/* Super Admin Create Pharmacy dialog */}
      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-pharmacy-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/45 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-[#E2E0D6] bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="create-pharmacy-title" className="font-display text-lg font-semibold text-[#17211C]">
                Create pharmacy record
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setCreateOpen(false)}
                className="rounded-md p-1 text-[#606F66] hover:bg-[#F3F1EA]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-1.5 text-xs text-[#606F66]">
              New pharmacies are created unpublished and stay hidden from the public website until
              explicitly published.
            </p>

            {createError && (
              <div role="alert" className="mt-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                {createError}
              </div>
            )}

            <form onSubmit={handleCreatePharmacy} className="mt-5 space-y-4">
              <div>
                <label htmlFor="new-pharmacy-name" className="block text-xs font-medium text-[#17211C]">
                  Pharmacy name
                </label>
                <input
                  id="new-pharmacy-name"
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewName(val);
                    if (!newSlug) {
                      setNewSlug(
                        val
                          .toLowerCase()
                          .replace(/[^a-z0-9]+/g, '-')
                          .replace(/^-+|-+$/g, '')
                      );
                    }
                  }}
                  placeholder="Shree Ganesh Medical Store"
                  className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                />
              </div>

              <div>
                <label htmlFor="new-pharmacy-slug" className="block text-xs font-medium text-[#17211C]">
                  URL slug
                </label>
                <input
                  id="new-pharmacy-slug"
                  type="text"
                  required
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value)}
                  placeholder="shree-ganesh-lucknow"
                  className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 font-mono text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="new-pharmacy-city" className="block text-xs font-medium text-[#17211C]">
                    City
                  </label>
                  <input
                    id="new-pharmacy-city"
                    type="text"
                    value={newCity}
                    onChange={(e) => setNewCity(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>
                <div>
                  <p className="block text-xs font-medium text-[#17211C]">Type</p>
                  <p className="mt-1 rounded-lg border border-[#E2E0D6] bg-[#FAF9F6] px-3 py-2 text-sm text-[#43524A]">
                    Retail pharmacy
                  </p>
                </div>
              </div>

              <div>
                <label htmlFor="new-pharmacy-pin" className="block text-xs font-medium text-[#17211C]">
                  Postal code (6-digit PIN)
                </label>
                <input
                  id="new-pharmacy-pin"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  pattern="[0-9]{6}"
                  value={newPostalCode}
                  onChange={(e) => setNewPostalCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                  placeholder="226001"
                  className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 font-mono text-xs tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                />
                <p className="mt-1 text-[11px] text-[#606F66]">
                  Optional while saving a draft; required before publishing the pharmacy profile.
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:opacity-60"
                >
                  {creating ? 'Creating…' : 'Create unpublished'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

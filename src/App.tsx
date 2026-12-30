import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { PharmacyHomeView } from './components/PharmacyHomeView';
import { ApiError, apiRequest, setCsrfToken } from './lib/api';
import { StaffAuthProvider } from './lib/authContext';
import { parsePathname, useLocation, useNavigate } from './lib/router';
import type {
  AuthSessionProfile,
  HealthResponse,
  PublicPharmacyDetail,
} from './types/portal';

const AdminDashboardShell = lazy(() =>
  import('./components/AdminDashboardShell').then((m) => ({ default: m.AdminDashboardShell }))
);
const AdminLoginView = lazy(() =>
  import('./components/AdminLoginView').then((m) => ({ default: m.AdminLoginView }))
);
const SetupRequiredView = lazy(() =>
  import('./components/SetupRequiredView').then((m) => ({ default: m.SetupRequiredView }))
);
const PharmacyDisclosureView = lazy(() =>
  import('./components/PharmacyDisclosureView').then((m) => ({ default: m.PharmacyDisclosureView }))
);
const PharmacyLicenceView = lazy(() =>
  import('./components/PharmacyLicenceView').then((m) => ({ default: m.PharmacyLicenceView }))
);
const PharmacyMedicinesView = lazy(() =>
  import('./components/PharmacyMedicinesView').then((m) => ({ default: m.PharmacyMedicinesView }))
);
const PharmacyPharmacistView = lazy(() =>
  import('./components/PharmacyPharmacistView').then((m) => ({ default: m.PharmacyPharmacistView }))
);

const PUBLIC_DETAIL_CACHE_TTL_MS = 120_000;

function readCachedPublicDetail(key: string): PublicPharmacyDetail | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; detail?: PublicPharmacyDetail };
    if (!parsed?.detail || typeof parsed.savedAt !== 'number') return null;
    if (Date.now() - parsed.savedAt > PUBLIC_DETAIL_CACHE_TTL_MS) {
      sessionStorage.removeItem(key);
      return null;
    }
    return parsed.detail;
  } catch {
    return null;
  }
}

function writeCachedPublicDetail(key: string, detail: PublicPharmacyDetail | null): void {
  try {
    if (!detail) {
      sessionStorage.removeItem(key);
      return;
    }
    sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), detail }));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function PageLoadingFallback() {
  return (
    <main className="min-h-screen bg-canvas px-4 py-12 sm:px-6">
      <div className="mx-auto max-w-[1200px]">
        <div className="h-6 w-48 animate-pulse rounded bg-[#DCE8E1]" />
        <div className="mt-10 grid gap-8 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-6">
            <div className="h-12 w-full max-w-md animate-pulse rounded bg-[#DCE8E1]" />
            <div className="h-5 w-80 max-w-full animate-pulse rounded bg-[#E8F1EC]" />
            <div className="mt-6 h-11 w-full max-w-lg animate-pulse rounded bg-[#E8F1EC]" />
          </div>
          <div className="h-[340px] animate-pulse rounded-2xl bg-[#E5EFE9] lg:col-span-6" />
        </div>
      </div>
    </main>
  );
}

export default function App() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();

  const route = parsePathname(pathname);
  const activeSlug = route.kind === 'pharmacy' ? route.slug : null;
  const activeQrCode = route.kind === 'qr' ? route.qrCode : null;
  const isAdminRoute = route.kind === 'admin' || route.kind === 'admin_login';

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const [primaryDetail, setPrimaryDetail] = useState<PublicPharmacyDetail | null>(() =>
    readCachedPublicDetail('pdp_public_primary')
  );
  const [slugDetail, setSlugDetail] = useState<PublicPharmacyDetail | null>(() =>
    activeSlug ? readCachedPublicDetail(`pdp_public_slug:${activeSlug}`) : null
  );
  const [loadingPharmacy, setLoadingPharmacy] = useState(false);
  const [pharmacyError, setPharmacyError] = useState<string | null>(null);

  const [loadingQr, setLoadingQr] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);

  // Session lives strictly in a server-managed HTTP-only cookie (never in JS or storage)
  const [profile, setProfile] = useState<AuthSessionProfile | null>(null);
  const [checkingSession, setCheckingSession] = useState(isAdminRoute);

  const restoreSession = useCallback(async () => {
    setCheckingSession(true);
    try {
      const session = await apiRequest<
        ({ authenticated: false } | ({ authenticated: true } & AuthSessionProfile))
      >('/api/auth/session');
      if (session.authenticated) {
        setProfile(session);
      } else {
        setProfile(null);
      }
    } catch {
      setProfile(null);
    } finally {
      setCheckingSession(false);
    }
  }, []);

  const loadHealth = useCallback(async () => {
    setCheckingHealth(true);
    try {
      const nextHealth = await apiRequest<HealthResponse>('/api/health');
      setHealth(nextHealth);
      return nextHealth;
    } catch {
      setHealth(null);
      return null;
    } finally {
      setCheckingHealth(false);
    }
  }, []);

  const loadPrimaryPharmacy = useCallback(async () => {
    const cached = readCachedPublicDetail('pdp_public_primary');
    if (cached) {
      setPrimaryDetail(cached);
    } else {
      setLoadingPharmacy(true);
    }
    setPharmacyError(null);
    try {
      const res = await apiRequest<{ configured: boolean; detail: PublicPharmacyDetail | null }>(
        '/api/public/primary'
      );
      if (!res.configured) {
        writeCachedPublicDetail('pdp_public_primary', null);
        setPrimaryDetail(null);
        await loadHealth();
        return;
      }
      writeCachedPublicDetail('pdp_public_primary', res.detail);
      setPrimaryDetail(res.detail);
      if (!res.detail) {
        await loadHealth();
      }
    } catch (err) {
      if (!cached) {
        setPharmacyError(
          err instanceof ApiError ? err.message : 'Unable to load pharmacy details.'
        );
      }
    } finally {
      setLoadingPharmacy(false);
    }
  }, [loadHealth]);

  const loadPharmacyBySlug = useCallback(async (slug: string, isActive: () => boolean = () => true) => {
    const cacheKey = `pdp_public_slug:${slug}`;
    const cached = readCachedPublicDetail(cacheKey);
    if (cached && isActive()) {
      setSlugDetail(cached);
    } else {
      setLoadingPharmacy(true);
    }
    setPharmacyError(null);
    try {
      const detail = await apiRequest<PublicPharmacyDetail>(
        `/api/public/pharmacies/${encodeURIComponent(slug)}`
      );
      writeCachedPublicDetail(cacheKey, detail);
      if (isActive()) setSlugDetail(detail);
    } catch (err) {
      if (isActive() && !cached) {
        setSlugDetail(null);
        setPharmacyError(
          err instanceof ApiError ? err.message : 'Unable to load this pharmacy page.'
        );
      }
    } finally {
      if (isActive()) setLoadingPharmacy(false);
    }
  }, []);

  const resolveQrCode = useCallback(
    async (code: string, isActive: () => boolean = () => true) => {
      setLoadingQr(true);
      setQrError(null);
      try {
        const res = await apiRequest<{ slug: string; name: string; qr_code: string }>(
          `/api/public/qr/${encodeURIComponent(code)}`
        );
        if (isActive()) {
          navigate(`/p/${encodeURIComponent(res.slug)}/disclosure`, { replace: true });
        }
      } catch (err) {
        if (isActive()) {
          setQrError(
            err instanceof ApiError ? err.message : 'Unable to open this QR link right now.'
          );
        }
      } finally {
        if (isActive()) setLoadingQr(false);
      }
    },
    [navigate]
  );

  useEffect(() => {
    if (isAdminRoute) {
      loadHealth();
      restoreSession();
      return;
    }
    // Check session lazily in background on public routes for Staff sign-in link
    restoreSession();
  }, [isAdminRoute, loadHealth, restoreSession]);

  useEffect(() => {
    if (isAdminRoute || activeSlug || activeQrCode || route.kind === 'not_found') {
      return;
    }
    loadPrimaryPharmacy();
  }, [isAdminRoute, activeSlug, activeQrCode, route.kind, loadPrimaryPharmacy]);

  // Keep session synchronized across tabs when staff return to an admin tab
  useEffect(() => {
    if (!isAdminRoute) return;
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        restoreSession();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isAdminRoute, restoreSession]);

  useEffect(() => {
    if (!activeSlug) {
      setSlugDetail(null);
      return;
    }
    let active = true;
    loadPharmacyBySlug(activeSlug, () => active);
    return () => {
      active = false;
    };
  }, [activeSlug, loadPharmacyBySlug]);

  useEffect(() => {
    if (!activeQrCode) {
      setQrError(null);
      setLoadingQr(false);
      return;
    }
    let active = true;
    resolveQrCode(activeQrCode, () => active);
    return () => {
      active = false;
    };
  }, [activeQrCode, resolveQrCode]);

  // Wait for cookie check before redirecting protected routes
  useEffect(() => {
    if (checkingSession) return;
    if (route.kind === 'admin' && !profile) {
      navigate('/admin/login', { replace: true });
    } else if (route.kind === 'admin_login' && profile) {
      navigate('/admin', { replace: true });
    }
  }, [route.kind, checkingSession, profile, navigate]);

  const handleSignOut = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Proceed to clear local UI state even if network request fails
    }
    setCsrfToken(null);
    setProfile(null);
    navigate('/admin/login', { replace: true });
  }, [navigate]);

  const isSignedIn = Boolean(profile);

  const isSetupIncomplete =
    !checkingHealth &&
    health !== null &&
    (!health.supabase.backendConfigured ||
      !health.supabase.clientConfigured ||
      !health.supabase.reachable ||
      !health.supabase.schemaReady);

  // /admin/login
  if (route.kind === 'admin_login') {
    if (checkingSession || profile) {
      return (
        <main className="flex min-h-screen items-center justify-center bg-[#FAF9F6] text-sm text-[#43524A]">
          Checking your session…
        </main>
      );
    }
    return (
      <Suspense fallback={<PageLoadingFallback />}>
        <AdminLoginView
          health={health}
          pharmacyName={primaryDetail?.profile.name ?? null}
          onAuthenticated={(nextProfile) => {
            setProfile(nextProfile);
          }}
        />
      </Suspense>
    );
  }

  // Protected /admin workspace
  if (route.kind === 'admin') {
    if (checkingSession) {
      return (
        <main className="flex min-h-screen items-center justify-center bg-[#FAF9F6] text-sm text-[#43524A]">
          Restoring your session…
        </main>
      );
    }
    if (!profile) {
      return null;
    }
    return (
      <Suspense fallback={<PageLoadingFallback />}>
        <AdminDashboardShell
          profile={profile}
          health={health}
          onProfileUpdated={setProfile}
          onSignOut={handleSignOut}
        />
      </Suspense>
    );
  }

  if (isSetupIncomplete) {
    return (
      <Suspense fallback={<PageLoadingFallback />}>
        <div className="min-h-screen bg-[#FAF9F6]">
          <SetupRequiredView
            health={health}
            checking={checkingHealth}
            onRetry={loadPrimaryPharmacy}
          />
        </div>
      </Suspense>
    );
  }

  // /q/:code redirect resolver
  if (route.kind === 'qr') {
    if (qrError) {
      return (
        <main className="flex min-h-screen flex-col items-center justify-center bg-[#FAF9F6] px-4 py-16 text-center">
          <h1 className="font-display text-3xl font-medium text-[#143A2E]">
            QR link unavailable
          </h1>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-[#43524A]">
            {qrError}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-4">
            {activeQrCode && (
              <button
                type="button"
                onClick={() => resolveQrCode(activeQrCode)}
                className="inline-flex min-h-[42px] items-center rounded-md bg-[#143A2E] px-5 text-sm font-medium text-[#FAF9F6] hover:bg-[#0E2B22]"
              >
                Retry
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/')}
              className="inline-flex min-h-[42px] items-center rounded-md border border-[#143A2E]/25 bg-[#FFFFFF] px-5 text-sm font-medium text-[#143A2E] hover:border-[#143A2E]"
            >
              Back to home
            </button>
          </div>
        </main>
      );
    }

    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-[#FAF9F6] px-4 py-16 text-center">
        <p className="text-sm text-[#43524A]">
          {loadingQr ? 'Opening pharmacy summary…' : 'Opening pharmacy summary…'}
        </p>
      </main>
    );
  }

  // Unknown public path
  if (route.kind === 'not_found') {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-[#FAF9F6] px-4 py-16 text-center">
        <h1 className="font-display text-3xl font-medium text-[#143A2E]">
          Page not found
        </h1>
        <p className="mt-3 max-w-md text-sm leading-relaxed text-[#43524A]">
          We could not find the page you opened.
        </p>
        <div className="mt-6">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex min-h-[42px] items-center rounded-md bg-[#143A2E] px-5 text-sm font-medium text-[#FAF9F6] hover:bg-[#0E2B22]"
          >
            Back to home
          </button>
        </div>
      </main>
    );
  }

  const activeDetail = activeSlug
    ? slugDetail?.profile.slug === activeSlug
      ? slugDetail
      : null
    : primaryDetail;

  if (checkingHealth || (loadingPharmacy && !activeDetail)) {
    return (
      <main className="min-h-screen bg-[#FAF9F6] px-4 py-12 sm:px-6">
        <div className="mx-auto max-w-[1200px]">
          <div className="h-6 w-48 animate-pulse rounded bg-[#E2E0D6]" />
          <div className="mt-12 grid gap-8 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-6">
              <div className="h-4 w-36 animate-pulse rounded bg-[#E2E0D6]" />
              <div className="h-14 w-full max-w-md animate-pulse rounded bg-[#E2E0D6]" />
              <div className="h-5 w-80 max-w-full animate-pulse rounded bg-[#EFECE4]" />
              <div className="mt-6 h-11 w-full max-w-lg animate-pulse rounded bg-[#EFECE4]" />
            </div>
            <div className="h-[340px] animate-pulse rounded-xl bg-[#E6E1D5] lg:col-span-6" />
          </div>
        </div>
      </main>
    );
  }

  if (pharmacyError || !activeDetail) {
    const staffHref = isSignedIn ? '/admin' : '/admin/login';
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-[#FAF9F6] px-4 py-16 text-center">
        <h1 className="font-display text-3xl font-medium text-[#143A2E]">
          {activeSlug ? 'Pharmacy page unavailable' : 'Pharmacy page not available yet'}
        </h1>
        <p className="mt-3 max-w-md text-sm leading-relaxed text-[#43524A]">
          {pharmacyError ?? 'No pharmacy profile is currently available to display.'}
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-4">
          <button
            type="button"
            onClick={() => {
              if (activeSlug) {
                loadPharmacyBySlug(activeSlug);
              } else {
                loadPrimaryPharmacy();
              }
            }}
            className="inline-flex min-h-[42px] items-center rounded-md bg-[#143A2E] px-5 text-sm font-medium text-[#FAF9F6] hover:bg-[#0E2B22]"
          >
            Retry
          </button>
          {activeSlug && (
            <button
              type="button"
              onClick={() => navigate('/')}
              className="inline-flex min-h-[42px] items-center rounded-md border border-[#143A2E]/25 bg-[#FFFFFF] px-5 text-sm font-medium text-[#143A2E] hover:border-[#143A2E]"
            >
              Back to home
            </button>
          )}
          <a
            href={staffHref}
            onClick={(e) => {
              e.preventDefault();
              navigate(staffHref);
            }}
            className="text-sm font-medium text-[#143A2E] underline decoration-[#CCC6B8] underline-offset-4 hover:decoration-[#0E6F56]"
          >
            Staff sign in
          </a>
        </div>
      </main>
    );
  }

  const isPrimaryPharmacy =
    route.kind === 'home' ||
    Boolean(primaryDetail && activeDetail.profile.slug === primaryDetail.profile.slug);

  let publicContent;
  if (route.subPage === 'medicines') {
    const initialQuery = new URLSearchParams(search).get('q') ?? '';
    publicContent = (
      <Suspense fallback={<PageLoadingFallback />}>
        <PharmacyMedicinesView
          data={activeDetail}
          initialQuery={initialQuery}
          isPrimary={isPrimaryPharmacy}
        />
      </Suspense>
    );
  } else if (route.subPage === 'pharmacist') {
    publicContent = (
      <Suspense fallback={<PageLoadingFallback />}>
        <PharmacyPharmacistView data={activeDetail} isPrimary={isPrimaryPharmacy} />
      </Suspense>
    );
  } else if (route.subPage === 'licence') {
    publicContent = (
      <Suspense fallback={<PageLoadingFallback />}>
        <PharmacyLicenceView data={activeDetail} isPrimary={isPrimaryPharmacy} />
      </Suspense>
    );
  } else if (route.subPage === 'disclosure') {
    publicContent = (
      <Suspense fallback={<PageLoadingFallback />}>
        <PharmacyDisclosureView data={activeDetail} isPrimary={isPrimaryPharmacy} />
      </Suspense>
    );
  } else {
    publicContent = <PharmacyHomeView data={activeDetail} isPrimary={isPrimaryPharmacy} />;
  }

  return <StaffAuthProvider isSignedIn={isSignedIn}>{publicContent}</StaffAuthProvider>;
}

import { type FormEvent, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Clock,
  Download,
  FileText,
  MapPin,
  Navigation,
  Phone,
  Pill,
  Search,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import heroPharmacyImg from '../assets/images/hero-pharmacy.webp';
import { ApiError, apiRequest, formatAvailabilityLabel, formatShortDate } from '../lib/api';
import {
  NOT_PUBLISHED_TEXT,
  buildDirectionsHref,
  buildPharmacyNavLinks,
  buildPhoneHref,
  buildQrTargetUrl,
  formatMedicineHeading,
  formatMrpLabel,
  formatOperatingHours,
  formatPharmacyAddress,
  formatPharmacyLocality,
  getPharmacistPublicPhoto,
  getPharmacistPublicQualification,
  toSafeHttpHref,
} from '../lib/pharmacyDisplay';
import { useNavigate } from '../lib/router';
import type { PublicPharmacyDetail } from '../types/portal';
import { PublicFooter } from './PublicFooter';
import { PublicHeader } from './PublicHeader';
import { QrCodeBlock } from './QrCodeBlock';

/**
 * Splits a dynamic pharmacy name into a deep-green lead phrase and a fresh
 * emerald highlight phrase without hardcoding any pharmacy name.
 */
function splitHeadlineName(rawName: string): { lead: string; accent: string | null } {
  const cleaned = rawName.trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return { lead: cleaned, accent: null };
  if (words.length >= 3 && words[words.length - 1].startsWith('(')) {
    return {
      lead: words.slice(0, -2).join(' '),
      accent: words.slice(-2).join(' '),
    };
  }
  return {
    lead: words.slice(0, -1).join(' '),
    accent: words[words.length - 1],
  };
}

interface PharmacyHomeViewProps {
  data: PublicPharmacyDetail;
  isPrimary?: boolean;
}

export function PharmacyHomeView({ data, isPrimary = false }: PharmacyHomeViewProps) {
  const navigate = useNavigate();
  const { profile, licences, pharmacists, medicines, priceLists } = data;

  const [query, setQuery] = useState('');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadNote, setDownloadNote] = useState<string | null>(null);

  useEffect(() => {
    if (profile.name) {
      document.title = profile.name;
    }
  }, [profile.name]);

  const phoneHref = buildPhoneHref(profile.phone);
  const directionsHref = buildDirectionsHref(profile);
  const fullAddress = formatPharmacyAddress(profile);
  const localityLine = formatPharmacyLocality(profile);
  const savedIntroduction = profile.introduction?.trim() || null;
  const heroLine = savedIntroduction
    ? savedIntroduction.split(/(?<=[.!?])\s+/)[0]?.trim() || savedIntroduction
    : localityLine
      ? `Medicine availability, pharmacist details, and licence records in ${localityLine}.`
      : 'Medicine availability, pharmacist details, and licence records.';
  const headlineParts = useMemo(() => splitHeadlineName(profile.name), [profile.name]);
  const hoursRows = formatOperatingHours(profile.operating_hours);
  const qrUrl = buildQrTargetUrl(profile);

  const primaryPharmacist = pharmacists[0] ?? null;
  const hasPharmacistSection = pharmacists.length > 0;

  const encodedSlug = encodeURIComponent(profile.slug);
  const medicinesPath = `/p/${encodedSlug}/medicines`;
  const pharmacistPath = `/p/${encodedSlug}/pharmacist`;
  const licencePath = `/p/${encodedSlug}/licence`;
  const disclosurePath = `/p/${encodedSlug}/disclosure`;
  const homeHref = isPrimary ? '/' : `/p/${encodedSlug}`;

  const navItems = useMemo(
    () => buildPharmacyNavLinks(profile.slug, { isPrimary }),
    [profile.slug, isPrimary]
  );

  const featuredList = useMemo(() => {
    const featured = medicines.filter((m) => m.is_featured);
    if (featured.length > 0) return featured.slice(0, 6);
    return medicines.slice(0, 6);
  }, [medicines]);

  const handleHeroSearch = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    navigate(trimmed ? `${medicinesPath}?q=${encodeURIComponent(trimmed)}` : medicinesPath);
  };

  const handleCardNavigate = (href: string) => {
    if (href.startsWith('#')) {
      document.getElementById(href.slice(1))?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    navigate(href);
  };

  const quickCards = useMemo(
    () => [
      {
        id: 'medicines',
        label: 'Medicines',
        subtitle: 'Search stock',
        href: medicinesPath,
        icon: Pill,
      },
      {
        id: 'pharmacist',
        label: 'Pharmacist',
        subtitle: 'Team details',
        href: pharmacistPath,
        icon: UserCheck,
      },
      {
        id: 'licence',
        label: 'Licence',
        subtitle: 'Drug licence',
        href: licencePath,
        icon: ShieldCheck,
      },
      {
        id: 'price-list',
        label: 'Price list',
        subtitle: priceLists.length > 0 ? 'Price lists' : 'Full summary',
        href: priceLists.length > 0 ? '#price-lists' : disclosurePath,
        icon: FileText,
      },
      {
        id: 'contact',
        label: 'Contact',
        subtitle: 'Phone & hours',
        href: '#visit',
        icon: Phone,
      },
    ],
    [medicinesPath, pharmacistPath, licencePath, disclosurePath, priceLists.length]
  );

  const handlePriceListDownload = async (priceListId: string) => {
    setDownloadingId(priceListId);
    setDownloadNote(null);
    try {
      const res = await apiRequest<{ signedUrl: string; title: string }>(
        `/api/public/price-lists/${encodeURIComponent(priceListId)}/download`
      );
      const safeHref = toSafeHttpHref(res.signedUrl);
      if (!safeHref) throw new Error('Invalid download URL');
      const link = document.createElement('a');
      link.href = safeHref;
      link.rel = 'noopener noreferrer';
      link.target = '_blank';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setDownloadNote(`Download link ready for "${res.title}".`);
    } catch (err) {
      setDownloadNote(
        err instanceof ApiError ? err.message : 'Unable to prepare this download right now.'
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const availabilityClass = (status: string) => {
    if (status === 'available') return 'text-emerald';
    if (status === 'limited_stock') return 'text-[#8C5208]';
    if (status === 'availability_not_confirmed') return 'text-ink-muted';
    return 'text-[#8C2D23]';
  };

  return (
    <div id="home" className="min-h-screen bg-canvas text-ink">
      {/* 1. Header */}
      <PublicHeader
        pharmacyName={profile.name}
        homeHref={homeHref}
        logoPath={profile.logo_path}
        phone={profile.phone}
        navItems={navItems}
        activeSection="home"
      />

      <main>
        {/* 2. Hero — bright two-column layout with soft mint tint and static editorial photo */}
        <section className="hero-mint-bg border-b border-line">
          <div className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 lg:py-10">
            <div className="grid items-center gap-6 lg:grid-cols-12 lg:gap-10">
              <div className="animate-subtle-rise min-w-0 lg:col-span-6">
                {localityLine && (
                  <p className="inline-flex items-center gap-2 rounded-full border border-line bg-surface/90 px-3 py-1 text-xs font-medium text-emerald shadow-xs">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-bright" aria-hidden="true" />
                    {localityLine}
                  </p>
                )}

                <h1 className="mt-2.5 font-display text-[clamp(2rem,4vw,3.35rem)] font-semibold leading-[1.06] tracking-[-0.03em] text-accent [text-wrap:balance]">
                  <span>{headlineParts.lead}</span>
                  {headlineParts.accent && (
                    <>
                      {' '}
                      <span className="text-emerald">{headlineParts.accent}</span>
                    </>
                  )}
                </h1>

                <p className="mt-2.5 max-w-xl text-[15px] leading-[1.55] text-ink-muted sm:text-base">
                  {heroLine}
                </p>

                {/* Wide medicine search bar (uses existing medicine search route) */}
                <form
                  onSubmit={handleHeroSearch}
                  className="card-shadow mt-4 flex w-full max-w-xl items-center gap-1.5 rounded-2xl border border-line-strong bg-surface p-1.5 focus-within:border-emerald focus-within:ring-2 focus-within:ring-emerald/15 sm:mt-5"
                >
                  <div className="relative min-w-0 flex-1">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      aria-label="Search medicines"
                      placeholder="Search medicines..."
                      className="min-h-[42px] w-full rounded-xl bg-transparent py-2 pl-9 pr-2 text-sm text-ink placeholder:text-ink-subtle focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    className="inline-flex min-h-[42px] shrink-0 items-center justify-center rounded-xl bg-emerald px-4 text-sm font-medium text-white transition-colors duration-150 hover:bg-emerald-hover sm:px-5"
                  >
                    Search
                  </button>
                </form>

                {/* Primary hero actions: View medicines & Call pharmacy */}
                <div className="mt-3.5 flex flex-wrap items-center gap-3 sm:mt-4">
                  <button
                    type="button"
                    onClick={() => navigate(medicinesPath)}
                    className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl bg-emerald px-5 py-2.5 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-emerald-hover"
                  >
                    View medicines
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                  {phoneHref && (
                    <a
                      href={phoneHref}
                      className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl border border-line-strong bg-surface px-5 py-2.5 text-sm font-medium text-accent shadow-xs transition-colors duration-150 hover:border-emerald hover:bg-accent-soft"
                    >
                      <Phone className="h-4 w-4 text-emerald" aria-hidden="true" />
                      Call pharmacy
                    </a>
                  )}
                </div>
              </div>

              <div className="lg:col-span-6">
                <div className="editorial-shadow overflow-hidden rounded-2xl border border-line bg-hero-mint">
                  <img
                    src={heroPharmacyImg}
                    alt="Medicine blister strips, unbranded bottles, a stethoscope, and a small potted plant"
                    width={1152}
                    height={864}
                    loading="eager"
                    decoding="async"
                    className="h-52 w-full object-cover sm:h-72 lg:h-[360px]"
                  />
                </div>
              </div>
            </div>

            {/* Quick-access icon cards linking strictly to existing pages/sections */}
            <nav
              aria-label="Quick pharmacy links"
              className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:mt-8 lg:grid-cols-5"
            >
              {quickCards.map((card, idx) => {
                const Icon = card.icon;
                return (
                  <a
                    key={card.id}
                    href={card.href}
                    onClick={(e) => {
                      e.preventDefault();
                      handleCardNavigate(card.href);
                    }}
                    className={`card-shadow group flex min-w-0 items-center gap-3 rounded-2xl border border-line bg-surface p-3.5 transition-all duration-150 hover:-translate-y-0.5 hover:border-emerald/45 hover:bg-accent-soft/45 ${
                      idx === quickCards.length - 1 ? 'col-span-2 sm:col-span-1' : ''
                    }`}
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-emerald transition-colors group-hover:bg-emerald group-hover:text-white">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-accent">
                        {card.label}
                      </span>
                      <span className="block truncate text-xs text-ink-subtle">
                        {card.subtitle}
                      </span>
                    </span>
                  </a>
                );
              })}
            </nav>
          </div>
        </section>

        {/* 3. Trust strip — deep forest green contrast band, each licence on its own line */}
        <section id="licence" className="bg-accent text-canvas">
          <dl className="mx-auto grid max-w-[1200px] divide-y divide-canvas/15 px-4 sm:px-6 md:grid-cols-3 md:divide-x md:divide-y-0">
            <div className="py-4 md:pr-8">
              <dt className="text-xs font-medium tracking-wide text-[#B7C9C0]">
                Drug licence
              </dt>
              <dd className="mt-1 font-mono text-sm font-medium text-canvas tabular-nums">
                {licences.length > 0 ? (
                  <span className="flex flex-col gap-0.5">
                    {licences.map((lic) => (
                      <span key={lic.id} className="whitespace-nowrap">
                        {lic.licence_number}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="font-sans font-normal text-[#D3E0D9]">{NOT_PUBLISHED_TEXT}</span>
                )}
              </dd>
            </div>

            <div className="py-4 md:px-8">
              <dt className="text-xs font-medium tracking-wide text-[#B7C9C0]">
                Pharmacist
              </dt>
              <dd className="mt-1 text-sm font-medium text-canvas">
                {primaryPharmacist ? (
                  <>
                    <span>{primaryPharmacist.full_name}</span>
                    {primaryPharmacist.registration_number && (
                      <span className="mt-0.5 block font-mono text-xs font-normal text-[#D3E0D9] tabular-nums whitespace-nowrap">
                        Reg. {primaryPharmacist.registration_number}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="font-normal text-[#D3E0D9]">{NOT_PUBLISHED_TEXT}</span>
                )}
              </dd>
            </div>

            <div className="py-4 md:pl-8">
              <dt className="text-xs font-medium tracking-wide text-[#B7C9C0]">
                Last stock update
              </dt>
              <dd className="mt-1 font-mono text-sm font-medium text-canvas tabular-nums">
                {profile.last_stock_published_at
                  ? formatShortDate(profile.last_stock_published_at)
                  : 'Not updated yet'}
              </dd>
            </div>
          </dl>
        </section>

        {/* 4. Medicine availability */}
        <section id="medicines" className="bg-canvas">
          <div className="mx-auto max-w-[1200px] px-4 py-10 sm:px-6 lg:py-12">
            <div className="flex flex-col gap-4 border-b border-line pb-5 md:flex-row md:items-end md:justify-between">
              <div>
                <h2 className="font-display text-2xl font-medium tracking-[-0.02em] text-accent sm:text-3xl">
                  Medicine availability
                </h2>
                <p className="mt-1.5 text-sm text-ink-muted">
                  Availability may change. Please call to confirm.
                </p>
              </div>

              <a
                href={medicinesPath}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(medicinesPath);
                }}
                className="inline-flex min-h-[38px] items-center gap-1.5 text-sm font-medium text-accent underline decoration-emerald/50 underline-offset-4 transition-colors hover:text-emerald hover:decoration-emerald shrink-0"
              >
                {medicines.length > 0 ? `View all medicines (${medicines.length})` : 'View medicines page'}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </a>
            </div>

            {medicines.length === 0 ? (
              <div className="mt-5 flex flex-col items-start justify-between gap-3 border-b border-line pb-6 sm:flex-row sm:items-center">
                <p className="text-sm text-ink-muted">
                  {NOT_PUBLISHED_TEXT}.
                </p>
                {phoneHref && (
                  <a
                    href={phoneHref}
                    className="inline-flex min-h-[38px] items-center gap-2 text-sm font-medium text-accent underline decoration-emerald/50 underline-offset-4 hover:decoration-emerald"
                  >
                    <Phone className="h-4 w-4 text-emerald" aria-hidden="true" />
                    Call {profile.phone}
                  </a>
                )}
              </div>
            ) : (
              <>
                <ul className="divide-y divide-line border-b border-line">
                  {featuredList.map((med) => {
                    const mrpLabel = formatMrpLabel(med.mrp);
                    return (
                      <li
                        key={med.id}
                        className="flex flex-col gap-1.5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                      >
                        <div className="min-w-0">
                          <p className="font-display text-lg font-medium text-accent">
                            {formatMedicineHeading(med.medicine_name, med.strength)}
                          </p>
                          <p className="mt-0.5 text-sm text-ink-muted">
                            {[med.generic_name, med.dosage_form, med.pack_unit]
                              .filter(Boolean)
                              .join(' · ') || med.brand_name || 'General item'}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 sm:flex-col sm:items-end shrink-0">
                          <span className={`text-sm font-medium ${availabilityClass(med.availability_status)}`}>
                            {formatAvailabilityLabel(med.availability_status)}
                          </span>
                          {mrpLabel && (
                            <span className="font-mono text-xs text-ink-subtle tabular-nums">
                              {mrpLabel}
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>

                <div className="mt-5">
                  <a
                    href={medicinesPath}
                    onClick={(e) => {
                      e.preventDefault();
                      navigate(medicinesPath);
                    }}
                    className="inline-flex min-h-[40px] items-center gap-2 text-sm font-medium text-accent underline decoration-emerald/50 underline-offset-4 transition-colors hover:text-emerald hover:decoration-emerald"
                  >
                    Browse and search all medicines
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </a>
                </div>
              </>
            )}
          </div>
        </section>

        {/* 5. Pharmacist */}
        {hasPharmacistSection && (
          <section id="pharmacist" className="border-t border-line bg-surface">
            <div className="mx-auto max-w-[1200px] px-4 py-10 sm:px-6 lg:py-12">
              <div className="grid gap-8 lg:grid-cols-12 lg:items-start">
                <div className="lg:col-span-4">
                  <p className="text-xs font-medium tracking-wide text-emerald">
                    Our pharmacist
                  </p>
                  <h2 className="mt-1.5 font-display text-2xl font-medium tracking-[-0.02em] text-accent sm:text-3xl">
                    Meet the pharmacist
                  </h2>
                </div>

                <div className="space-y-8 lg:col-span-8">
                  {pharmacists.map((ph) => {
                    const photoSrc = getPharmacistPublicPhoto(ph);
                    const publicQualification = getPharmacistPublicQualification(ph);

                    return (
                      <article
                        key={ph.id}
                        className="flex flex-row items-start gap-4 sm:gap-5"
                      >
                        {photoSrc ? (
                          <img
                            src={photoSrc}
                            alt={`Portrait of ${ph.full_name}`}
                            referrerPolicy="no-referrer"
                            className="h-16 w-16 shrink-0 rounded-xl object-cover ring-1 ring-line sm:h-24 sm:w-24"
                          />
                        ) : (
                          <div
                            aria-hidden="true"
                            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-accent font-display text-xl font-medium text-canvas sm:h-20 sm:w-20 sm:text-2xl"
                          >
                            {ph.full_name.slice(0, 1).toUpperCase()}
                          </div>
                        )}

                        <div className="min-w-0 flex-1">
                          <h3 className="font-display text-lg font-medium leading-snug text-accent sm:text-2xl">
                            {ph.full_name}
                          </h3>
                          <p className="mt-0.5 text-sm font-medium text-emerald">
                            {[ph.designation, publicQualification].filter(Boolean).join(' · ') ||
                              'Registered Pharmacist'}
                          </p>
                          {(ph.registration_number || ph.registration_council) && (
                            <p className="mt-1.5 font-mono text-xs text-ink-muted tabular-nums">
                              {[
                                ph.registration_number ? `Reg. ${ph.registration_number}` : null,
                                ph.registration_council,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          )}
                          {ph.professional_bio && (
                            <p className="mt-2.5 max-w-2xl text-sm leading-[1.6] text-ink-muted">
                              {ph.professional_bio}
                            </p>
                          )}
                        </div>
                      </article>
                    );
                  })}
                  <div>
                    <a
                      href={`/p/${encodedSlug}/pharmacist`}
                      onClick={(e) => {
                        e.preventDefault();
                        navigate(`/p/${encodedSlug}/pharmacist`);
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1.5 text-sm font-medium text-accent underline decoration-emerald/50 underline-offset-4 hover:text-emerald hover:decoration-emerald"
                    >
                      View pharmacist details
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* 5b. Published Price Lists (shown strictly when published) */}
        {priceLists.length > 0 && (
          <section id="price-lists" className="border-t border-line bg-surface">
            <div className="mx-auto max-w-[1200px] px-4 py-10 sm:px-6 lg:py-12">
              <div className="grid gap-6 lg:grid-cols-12">
                <div className="lg:col-span-4">
                  <h2 className="font-display text-2xl font-medium tracking-[-0.02em] text-accent sm:text-3xl">
                    Price lists
                  </h2>
                  <p className="mt-2 text-sm text-ink-muted">
                    Price reference only. Availability not confirmed.
                  </p>
                </div>
                <div className="lg:col-span-8">
                  {downloadNote && (
                    <p className="mb-3 text-xs text-ink-muted">{downloadNote}</p>
                  )}
                  <div className="divide-y divide-line border-t border-b border-line">
                    {priceLists.map((pl) => (
                      <div
                        key={pl.id}
                        className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div>
                          <h3 className="text-sm font-medium text-ink">{pl.title}</h3>
                          <p className="mt-0.5 text-xs text-ink-subtle">
                            {[
                              pl.source_name,
                              pl.effective_date
                                ? `Effective ${formatShortDate(pl.effective_date)}`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                          {pl.premises_display_confirmed && (
                            <p className="mt-1 text-xs font-medium text-emerald">
                              Displayed at the pharmacy counter
                            </p>
                          )}
                        </div>
                        {pl.has_document && (
                          <button
                            type="button"
                            disabled={downloadingId === pl.id}
                            onClick={() => handlePriceListDownload(pl.id)}
                            className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-2 rounded-md border border-line-strong bg-canvas px-3.5 py-1.5 text-xs font-medium text-accent hover:border-accent disabled:opacity-60"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            {downloadingId === pl.id ? 'Preparing…' : 'Download'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* 6. Visit us — two columns from 1024px up */}
        <section id="visit" className="bg-accent text-canvas">
          <div className="mx-auto grid max-w-[1200px] gap-8 px-4 py-10 sm:px-6 lg:grid-cols-12 lg:items-center lg:py-12">
            <div className="lg:col-span-7">
              <h2 className="font-display text-2xl font-medium tracking-[-0.02em] text-canvas sm:text-3xl">
                Visit us
              </h2>

              <dl className="mt-6 space-y-4">
                {fullAddress && (
                  <div className="flex items-start gap-3">
                    <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-[#9CC5B5]" aria-hidden="true" />
                    <div>
                      <dt className="text-xs font-medium text-[#B7C9C0]">Address</dt>
                      <dd className="mt-0.5 text-sm leading-relaxed text-canvas sm:text-base">
                        {fullAddress}
                      </dd>
                    </div>
                  </div>
                )}

                {hoursRows.length > 0 && (
                  <div className="flex items-start gap-3">
                    <Clock className="mt-0.5 h-5 w-5 shrink-0 text-[#9CC5B5]" aria-hidden="true" />
                    <div>
                      <dt className="text-xs font-medium text-[#B7C9C0]">Hours</dt>
                      <dd className="mt-1 space-y-0.5 text-sm text-canvas">
                        {hoursRows.map((row) => (
                          <div key={row.label} className="flex flex-wrap gap-x-4">
                            <span className="min-w-[84px] text-[#C5D6CE]">{row.label}</span>
                            <span className="font-mono tabular-nums">{row.value}</span>
                          </div>
                        ))}
                      </dd>
                    </div>
                  </div>
                )}

                {profile.phone && (
                  <div className="flex items-start gap-3">
                    <Phone className="mt-0.5 h-5 w-5 shrink-0 text-[#9CC5B5]" aria-hidden="true" />
                    <div>
                      <dt className="text-xs font-medium text-[#B7C9C0]">Phone</dt>
                      <dd className="mt-0.5">
                        {phoneHref ? (
                          <a
                            href={phoneHref}
                            className="font-mono text-base text-canvas underline decoration-canvas/35 underline-offset-4 tabular-nums hover:decoration-canvas"
                          >
                            {profile.phone}
                          </a>
                        ) : (
                          <span className="font-mono text-base text-canvas tabular-nums">
                            {profile.phone}
                          </span>
                        )}
                      </dd>
                    </div>
                  </div>
                )}
              </dl>

              <div className="mt-6 flex flex-wrap items-center gap-3">
                {phoneHref && (
                  <a
                    href={phoneHref}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-md bg-canvas px-5 py-2 text-sm font-medium text-accent transition-colors duration-150 hover:bg-accent-soft"
                  >
                    <Phone className="h-4 w-4" aria-hidden="true" />
                    Call pharmacy
                  </a>
                )}
                {directionsHref && (
                  <a
                    href={directionsHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-md border border-canvas/35 px-5 py-2 text-sm font-medium text-canvas transition-colors duration-150 hover:border-canvas hover:bg-canvas/10"
                  >
                    <Navigation className="h-4 w-4" aria-hidden="true" />
                    Get directions
                  </a>
                )}
              </div>
            </div>

            {qrUrl && (
              <div className="flex flex-col items-center lg:col-span-5 lg:items-end">
                <div className="flex flex-col items-center">
                  <QrCodeBlock url={qrUrl} pharmacyName={profile.name} />
                  <p className="mt-2.5 text-center text-xs text-[#C5D6CE]">
                    Scan to view the full pharmacy summary
                  </p>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* 7. Footer */}
      <PublicFooter data={data} />
    </div>
  );
}

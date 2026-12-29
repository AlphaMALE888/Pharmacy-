import { useEffect, useMemo } from 'react';
import { Phone } from 'lucide-react';
import { formatShortDate } from '../lib/api';
import {
  NOT_PUBLISHED_TEXT,
  buildPharmacyNavLinks,
  buildPhoneHref,
  getPharmacistPublicPhoto,
  getPharmacistPublicQualification,
} from '../lib/pharmacyDisplay';
import type { PublicPharmacyDetail } from '../types/portal';
import { PublicFooter } from './PublicFooter';
import { PublicHeader } from './PublicHeader';

interface PharmacyPharmacistViewProps {
  data: PublicPharmacyDetail;
  isPrimary?: boolean;
}

export function PharmacyPharmacistView({
  data,
  isPrimary = false,
}: PharmacyPharmacistViewProps) {
  const { profile, pharmacists } = data;

  useEffect(() => {
    document.title = `Pharmacist — ${profile.name}`;
  }, [profile.name]);

  const encodedSlug = encodeURIComponent(profile.slug);
  const homeHref = isPrimary ? '/' : `/p/${encodedSlug}`;
  const navItems = useMemo(
    () => buildPharmacyNavLinks(profile.slug, { isPrimary }),
    [profile.slug, isPrimary]
  );
  const phoneHref = buildPhoneHref(profile.phone);

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      <PublicHeader
        pharmacyName={profile.name}
        homeHref={homeHref}
        logoPath={profile.logo_path}
        phone={profile.phone}
        navItems={navItems}
        activeSection="pharmacist"
      />

      <main className="flex-1">
        <section className="border-b border-line bg-surface">
          <div className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 lg:py-10">
            <p className="text-xs font-medium tracking-wide text-emerald">
              {profile.name}
            </p>
            <h1 className="mt-1.5 font-display text-3xl font-medium tracking-[-0.025em] text-accent sm:text-4xl">
              Pharmacist
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-ink-muted">
              Registered pharmacist details shared by the pharmacy.
            </p>
          </div>
        </section>

        <section className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 lg:py-12">
          {pharmacists.length === 0 ? (
            <div className="border-b border-line pb-8">
              <p className="text-base text-ink">{NOT_PUBLISHED_TEXT}.</p>
              {phoneHref && (
                <a
                  href={phoneHref}
                  className="mt-5 inline-flex min-h-[42px] items-center gap-2 rounded-md bg-accent px-5 py-2 text-sm font-medium text-canvas hover:bg-accent-hover"
                >
                  <Phone className="h-4 w-4" aria-hidden="true" />
                  Call {profile.phone}
                </a>
              )}
            </div>
          ) : (
            <div className="divide-y divide-line border-t border-b border-line">
              {pharmacists.map((ph) => {
                const photoSrc = getPharmacistPublicPhoto(ph);
                const publicQualification = getPharmacistPublicQualification(ph);

                return (
                  <article key={ph.id} className="py-8">
                    <div className="flex flex-row items-start gap-4 sm:gap-6">
                      {photoSrc ? (
                        <img
                          src={photoSrc}
                          alt={`Portrait of ${ph.full_name}`}
                          referrerPolicy="no-referrer"
                          className="h-16 w-16 shrink-0 rounded-xl object-cover ring-1 ring-line sm:h-28 sm:w-28"
                        />
                      ) : (
                        <div
                          aria-hidden="true"
                          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-accent font-display text-xl font-medium text-canvas sm:h-24 sm:w-24 sm:text-3xl"
                        >
                          {ph.full_name.slice(0, 1).toUpperCase()}
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <h2 className="font-display text-xl font-medium leading-snug text-accent sm:text-2xl">
                          {ph.full_name}
                        </h2>
                        <p className="mt-0.5 text-sm font-medium text-emerald">
                          {ph.designation || 'Registered Pharmacist'}
                        </p>
                      </div>
                    </div>

                    <dl className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                      <div>
                        <dt className="text-xs font-medium text-ink-subtle">
                          Registration number
                        </dt>
                        <dd className="mt-1 font-mono text-sm font-medium text-ink tabular-nums">
                          {ph.registration_number || NOT_PUBLISHED_TEXT}
                        </dd>
                      </div>

                      <div>
                        <dt className="text-xs font-medium text-ink-subtle">
                          Registration council
                        </dt>
                        <dd className="mt-1 text-sm text-ink">
                          {ph.registration_council || NOT_PUBLISHED_TEXT}
                        </dd>
                      </div>

                      {publicQualification && (
                        <div>
                          <dt className="text-xs font-medium text-ink-subtle">
                            Qualification
                          </dt>
                          <dd className="mt-1 text-sm text-ink">
                            {publicQualification}
                          </dd>
                        </div>
                      )}

                      {ph.appointment_date && (
                        <div>
                          <dt className="text-xs font-medium text-ink-subtle">
                            Appointed
                          </dt>
                          <dd className="mt-1 font-mono text-sm text-ink tabular-nums">
                            {formatShortDate(ph.appointment_date)}
                          </dd>
                        </div>
                      )}
                    </dl>

                    {ph.professional_bio && (
                      <p className="mt-6 max-w-2xl text-sm leading-[1.65] text-ink-muted">
                        {ph.professional_bio}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>

      <PublicFooter data={data} />
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Phone, Search } from 'lucide-react';
import { formatAvailabilityLabel, formatShortDate } from '../lib/api';
import {
  NOT_PUBLISHED_TEXT,
  buildPharmacyNavLinks,
  buildPhoneHref,
  filterMedicines,
  formatMrpLabel,
  paginateItems,
} from '../lib/pharmacyDisplay';
import type { PublicPharmacyDetail } from '../types/portal';
import { PublicFooter } from './PublicFooter';
import { PublicHeader } from './PublicHeader';

const PAGE_SIZE = 12;

interface PharmacyMedicinesViewProps {
  data: PublicPharmacyDetail;
  initialQuery?: string;
  isPrimary?: boolean;
}

export function PharmacyMedicinesView({
  data,
  initialQuery = '',
  isPrimary = false,
}: PharmacyMedicinesViewProps) {
  const { profile, medicines } = data;
  const [query, setQuery] = useState(initialQuery);
  const [availability, setAvailability] = useState('all');
  const [page, setPage] = useState(1);

  useEffect(() => {
    setQuery(initialQuery);
    setPage(1);
  }, [initialQuery, profile.slug]);

  useEffect(() => {
    document.title = `Medicines — ${profile.name}`;
  }, [profile.name]);

  // Keep ?q=... in sync cleanly so refreshing or sharing preserves the search term.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const trimmed = query.trim();
    if (trimmed) {
      params.set('q', trimmed);
    } else {
      params.delete('q');
    }
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState({}, '', nextUrl);
    }
  }, [query]);

  const encodedSlug = encodeURIComponent(profile.slug);
  const homeHref = isPrimary ? '/' : `/p/${encodedSlug}`;
  const navItems = useMemo(
    () => buildPharmacyNavLinks(profile.slug, { isPrimary }),
    [profile.slug, isPrimary]
  );
  const phoneHref = buildPhoneHref(profile.phone);

  const filtered = useMemo(
    () => filterMedicines(medicines, query, availability),
    [medicines, query, availability]
  );

  const paginated = useMemo(
    () => paginateItems(filtered, page, PAGE_SIZE),
    [filtered, page]
  );

  useEffect(() => {
    if (page !== paginated.page) {
      setPage(paginated.page);
    }
  }, [page, paginated.page]);

  const availabilityClass = (status: string) => {
    if (status === 'available') return 'text-[#0E6F56]';
    if (status === 'limited_stock') return 'text-[#8C5208]';
    if (status === 'availability_not_confirmed') return 'text-[#43524A]';
    return 'text-[#8C2D23]';
  };

  const hasActiveFilter = query.trim().length > 0 || availability !== 'all';

  return (
    <div className="flex min-h-screen flex-col bg-[#FAF9F6] text-[#17211C]">
      <PublicHeader
        pharmacyName={profile.name}
        homeHref={homeHref}
        logoPath={profile.logo_path}
        phone={profile.phone}
        navItems={navItems}
        activeSection="medicines"
      />

      <main className="flex-1">
        <section className="border-b border-[#E2E0D6] bg-[#FFFFFF]">
          <div className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 lg:py-10">
            <p className="text-xs font-medium tracking-wide text-[#0E6F56]">
              {profile.name}
            </p>
            <div className="mt-1.5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h1 className="font-display text-3xl font-medium tracking-[-0.025em] text-[#143A2E] sm:text-4xl">
                  Medicines
                </h1>
                <p className="mt-2 text-sm text-[#43524A]">
                  Availability may change. Please call to confirm.
                </p>
              </div>
              <div className="text-sm sm:text-right">
                <p className="text-xs text-[#606F66]">Last updated</p>
                <p
                  className={
                    profile.last_stock_published_at
                      ? 'mt-0.5 font-mono text-sm font-medium text-[#143A2E] tabular-nums'
                      : 'mt-0.5 text-sm text-[#43524A]'
                  }
                >
                  {profile.last_stock_published_at
                    ? formatShortDate(profile.last_stock_published_at)
                    : NOT_PUBLISHED_TEXT}
                </p>
              </div>
            </div>

            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1 min-w-0">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#606F66]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(1);
                  }}
                  aria-label="Search medicines"
                  placeholder="Search by name, brand, or generic"
                  className="min-h-[44px] w-full rounded-md border border-[#CCC6B8] bg-[#FAF9F6] py-2 pl-10 pr-3 text-sm text-[#17211C] placeholder:text-[#606F66] focus:border-[#0E6F56] focus:bg-[#FFFFFF] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/15"
                />
              </div>

              <div className="sm:w-56 shrink-0">
                <label htmlFor="availability-filter" className="sr-only">
                  Filter by availability
                </label>
                <select
                  id="availability-filter"
                  value={availability}
                  onChange={(e) => {
                    setAvailability(e.target.value);
                    setPage(1);
                  }}
                  className="min-h-[44px] w-full rounded-md border border-[#CCC6B8] bg-[#FAF9F6] px-3 text-sm text-[#17211C] focus:border-[#0E6F56] focus:bg-[#FFFFFF] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/15"
                >
                  <option value="all">All availability</option>
                  <option value="available">Available</option>
                  <option value="limited_stock">Limited stock</option>
                  <option value="currently_unavailable">Currently unavailable</option>
                  <option value="availability_not_confirmed">Availability not confirmed</option>
                </select>
              </div>
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 lg:py-10">
          {medicines.length === 0 ? (
            <div className="border-b border-[#E2E0D6] pb-8">
              <p className="text-base text-[#17211C]">{NOT_PUBLISHED_TEXT}.</p>
              <p className="mt-1.5 text-sm text-[#43524A]">
                Please call the pharmacy to check medicine availability.
              </p>
              {phoneHref && (
                <a
                  href={phoneHref}
                  className="mt-5 inline-flex min-h-[42px] items-center gap-2 rounded-md bg-[#143A2E] px-5 py-2 text-sm font-medium text-[#FAF9F6] transition-colors hover:bg-[#0E2B22]"
                >
                  <Phone className="h-4 w-4" aria-hidden="true" />
                  Call {profile.phone}
                </a>
              )}
            </div>
          ) : filtered.length === 0 ? (
            <div className="border-b border-[#E2E0D6] pb-8">
              <p className="text-base text-[#17211C]">
                No medicines match your current search or filter.
              </p>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setAvailability('all');
                    setPage(1);
                  }}
                  className="mt-3 text-sm font-medium text-[#0E6F56] underline underline-offset-4 hover:text-[#143A2E]"
                >
                  Clear search and filter
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[#606F66]">
                <p className="tabular-nums">
                  Showing {paginated.startIndex + 1}–{paginated.endIndex} of {paginated.totalItems} medicines
                </p>
                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setAvailability('all');
                      setPage(1);
                    }}
                    className="font-medium text-[#0E6F56] underline underline-offset-4 hover:text-[#143A2E]"
                  >
                    Clear filters
                  </button>
                )}
              </div>

              <ul className="divide-y divide-[#E2E0D6] border-t border-b border-[#E2E0D6]">
                {paginated.items.map((med) => {
                  const mrpLabel = formatMrpLabel(med.mrp);
                  return (
                    <li
                      key={med.id}
                      className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                    >
                      <div className="min-w-0">
                        <p className="font-display text-lg font-medium text-[#143A2E]">
                          {med.medicine_name}
                          {med.strength ? ` ${med.strength}` : ''}
                        </p>
                        <p className="mt-0.5 text-sm text-[#43524A]">
                          {[med.generic_name, med.brand_name, med.dosage_form, med.pack_unit]
                            .filter(Boolean)
                            .join(' · ') || 'General item'}
                        </p>
                        {med.manufacturer_name && (
                          <p className="mt-0.5 text-xs text-[#606F66]">
                            {med.manufacturer_name}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-col gap-1 sm:items-end shrink-0">
                        <span
                          className={`text-sm font-medium ${availabilityClass(med.availability_status)}`}
                        >
                          {formatAvailabilityLabel(med.availability_status)}
                        </span>
                        {med.availability_status === 'availability_not_confirmed' && (
                          <span className="text-[11px] text-[#606F66]">
                            Published price list · call to confirm
                          </span>
                        )}
                        {mrpLabel && (
                          <span className="font-mono text-xs text-[#43524A] tabular-nums">
                            {mrpLabel}
                          </span>
                        )}
                        {profile.show_public_quantities && med.public_quantity !== null && (
                          <span className="font-mono text-xs text-[#606F66] tabular-nums">
                            Stock: {med.public_quantity}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>

              {paginated.totalPages > 1 && (
                <nav
                  aria-label="Medicines pagination"
                  className="mt-6 flex items-center justify-between gap-4"
                >
                  <button
                    type="button"
                    disabled={paginated.page <= 1}
                    onClick={() => {
                      setPage((prev) => Math.max(1, prev - 1));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border border-[#CCC6B8] bg-[#FFFFFF] px-3.5 text-sm font-medium text-[#143A2E] transition-colors hover:border-[#143A2E] disabled:opacity-45 disabled:hover:border-[#CCC6B8]"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    Previous
                  </button>

                  <span className="font-mono text-xs text-[#43524A] tabular-nums">
                    Page {paginated.page} of {paginated.totalPages}
                  </span>

                  <button
                    type="button"
                    disabled={paginated.page >= paginated.totalPages}
                    onClick={() => {
                      setPage((prev) => Math.min(paginated.totalPages, prev + 1));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border border-[#CCC6B8] bg-[#FFFFFF] px-3.5 text-sm font-medium text-[#143A2E] transition-colors hover:border-[#143A2E] disabled:opacity-45 disabled:hover:border-[#CCC6B8]"
                  >
                    Next
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </nav>
              )}
            </>
          )}
        </section>
      </main>

      <PublicFooter data={data} />
    </div>
  );
}

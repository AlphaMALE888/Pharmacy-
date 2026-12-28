import { useState } from 'react';
import { Menu, Phone, X } from 'lucide-react';
import { buildPhoneHref, getMediaProxyPath } from '../lib/pharmacyDisplay';
import { useNavigate } from '../lib/router';

export interface PublicHeaderNavItem {
  id: string;
  label: string;
  href: string;
}

interface PublicHeaderProps {
  pharmacyName: string;
  homeHref?: string;
  logoPath?: string | null;
  phone?: string | null;
  navItems: PublicHeaderNavItem[];
  activeSection?: string;
}

export function PublicHeader({
  pharmacyName,
  homeHref = '/',
  logoPath,
  phone,
  navItems,
  activeSection = 'home',
}: PublicHeaderProps) {
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const phoneHref = buildPhoneHref(phone);
  const logoSrc = getMediaProxyPath('pharmacy-logos', logoPath);

  const handleLinkClick = (href: string) => {
    setMobileOpen(false);
    const hashIdx = href.indexOf('#');
    if (hashIdx >= 0) {
      const targetPath = href.slice(0, hashIdx) || '/';
      const hash = href.slice(hashIdx + 1);
      const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
      const normalizedTarget = targetPath.replace(/\/+$/, '') || '/';
      if (currentPath === normalizedTarget && hash) {
        document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
        return;
      }
    }
    navigate(href);
  };

  return (
    <header className="sticky top-0 z-30 border-b border-[#E2E0D6] bg-[#FAF9F6]">
      <div className="mx-auto flex min-h-14 max-w-[1200px] items-center justify-between gap-3 px-4 py-1.5 sm:gap-6 sm:px-6 sm:py-0">
        {/* Zone 1: pharmacy logo + name (wraps to 2 lines on narrow phones) */}
        <a
          href={homeHref}
          onClick={(e) => {
            e.preventDefault();
            handleLinkClick(homeHref);
          }}
          className="flex min-w-0 items-center gap-2.5 text-[#143A2E]"
        >
          {logoSrc ? (
            <img
              src={logoSrc}
              alt={`${pharmacyName} logo`}
              className="h-8 w-8 shrink-0 rounded-md object-cover ring-1 ring-[#E2E0D6]"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#143A2E] text-sm font-medium text-[#FAF9F6] font-display"
            >
              {pharmacyName.slice(0, 1).toUpperCase() || 'P'}
            </span>
          )}
          <span className="line-clamp-2 font-display text-[15px] font-medium leading-[1.2] tracking-[-0.02em] sm:truncate sm:text-lg sm:leading-tight">
            {pharmacyName}
          </span>
        </a>

        {/* Zone 2: clean single-line navigation links */}
        {navItems.length > 0 && (
          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-6 lg:gap-7">
            {navItems.map((item) => (
              <a
                key={item.id}
                href={item.href}
                onClick={(e) => {
                  e.preventDefault();
                  handleLinkClick(item.href);
                }}
                aria-current={activeSection === item.id ? 'page' : undefined}
                className={`whitespace-nowrap shrink-0 text-sm font-medium transition-colors duration-150 ${
                  activeSection === item.id
                    ? 'text-[#143A2E] underline decoration-[#0E6F56] decoration-2 underline-offset-8'
                    : 'text-[#43524A] hover:text-[#143A2E]'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>
        )}

        {/* Zone 3: Call button + mobile menu toggle */}
        <div className="flex items-center gap-2 shrink-0">
          {phoneHref && (
            <a
              href={phoneHref}
              className="hidden sm:inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md bg-[#143A2E] px-4 py-2 text-sm font-medium text-[#FAF9F6] transition-colors duration-150 hover:bg-[#0E2B22]"
            >
              <Phone className="h-3.5 w-3.5" aria-hidden="true" />
              Call
            </a>
          )}
          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-expanded={mobileOpen}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="inline-flex h-10 w-10 items-center justify-center rounded-md text-[#143A2E] transition-colors hover:bg-[#EFECE4] md:hidden"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <nav
          aria-label="Mobile navigation"
          className="border-t border-[#E2E0D6] bg-[#FAF9F6] px-4 py-3 md:hidden"
        >
          <div className="flex flex-col divide-y divide-[#E2E0D6]">
            {navItems.map((item) => (
              <a
                key={item.id}
                href={item.href}
                onClick={(e) => {
                  e.preventDefault();
                  handleLinkClick(item.href);
                }}
                aria-current={activeSection === item.id ? 'page' : undefined}
                className={`flex min-h-[44px] w-full items-center text-left text-sm font-medium ${
                  activeSection === item.id ? 'text-[#0E6F56]' : 'text-[#17211C]'
                }`}
              >
                {item.label}
              </a>
            ))}
            {phoneHref && (
              <div className="pt-3">
                <a
                  href={phoneHref}
                  onClick={() => setMobileOpen(false)}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md bg-[#143A2E] px-4 text-sm font-medium text-[#FAF9F6]"
                >
                  <Phone className="h-4 w-4" aria-hidden="true" />
                  Call {phone}
                </a>
              </div>
            )}
          </div>
        </nav>
      )}
    </header>
  );
}

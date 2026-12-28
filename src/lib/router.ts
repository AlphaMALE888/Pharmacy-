/**
 * Minimal History API SPA navigation hook and route parser.
 * Keeps client routing lightweight with zero full-page reloads.
 */

import { useCallback, useEffect, useState } from 'react';

export type PublicSubPage = 'home' | 'medicines' | 'pharmacist' | 'licence' | 'disclosure';

export interface ParsedRoute {
  kind: 'home' | 'pharmacy' | 'qr' | 'admin_login' | 'admin' | 'not_found';
  slug: string | null;
  subPage: PublicSubPage;
  qrCode: string | null;
}

export function parsePathname(pathname: string): ParsedRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';

  if (clean === '/') {
    return { kind: 'home', slug: null, subPage: 'home', qrCode: null };
  }
  if (clean === '/admin/login') {
    return { kind: 'admin_login', slug: null, subPage: 'home', qrCode: null };
  }
  if (clean === '/admin' || clean.startsWith('/admin/')) {
    return { kind: 'admin', slug: null, subPage: 'home', qrCode: null };
  }

  const qrMatch = clean.match(/^\/q\/([^/]+)$/);
  if (qrMatch) {
    try {
      return { kind: 'qr', slug: null, subPage: 'disclosure', qrCode: decodeURIComponent(qrMatch[1]) };
    } catch {
      return { kind: 'not_found', slug: null, subPage: 'home', qrCode: null };
    }
  }

  const pharmacyMatch = clean.match(/^\/p\/([^/]+)(?:\/(medicines|pharmacist|licence|disclosure))?$/);
  if (pharmacyMatch) {
    try {
      return {
        kind: 'pharmacy',
        slug: decodeURIComponent(pharmacyMatch[1]),
        subPage: (pharmacyMatch[2] as PublicSubPage | undefined) ?? 'home',
        qrCode: null,
      };
    } catch {
      return { kind: 'not_found', slug: null, subPage: 'home', qrCode: null };
    }
  }

  return { kind: 'not_found', slug: null, subPage: 'home', qrCode: null };
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (typeof window === 'undefined') return;
  const hashIdx = to.indexOf('#');
  const hash = hashIdx >= 0 ? to.slice(hashIdx + 1) : '';
  const pathWithSearch = hashIdx >= 0 ? to.slice(0, hashIdx) : to;

  if (options.replace) {
    window.history.replaceState({}, '', pathWithSearch + (hash ? `#${hash}` : ''));
  } else {
    window.history.pushState({}, '', pathWithSearch + (hash ? `#${hash}` : ''));
  }
  window.dispatchEvent(new PopStateEvent('popstate'));

  if (hash) {
    window.setTimeout(() => {
      document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
    }, 60);
  } else {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

export function useLocation(): { pathname: string; search: string; hash: string } {
  const read = () =>
    typeof window !== 'undefined'
      ? { pathname: window.location.pathname, search: window.location.search, hash: window.location.hash }
      : { pathname: '/', search: '', hash: '' };

  const [location, setLocation] = useState(read);

  useEffect(() => {
    const onChange = () => setLocation(read());
    window.addEventListener('popstate', onChange);
    return () => window.removeEventListener('popstate', onChange);
  }, []);

  return location;
}

export function usePathname(): string {
  return useLocation().pathname;
}

export function useNavigate() {
  return useCallback((to: string, options?: { replace?: boolean }) => {
    navigate(to, options);
  }, []);
}

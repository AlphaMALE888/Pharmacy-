import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const ROOT = process.cwd();

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(buf.subarray(0, 8).equals(sig), true, `${filePath} must be a valid PNG`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('PWA manifest and icons', () => {
  it('defines a valid web manifest opening at /admin with valid PNG icons', () => {
    const manifestPath = path.join(ROOT, 'public/manifest.webmanifest');
    assert.equal(fs.existsSync(manifestPath), true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      start_url: string;
      scope: string;
      display: string;
      theme_color: string;
      background_color: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    assert.equal(manifest.start_url, '/admin');
    assert.equal(manifest.scope, '/');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.theme_color, '#0C3B2E');
    assert.ok(manifest.icons.length >= 3);

    for (const icon of manifest.icons) {
      assert.equal(icon.type, 'image/png');
      const rel = icon.src.replace(/^\/+/, '');
      const full = path.join(ROOT, 'public', rel);
      assert.equal(fs.existsSync(full), true, `Missing icon: ${full}`);
      const [ew, eh] = icon.sizes.split('x').map(Number);
      const dims = readPngDimensions(full);
      assert.equal(dims.width, ew, `${icon.src} width mismatch`);
      assert.equal(dims.height, eh, `${icon.src} height mismatch`);
    }

    const appleIcon = path.join(ROOT, 'public/icons/apple-touch-icon.png');
    assert.equal(fs.existsSync(appleIcon), true);
    assert.deepEqual(readPngDimensions(appleIcon), { width: 180, height: 180 });
  });
});

describe('PWA service worker privacy and freshness', () => {
  it('caches only static files, excludes API/HTML/admin/auth/signed URLs, and updates immediately', () => {
    const sw = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');

    // Immediate activation & old cache cleanup
    assert.match(sw, /self\.skipWaiting\(\)/);
    assert.match(sw, /self\.clients\.claim\(\)/);
    assert.match(sw, /caches\.delete\(key\)/);
    assert.match(sw, /SKIP_WAITING/);

    // Privacy & non-caching rules
    assert.match(sw, /request\.method\s*!==\s*'GET'/);
    assert.match(sw, /url\.origin\s*!==\s*self\.location\.origin/);
    assert.match(sw, /request\.mode\s*===\s*'navigate'/);
    assert.match(sw, /text\/html/);
    assert.match(sw, /authorization/);
    assert.match(sw, /path\s*===\s*'\/sw\.js'/);
    assert.match(sw, /path\.startsWith\('\/api\/'\)/);
    assert.match(sw, /path\.startsWith\('\/admin\/'\)/);
    assert.match(sw, /\/storage\/v1\//);
    assert.match(sw, /SIGNED_URL_QUERY_RE/);
    assert.match(sw, /response\.type\s*===\s*'basic'/);
  });

  it('wires manifest, iOS meta tags, SW registration, Vercel no-cache headers, and admin Install app button', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.match(html, /rel="manifest"\s+href="\/manifest\.webmanifest"/);
    assert.match(html, /apple-mobile-web-app-capable/);
    assert.match(html, /apple-touch-icon/);
    assert.match(html, /name="theme-color"/);

    const main = fs.readFileSync(path.join(ROOT, 'src/main.tsx'), 'utf8');
    assert.match(main, /serviceWorker\s*\.register\('\/sw\.js'/);
    assert.match(main, /updateViaCache:\s*'none'/);
    assert.match(main, /controllerchange/);
    assert.match(main, /SKIP_WAITING/);

    const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')) as {
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    };
    const swRule = vercel.headers.find((h) => h.source === '/sw.js');
    assert.ok(swRule, 'vercel.json must configure headers for /sw.js');
    assert.ok(
      swRule.headers.some((h) => h.key === 'Cache-Control' && /no-store/.test(h.value)),
      '/sw.js must use no-store Cache-Control'
    );

    const shell = fs.readFileSync(path.join(ROOT, 'src/components/AdminDashboardShell.tsx'), 'utf8');
    assert.match(shell, /AdminInstallButton/);

    const btn = fs.readFileSync(path.join(ROOT, 'src/components/AdminInstallButton.tsx'), 'utf8');
    assert.match(btn, /beforeinstallprompt/);
    assert.match(btn, /Install app/);
    assert.match(btn, /Add to Home Screen/);
    assert.match(btn, /Safari/);
    assert.match(btn, /\/admin/);
  });
});

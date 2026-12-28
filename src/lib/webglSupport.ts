/**
 * Pure capability check deciding whether to mount the lazy-loaded 3D capsule
 * showcase or keep the crisp static 2D fallback illustration.
 *
 * WebGL capability detection is cached once per browser session so window
 * resizes never spam temporary WebGL contexts.
 */

export interface SceneCapabilityInput {
  viewportWidth: number;
  prefersReducedMotion: boolean;
  saveData: boolean;
  hasWebGl: boolean;
  deviceMemoryGb?: number | null;
  hardwareConcurrency?: number | null;
}

export function shouldEnable3DShowcase(input: SceneCapabilityInput): boolean {
  if (!input.hasWebGl) return false;
  if (input.prefersReducedMotion) return false;
  if (input.saveData) return false;
  // Mobile-first restraint: serve lightweight static artwork on narrow screens
  if (input.viewportWidth < 640) return false;
  if (typeof input.deviceMemoryGb === 'number' && input.deviceMemoryGb > 0 && input.deviceMemoryGb <= 2) {
    return false;
  }
  if (
    typeof input.hardwareConcurrency === 'number' &&
    input.hardwareConcurrency > 0 &&
    input.hardwareConcurrency <= 2
  ) {
    return false;
  }
  return true;
}

interface CachedWebGlProbe {
  hasWebGl: boolean;
  isSoftwareGl: boolean;
}

let cachedProbe: CachedWebGlProbe | null = null;

export function probeWebGlOnce(): CachedWebGlProbe {
  if (cachedProbe) return cachedProbe;
  if (typeof document === 'undefined') {
    return { hasWebGl: false, isSoftwareGl: true };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) {
      cachedProbe = { hasWebGl: false, isSoftwareGl: true };
      return cachedProbe;
    }
    let isSoftwareGl = false;
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const rendererName = String(gl.getParameter(param) ?? '');
      isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererName);
    } catch {
      isSoftwareGl = false;
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    cachedProbe = { hasWebGl: true, isSoftwareGl };
    return cachedProbe;
  } catch {
    cachedProbe = { hasWebGl: false, isSoftwareGl: true };
    return cachedProbe;
  }
}

export function detectWebGlSupport(): boolean {
  return probeWebGlOnce().hasWebGl;
}

export function detectBrowserSceneCapabilities(): SceneCapabilityInput {
  if (typeof window === 'undefined') {
    return {
      viewportWidth: 0,
      prefersReducedMotion: true,
      saveData: true,
      hasWebGl: false,
    };
  }

  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };

  return {
    viewportWidth: window.innerWidth,
    prefersReducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    saveData: Boolean(nav.connection?.saveData),
    hasWebGl: detectWebGlSupport(),
    deviceMemoryGb: nav.deviceMemory ?? null,
    hardwareConcurrency: nav.hardwareConcurrency ?? null,
  };
}

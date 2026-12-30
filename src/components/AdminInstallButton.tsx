import { useEffect, useState } from 'react';
import { Download, PlusSquare, Share, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const matchStandalone = window.matchMedia?.('(display-mode: standalone)').matches === true;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return matchStandalone || iosStandalone;
}

function isIosDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && window.navigator.maxTouchPoints > 1);
}

export function AdminInstallButton() {
  const [installed, setInstalled] = useState(isStandaloneMode);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showInstructions, setShowInstructions] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
      setShowInstructions(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  if (installed) return null;

  const isIos = isIosDevice();

  async function handleClick() {
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          setInstalled(true);
        }
      } finally {
        setDeferredPrompt(null);
      }
      return;
    }
    setShowInstructions(true);
  }

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#0E6F56]/35 bg-[#EEF4F1] px-3 py-2 text-xs font-medium text-[#143A2E] transition-colors hover:bg-[#DCEBE3]"
      >
        <Download className="h-3.5 w-3.5 text-[#0E6F56]" aria-hidden="true" />
        Install app
      </button>

      {showInstructions && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/45 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[#E2E0D6] bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <h2 id="pwa-install-title" className="font-display text-lg font-semibold text-[#143A2E]">
                Add to Home Screen
              </h2>
              <button
                type="button"
                aria-label="Close install instructions"
                onClick={() => setShowInstructions(false)}
                className="rounded-md p-1 text-[#606F66] hover:bg-[#F3F1EA]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {isIos ? (
              <ol className="mt-3 space-y-2.5 text-sm text-[#43524A]">
                <li className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#EEF4F1] text-xs font-semibold text-[#143A2E]">
                    1
                  </span>
                  <span>
                    Tap the{' '}
                    <span className="inline-flex items-center gap-1 font-medium text-[#17211C]">
                      <Share className="h-3.5 w-3.5 text-[#0E6F56]" aria-hidden="true" />
                      Share
                    </span>{' '}
                    button in Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#EEF4F1] text-xs font-semibold text-[#143A2E]">
                    2
                  </span>
                  <span>
                    Scroll down and tap{' '}
                    <span className="inline-flex items-center gap-1 font-medium text-[#17211C]">
                      <PlusSquare className="h-3.5 w-3.5 text-[#0E6F56]" aria-hidden="true" />
                      Add to Home Screen
                    </span>
                    .
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#EEF4F1] text-xs font-semibold text-[#143A2E]">
                    3
                  </span>
                  <span>
                    Tap <span className="font-medium text-[#17211C]">Add</span>. The app will open
                    directly at <span className="font-mono text-xs text-[#143A2E]">/admin</span>.
                  </span>
                </li>
              </ol>
            ) : (
              <p className="mt-3 text-sm leading-relaxed text-[#43524A]">
                Open your browser menu (Chrome, Edge, or Safari) and choose{' '}
                <span className="font-medium text-[#17211C]">Install app</span> or{' '}
                <span className="font-medium text-[#17211C]">Add to Home Screen</span>. The app
                opens directly at <span className="font-mono text-xs text-[#143A2E]">/admin</span>.
              </p>
            )}

            <button
              type="button"
              onClick={() => setShowInstructions(false)}
              className="mt-5 w-full rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22]"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}

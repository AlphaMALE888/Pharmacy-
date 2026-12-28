import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import type { HealthResponse } from '../types/portal';

interface SetupRequiredViewProps {
  health: HealthResponse | null;
  onRetry: () => void;
  checking: boolean;
}

interface CheckRowProps {
  label: string;
  detail: string;
  ok: boolean;
}

function CheckRow({ label, detail, ok }: CheckRowProps) {
  return (
    <div className="flex items-start justify-between gap-4 py-4 border-b border-[#E2E8F0] last:border-b-0">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[#0F172A]">{label}</p>
        <p className="mt-0.5 text-sm text-[#64748B]">{detail}</p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
        {ok ? (
          <>
            <CheckCircle2 className="h-4 w-4 text-[#166534]" aria-hidden="true" />
            <span className="text-xs font-medium text-[#166534] whitespace-nowrap">Ready</span>
          </>
        ) : (
          <>
            <AlertCircle className="h-4 w-4 text-[#92400E]" aria-hidden="true" />
            <span className="text-xs font-medium text-[#92400E] whitespace-nowrap">Action needed</span>
          </>
        )}
      </div>
    </div>
  );
}

export function SetupRequiredView({ health, onRetry, checking }: SetupRequiredViewProps) {
  const backendReady = Boolean(health?.supabase.backendConfigured);
  const clientReady = Boolean(health?.supabase.clientConfigured);
  const reachable = Boolean(health?.supabase.reachable);
  const schemaReady = Boolean(health?.supabase.schemaReady);

  return (
    <main className="mx-auto max-w-[880px] px-4 py-14 sm:px-6">
      <div className="max-w-2xl">
        <p className="text-sm font-medium text-[#0F766E]">Environment setup required</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-[#0F172A] sm:text-4xl [text-wrap:balance]">
          Connect your Supabase project to load live pharmacy records
        </h1>
        <p className="mt-4 text-base leading-relaxed text-[#475569]">
          This portal reads exclusively from your live PostgreSQL database and never substitutes
          mock data. Complete the pending configuration items below and re-check connectivity.
        </p>
      </div>

      <section
        aria-label="Configuration checklist"
        className="mt-10 rounded-xl border border-[#E2E8F0] bg-white px-6 py-2"
      >
        <CheckRow
          label="Backend database credentials"
          detail="Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in AI Studio Secrets (server-only)."
          ok={backendReady}
        />
        <CheckRow
          label="Browser client credentials"
          detail="Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in AI Studio Secrets."
          ok={clientReady}
        />
        <CheckRow
          label="Supabase reachability"
          detail={
            !backendReady
              ? 'Waiting for backend credentials before testing connection.'
              : reachable
                ? 'Server successfully connected to your Supabase project.'
                : 'Unable to reach Supabase. Confirm SUPABASE_URL matches your project URL.'
          }
          ok={reachable}
        />
        <CheckRow
          label="Public disclosure views"
          detail={
            !reachable
              ? 'Waiting for database connectivity.'
              : schemaReady
                ? 'Migrations 0001–0004 public views are accessible.'
                : 'Could not query public_pharmacy_profile. Verify migrations 0001 and 0002 succeeded.'
          }
          ok={schemaReady}
        />
      </section>

      <div className="mt-6 flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={onRetry}
          disabled={checking}
          className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-[#115E59] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
        >
          <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
          {checking ? 'Checking connection…' : 'Re-check connection'}
        </button>
        <p className="text-xs text-[#64748B]">
          SITE_URL and VITE_SITE_URL are optional during development.
        </p>
      </div>
    </main>
  );
}

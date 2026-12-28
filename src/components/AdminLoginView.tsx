import { type FormEvent, useState } from 'react';
import { ArrowLeft, Lock } from 'lucide-react';
import { useNavigate } from '../lib/router';
import { ApiError, apiRequest } from '../lib/api';
import type { AuthSessionProfile, HealthResponse } from '../types/portal';

interface AdminLoginViewProps {
  health: HealthResponse | null;
  pharmacyName?: string | null;
  onAuthenticated: (profile: AuthSessionProfile) => void;
}

export function AdminLoginView({ health, pharmacyName, onAuthenticated }: AdminLoginViewProps) {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const backendMissing = health !== null && !health.supabase.backendConfigured;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      const profile = await apiRequest<AuthSessionProfile>('/api/auth/login', {
        method: 'POST',
        body: { email: trimmedEmail, password },
      });

      setPassword('');
      onAuthenticated(profile);
      navigate('/admin', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Sign-in failed. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen flex-col justify-between bg-[#FAF9F6] px-4 py-8 text-[#17211C] sm:px-6">
      <div className="mx-auto w-full max-w-[440px]">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex min-h-[40px] items-center gap-2 text-sm font-medium text-[#43524A] transition-colors hover:text-[#143A2E]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to home
        </button>

        <section className="editorial-shadow mt-8 rounded-xl border border-[#E2E0D6] bg-[#FFFFFF] p-7 sm:p-8">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EEF4F1] text-[#143A2E]">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>

          <h1 className="mt-5 font-display text-3xl font-medium tracking-[-0.02em] text-[#143A2E]">
            Staff sign in
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#43524A]">
            Sign in with your approved pharmacy staff or owner account.
          </p>

          {backendMissing && (
            <div className="mt-5 rounded-md border border-[#E7D4A8] bg-[#FBF6EA] px-4 py-3 text-xs leading-relaxed text-[#7A4E0B]">
              Backend database credentials are missing. Sign-in is unavailable until configured.
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mt-5 rounded-md border border-[#E5C5C0] bg-[#FAF1F0] px-4 py-3 text-sm text-[#7A231B]"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-sm font-medium text-[#17211C]">
                Email address
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="name@pharmacy.in"
                className="mt-1.5 min-h-[44px] w-full rounded-md border border-[#CCC6B8] bg-[#FFFFFF] px-3.5 py-2.5 text-sm text-[#17211C] placeholder:text-[#606F66] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/15"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-sm font-medium text-[#17211C]">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                placeholder="Enter your password"
                className="mt-1.5 min-h-[44px] w-full rounded-md border border-[#CCC6B8] bg-[#FFFFFF] px-3.5 py-2.5 text-sm text-[#17211C] placeholder:text-[#606F66] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/15"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 min-h-[44px] w-full rounded-md bg-[#143A2E] px-4 py-2.5 text-sm font-medium text-[#FAF9F6] transition-colors duration-150 hover:bg-[#0E2B22] disabled:opacity-60"
            >
              {submitting ? 'Signing in…' : 'Sign in'}
            </button>
          </form>

          <p className="mt-6 border-t border-[#E2E0D6] pt-5 text-xs leading-relaxed text-[#606F66]">
            Accounts are created by the pharmacy owner or administrator.
          </p>
        </section>
      </div>

      <p className="mx-auto mt-8 text-center text-xs text-[#606F66]">
        {pharmacyName ? `${pharmacyName} · Staff sign in` : 'Protected staff area'}
      </p>
    </main>
  );
}

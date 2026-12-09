import { useState } from 'react';
import { Activity, Check, ChevronLeft, Circle, CircleAlert, Info, X } from 'lucide-react';
import { supabaseBrowser } from '@/api/appClient';

const minimumPasswordLength = 8;
const passwordMismatch = 'Passwords do not match.';

function PasswordRequirement({ id, met, children }) {
  return (
    <p id={id} aria-live="polite" className={`mt-2 flex items-center gap-2 text-xs motion-safe:transition-colors ${met ? 'text-green-700' : 'text-neutral-600'}`}>
      <span className="relative grid h-4 w-4 shrink-0 place-items-center" aria-hidden="true">
        <Circle className={`h-3 w-3 motion-safe:transition-all motion-safe:duration-200 ${met ? 'scale-50 opacity-0' : 'scale-100 opacity-100'}`} />
        <Check className={`absolute h-4 w-4 motion-safe:transition-all motion-safe:duration-200 ${met ? 'scale-100 opacity-100' : 'scale-50 opacity-0'}`} />
      </span>
      <span><span className="sr-only">{met ? 'Met. ' : 'Required. '}</span>{children}</span>
    </p>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z" />
    </svg>
  );
}

function destinationUrl() {
  const next = new URLSearchParams(window.location.search).get('next') || '/dashboard';
  const target = new URL(next, window.location.origin);
  return target.origin === window.location.origin && target.pathname !== '/login' ? target.href : `${window.location.origin}/dashboard`;
}

const inputClass =
  'mt-1.5 block w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:outline-none focus:ring-1 focus:ring-neutral-900';

export default function Login() {
  const [mode, setMode] = useState('sign-in');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const signingIn = mode === 'sign-in';
  const fieldClass = signingIn
    ? inputClass
    : `mt-2 block h-9 w-full rounded-md border border-stone-400 bg-transparent px-3 text-sm text-neutral-900 placeholder:text-stone-500 focus:border-neutral-900 focus:outline-none focus:ring-1 focus:ring-neutral-900`;

  function switchMode() {
    setMode(signingIn ? 'sign-up' : 'sign-in');
    setNewPassword('');
    setConfirmation('');
    setError('');
    setStatus('');
  }

  function updatePassword(setValue, value) {
    setValue(value);
    if (error === passwordMismatch) setError('');
  }

  async function run(action) {
    setError('');
    setStatus('');
    setPending(true);
    try {
      await action();
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const credentials = { email: String(values.get('email')), password: String(values.get('password')) };
    if (!signingIn && credentials.password !== values.get('confirmPassword')) {
      setStatus('');
      setError(passwordMismatch);
      return;
    }
    return run(async () => {
      const auth = supabaseBrowser().auth;
      const destination = destinationUrl();
      const result = signingIn
        ? await auth.signInWithPassword(credentials)
        : await auth.signUp({ ...credentials, options: { emailRedirectTo: destination } });
      if (result.error) throw result.error;
      if (result.data.session) window.location.assign(destination);
      else setStatus('Check your email to confirm your account.');
    });
  }

  function google() {
    setError('');
    setStatus('Google sign-in is on hold for testing.');
  }

  function forgotPassword() {
    const email = document.querySelector('input[name="email"]')?.value;
    if (!email) {
      setError('Enter your email first, then choose "Forgot password?".');
      return;
    }
    return run(async () => {
      const { error: resetError } = await supabaseBrowser().auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/login`,
      });
      if (resetError) throw resetError;
      setStatus('Check your email for a password reset link.');
    });
  }

  return (
    <main className={`grid min-h-screen place-items-center bg-[#f8f7f5] p-4 sm:p-6 ${signingIn ? '' : 'bg-[repeating-linear-gradient(78deg,transparent_0px,rgba(120,108,90,0.035)_1px,transparent_3px)]'}`}>
      {(error || status) && (
        <div className={`fixed inset-x-4 top-4 z-50 mx-auto flex max-w-md items-start gap-3 rounded-lg border bg-white p-4 text-sm shadow-lg motion-safe:animate-in motion-safe:slide-in-from-top-3 motion-safe:fade-in ${error ? 'border-red-200 text-red-800' : 'border-neutral-200 text-neutral-800'}`}>
          {error ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
          <p className="min-w-0 flex-1 break-words" role={error ? 'alert' : 'status'}>{error || status}</p>
          <button type="button" aria-label="Dismiss notification"
            className="shrink-0 rounded p-1 hover:bg-neutral-100"
            onClick={() => {
              setError('');
              setStatus('');
            }}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
      <div className={`w-full max-w-[424px] rounded-lg border border-neutral-200 p-6 shadow-[0_10px_40px_rgba(0,0,0,0.08)] sm:p-8 ${signingIn ? 'bg-[#fcfcfc]' : 'bg-[#fafafa]'}`}>
        {signingIn ? (
          <div className="mx-auto mb-5 grid h-20 w-20 place-items-center rounded-xl bg-[#232b52]">
            <Activity className="h-11 w-11 text-white" strokeWidth={1.75} />
          </div>
        ) : (
          <button type="button" onClick={switchMode} disabled={pending}
            className="mb-6 inline-flex items-center gap-2 text-sm text-neutral-600 hover:text-neutral-900 disabled:opacity-60">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Back to sign in
          </button>
        )}
        <h1 className={`text-center text-2xl font-bold tracking-tight text-neutral-950 ${signingIn ? '' : 'mb-6'}`}>
          {signingIn ? 'Welcome to Implemnt' : 'Create your account'}
        </h1>
        {signingIn && (
          <>
            <p className="mb-6 mt-1 text-center text-sm text-neutral-600">
              Sign in to continue
            </p>

            <button
              type="button"
              onClick={google}
              disabled={pending}
              className="flex w-full items-center justify-center gap-2 rounded-md border border-neutral-300 bg-white py-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50 disabled:opacity-60"
            >
              <GoogleIcon /> Continue with Google
            </button>

            <div className="my-4 flex items-center gap-4 text-sm text-neutral-500">
              <span className="h-px flex-1 bg-neutral-300" /> or <span className="h-px flex-1 bg-neutral-300" />
            </div>
          </>
        )}

        <form key={mode} onSubmit={submit} className="space-y-4">
          <label className="block text-sm font-medium text-neutral-900">
            Email
            <input className={fieldClass} name="email" type="email" placeholder="you@example.com"
              autoComplete="email" required />
          </label>
          <div>
            <div className="flex items-center justify-between text-sm">
              <label htmlFor="password" className="font-medium text-neutral-900">Password</label>
              {signingIn && (
                <button type="button" onClick={forgotPassword} className="text-neutral-600 hover:text-neutral-900">
                  Forgot password?
                </button>
              )}
            </div>
            <input id="password" className={fieldClass} name="password" type="password"
              placeholder={signingIn ? '••••••••' : `Min. ${minimumPasswordLength} characters`}
              minLength={signingIn ? undefined : minimumPasswordLength} required
              aria-describedby={signingIn ? undefined : 'password-length'}
              onChange={signingIn ? undefined : (event) => updatePassword(setNewPassword, event.target.value)}
              autoComplete={signingIn ? 'current-password' : 'new-password'} />
            {!signingIn && (
              <PasswordRequirement id="password-length" met={newPassword.length >= minimumPasswordLength}>
                At least {minimumPasswordLength} characters
              </PasswordRequirement>
            )}
          </div>
          {!signingIn && (
            <div>
              <label htmlFor="confirm-password" className="block text-sm font-medium text-neutral-900">
                Confirm password
              </label>
              <input id="confirm-password" className={fieldClass} name="confirmPassword" type="password"
                placeholder="Re-enter password" autoComplete="new-password" required
                aria-describedby="password-match" aria-invalid={error === passwordMismatch || undefined}
                onChange={(event) => updatePassword(setConfirmation, event.target.value)} />
              <PasswordRequirement id="password-match" met={confirmation !== '' && confirmation === newPassword}>
                Both passwords must match
              </PasswordRequirement>
            </div>
          )}
          <button
            className="w-full rounded-md bg-neutral-950 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60"
            disabled={pending}
          >
            {pending ? 'Please wait…' : signingIn ? 'Sign in' : 'Create account'}
          </button>
        </form>

        {signingIn && (
          <p className="mt-5 text-center text-sm text-neutral-600">
            New here?{' '}
            <button
              type="button"
              className="text-indigo-700 underline"
              onClick={switchMode}
              disabled={pending}
            >
              Create an account
            </button>
          </p>
        )}
      </div>
    </main>
  );
}

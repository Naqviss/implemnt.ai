import { useState } from 'react';
import { supabaseBrowser } from '@/api/appClient';

export default function Login() {
  const [mode, setMode] = useState('sign-in');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const credentials = { email: String(values.get('email')), password: String(values.get('password')) };
    setError('');
    setStatus('');
    setPending(true);
    try {
      const auth = supabaseBrowser().auth;
      const next = new URLSearchParams(window.location.search).get('next') || '/dashboard';
      const target = new URL(next, window.location.origin);
      const destination = target.origin === window.location.origin && target.pathname !== '/login' ? target.href : '/dashboard';
      const result = mode === 'sign-in'
        ? await auth.signInWithPassword(credentials)
        : await auth.signUp({
          ...credentials,
          options: { emailRedirectTo: new URL(destination, window.location.origin).href },
        });
      if (result.error) throw result.error;
      if (result.data.session) window.location.assign(destination);
      else setStatus('Check your email to confirm your account.');
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="min-h-screen grid place-items-center bg-slate-50 p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl border bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold">{mode === 'sign-in' ? 'Sign in to Implemnt' : 'Create an account'}</h1>
        <label className="block text-sm">Email
          <input className="mt-1 block w-full rounded border p-2" name="email" type="email" autoComplete="email" required />
        </label>
        <label className="block text-sm">Password
          <input className="mt-1 block w-full rounded border p-2" name="password" type="password" required
            autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'} />
        </label>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {status && <p role="status" className="text-sm text-slate-700">{status}</p>}
        <button className="w-full rounded bg-indigo-600 p-2 text-white disabled:opacity-60" disabled={pending}>
          {pending ? 'Please wait…' : mode === 'sign-in' ? 'Sign in' : 'Create account'}
        </button>
        <button type="button" className="text-sm text-indigo-700" onClick={() => {
          setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in');
          setError('');
          setStatus('');
        }}>
          {mode === 'sign-in' ? 'Create an account' : 'Back to sign in'}
        </button>
      </form>
    </main>
  );
}

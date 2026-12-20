import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import Head from 'next/head';
import BrandMark from '@/components/ui/BrandMark';
import { APP_NAME, pageTitle } from '@/lib/brand';
import Link from 'next/link';

export default function Login() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [canRegister, setCanRegister] = useState(false);
  // Set after a 429: the time sign-in opens again, so the button waits too.
  const [lockedUntil, setLockedUntil] = useState(0);

  useEffect(() => {
    fetch('/api/auth/status')
      .then((res) => res.json())
      .then((data) => setCanRegister(!!data.allowRegistration))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!lockedUntil) return undefined;
    const wait = lockedUntil - Date.now();
    if (wait <= 0) {
      setLockedUntil(0);
      return undefined;
    }
    const timer = setTimeout(() => {
      setLockedUntil(0);
      setError('');
    }, wait);
    return () => clearTimeout(timer);
  }, [lockedUntil]);

  const locked = lockedUntil > 0;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(email, password);
    } catch (err) {
      setError(err.message);
      if (err.status === 429 && err.retryAfter) setLockedUntil(Date.now() + err.retryAfter * 1000);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Head>
        <title>{pageTitle('Login')}</title>
      </Head>
      <div className="auth-page">
        <div className="auth-card">
          <div className="auth-logo sp-kicker"><BrandMark size={22} />Sign in</div>
          <h1>{APP_NAME}</h1>
          <p className="auth-subtitle">Sign in to your analytics dashboard</p>
          <form onSubmit={handleSubmit}>
            {error && <div className="auth-error" role="alert">{error}</div>}
            <div className="form-group">
              <label htmlFor="email">Email</label>
              <input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Your password"
                required
              />
            </div>
            <button type="submit" className="btn btn-primary btn-full" disabled={loading || locked}>
              {loading ? 'Signing in...' : locked ? 'Locked for now' : 'Sign in'}
            </button>
          </form>
          {canRegister && (
            <p className="auth-footer" style={{ marginTop: 16, textAlign: 'center', fontSize: 13 }}>
              No account? <Link href="/register">Create one</Link>
            </p>
          )}
        </div>
      </div>
    </>
  );
}

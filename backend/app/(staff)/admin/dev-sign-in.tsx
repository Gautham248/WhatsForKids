'use client';
// Dev and ci only (plan 2.7): posts an allowlisted email to /api/auth/dev. The layout renders this only when the
// server has the dev sign-in switched on; the route refuses it everywhere else in any case.

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export const DevSignIn = () => {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const res = await fetch('/api/auth/dev', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
    if (res.ok) router.refresh();
    else setError(res.status === 403 ? 'That email is not on the staff allowlist.' : 'Sign-in failed.');
  };
  return (
    <form className="card row" onSubmit={submit}>
      <span className="badge warn">Dev only</span>
      <input type="email" required placeholder="Allowlisted email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <button className="btn primary" type="submit">
        Sign in
      </button>
      {error && <span className="error">{error}</span>}
    </form>
  );
};

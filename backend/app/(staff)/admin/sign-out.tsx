'use client';
// Posts to /api/auth/signout (POST only, plan 2.2), then reloads the page so the layout shows the sign-in screen.

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export const SignOut = () => {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const signOut = async () => {
    setBusy(true);
    setError('');
    const res = await fetch('/api/auth/signout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
    setBusy(false);
    if (res?.ok) router.refresh();
    else setError('Sign-out failed; try again.');
  };
  return (
    <>
      <button className="btn sm" type="button" onClick={signOut} disabled={busy}>
        Sign out
      </button>
      {error && <span className="error small">{error}</span>}
    </>
  );
};

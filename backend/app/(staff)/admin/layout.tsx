// The admin shell (ported from apps/demo/app/admin/layout.tsx). Without a staff session it shows a sign-in notice
// and, in dev and ci with WFK_DEV_SIGNIN=1, the dev sign-in form (plan 2.7); Google sign-in arrives in T04. Only the
// screens that exist are in the tabs; the others land in T06 to T10.

import Link from 'next/link';
import type { ReactNode } from 'react';
import { getRuntime } from '@/src/runtime';
import { DevSignIn } from './dev-sign-in';
import { SignOut } from './sign-out';
import { pageStaff } from './staff';

export const dynamic = 'force-dynamic';

const TABS: readonly [href: string, label: string][] = [['/admin', 'Pipeline']];
const DEV_ENVS: ReadonlySet<string> = new Set(['dev', 'ci']);

const AdminLayout = async ({ children }: { children: ReactNode }) => {
  const staff = await pageStaff();
  if (!staff) {
    const { config } = getRuntime();
    return (
      <div className="narrow">
        <h1>Staff sign-in</h1>
        <p>Sign in to continue. This area is for the curation team only.</p>
        {config.devSignIn && DEV_ENVS.has(config.env) ? <DevSignIn /> : <p className="small muted">Google sign-in is not set up yet.</p>}
      </div>
    );
  }
  return (
    <div className="wrap">
      <div className="subnav">
        {TABS.map(([href, label]) => (
          <Link key={href} href={href} className="btn sm primary">
            {label}
          </Link>
        ))}
        <span className="spacer" />
        <span className="muted small">
          {staff.email} · {staff.role}
        </span>
        <SignOut />
      </div>
      {children}
    </div>
  );
};
export default AdminLayout;

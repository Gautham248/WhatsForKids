// Root layout for the staff pages (plans/m2-plan.md 3.1, M2-T05). Route groups each have their own root layout, so
// the parent pages (T12) get theirs in (parent)/ with their own styles.

import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './staff.css';

export const metadata: Metadata = { title: "What's for Kids: staff", robots: { index: false, follow: false } };

const StaffRoot = ({ children }: { children: ReactNode }) => (
  <html lang="en-IN">
    <body>{children}</body>
  </html>
);
export default StaffRoot;

// The signed-in staff member for a page (plan 2.3: pages check only to choose what to show; every write goes through
// an API route that calls requireStaff). Reading it also records the visit for the idle timeout, as an API call does.

import { cookies } from 'next/headers';
import { staffForToken, type Staff } from '@/src/auth/require-staff';
import { STAFF_COOKIE, staffTokenOf } from '@/src/auth/staff-session';
import { getRuntime } from '@/src/runtime';

export const pageStaff = async (): Promise<Staff | null> => {
  const token = staffTokenOf((await cookies()).get(STAFF_COOKIE)?.value);
  return token === null ? null : staffForToken(getRuntime().db, token);
};

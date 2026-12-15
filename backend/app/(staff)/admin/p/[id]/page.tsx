// The product editor (plans/m2-plan.md 3.1, task M2-T06a), ported from apps/demo/app/admin/p/[id]/page.tsx. The layout
// has already checked the session; this page reads, and every write goes through an API route that calls requireStaff.
// The gate view is the rows of publish_gate() only. Profile drafts and reason lines (T06b) carry their claim warning.

import { notFound } from 'next/navigation';
import { z } from 'zod';
import { loadCopy } from '@/src/admin/copy';
import { loadEditor } from '@/src/admin/product';
import { getRuntime } from '@/src/runtime';
import { pageStaff } from '../../staff';
import { ProductEditor } from './product-editor';

export const dynamic = 'force-dynamic';

const EditorPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const staff = await pageStaff();
  if (!staff) return null;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const { db } = getRuntime();
  const data = await loadEditor(db, id.data);
  if (!data) notFound();
  return <ProductEditor data={data} copy={await loadCopy(db, id.data)} role={staff.role} />;
};
export default EditorPage;

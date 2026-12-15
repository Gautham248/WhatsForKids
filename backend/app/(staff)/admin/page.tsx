// The pipeline board (plans/m2-plan.md 3.1, M2-T05), ported from apps/demo/app/admin/page.tsx. The layout has
// already checked the session; this page only reads. Stage moves post to /api/admin/stages.

import { loadPipeline } from '@/src/admin/pipeline';
import { getRuntime } from '@/src/runtime';
import { PipelineBoard } from './pipeline-board';
import { pageStaff } from './staff';

export const dynamic = 'force-dynamic';

const PipelinePage = async () => {
  const staff = await pageStaff();
  if (!staff) return null;
  const rows = await loadPipeline(getRuntime().db);
  return <PipelineBoard rows={rows} role={staff.role} />;
};
export default PipelinePage;

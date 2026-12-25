import { Suspense } from 'react';
import { CourseWorkspaceClient } from './course-workspace-client';

export const metadata = { title: 'Course — VoxClone' };

export default function CourseWorkspacePage() {
  return (
    <Suspense fallback={null}>
      <CourseWorkspaceClient />
    </Suspense>
  );
}

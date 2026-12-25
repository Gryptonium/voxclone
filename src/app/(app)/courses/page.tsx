import { Suspense } from 'react';
import { CourseDashboardClient } from './course-dashboard-client';

export const metadata = { title: 'Courses — VoxClone' };

export default function CoursesPage() {
  return (
    <Suspense fallback={null}>
      <CourseDashboardClient />
    </Suspense>
  );
}

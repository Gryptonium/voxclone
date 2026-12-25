import { Suspense } from 'react';
import { QualityLabClient } from './quality-lab-client';

export const metadata = { title: 'Quality Lab — VoxClone' };

export default function QualityLabPage() {
  return (
    <Suspense fallback={null}>
      <QualityLabClient />
    </Suspense>
  );
}

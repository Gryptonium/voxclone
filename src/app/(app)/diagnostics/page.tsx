import { Suspense } from 'react';
import { DiagnosticsClient } from './diagnostics-client';

export const metadata = { title: 'Diagnostics — VoxClone' };

export default function DiagnosticsPage() {
  return (
    <Suspense fallback={null}>
      <DiagnosticsClient />
    </Suspense>
  );
}

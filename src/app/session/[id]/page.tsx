import { Suspense } from 'react';
import CandidateWorkspace from '@/components/CandidateWorkspace';

export default function CandidateSessionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-3xl rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Loading verification session...
        </div>
      }
    >
      <CandidateWorkspace params={params} />
    </Suspense>
  );
}

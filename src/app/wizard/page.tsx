'use client';

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { PhotoWizardView } from '@/components/PhotoWizardView';

function WizardQueryHost() {
  const searchParams = useSearchParams();
  const bookingId = searchParams.get('booking') || '';
  const stage = searchParams.get('stage') === 'after' ? 'after' : 'before';
  return <PhotoWizardView bookingId={bookingId} stage={stage} />;
}

export default function StaticWizardPage() {
  return (
    <Suspense
      fallback={
        <div className="wizard-wrap card" style={{ textAlign: 'center', padding: 48 }}>
          Loading photo walkthrough...
        </div>
      }
    >
      <WizardQueryHost />
    </Suspense>
  );
}

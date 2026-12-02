'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import { PhotoWizardView } from '@/components/PhotoWizardView';

export default function DynamicWizardPage() {
  const params = useParams<{ id: string; stage: string }>();
  const bookingId = params?.id ?? '';
  const stage = params?.stage === 'after' ? 'after' : 'before';
  return <PhotoWizardView bookingId={bookingId} stage={stage} />;
}

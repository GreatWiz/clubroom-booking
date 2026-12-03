'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  AlertTriangle,
  KeyRound,
  Upload,
} from 'lucide-react';
import type { Booking, InspectionPhoto, PhotoCheckpoint } from '@/lib/types';
import { compressImageFile } from '@/lib/client/image-compress';
import { apiFetch, resolvePhotoSrc } from '@/lib/client/api';
import { useTexts } from '@/components/TextsContext';

export function PhotoWizardView({
  bookingId,
  stage,
}: {
  bookingId: string;
  stage: 'before' | 'after';
}) {
  const { t } = useTexts();
  const [booking, setBooking] = useState<Booking | null>(null);
  const [checkpoints, setCheckpoints] = useState<PhotoCheckpoint[]>([]);
  const [photos, setPhotos] = useState<InspectionPhoto[]>([]);
  const [stepIdx, setStepIdx] = useState(0);
  const [finished, setFinished] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [showNote, setShowNote] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [cacheBust, setCacheBust] = useState(0);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const loadWizard = useCallback(
    async (preserveStep = false) => {
      try {
        const res = await apiFetch(`/api/bookings/${bookingId}/photos?stage=${stage}`, {
          cache: 'no-store',
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error || 'לא ניתן לטעון את אשף הצילומים. אנא התחברו תחילה.');
          return;
        }
        setBooking(data.booking);
        setCheckpoints(data.checkpoints || []);
        setPhotos(data.photos || []);

        if (!preserveStep && Array.isArray(data.checkpoints) && data.checkpoints.length > 0) {
          const uploadedIds = new Set(
            (data.photos || [])
              .filter((p: InspectionPhoto) => p.stage === stage)
              .map((p: InspectionPhoto) => p.checkpoint_id)
          );
          const firstMissing = data.checkpoints.findIndex(
            (c: PhotoCheckpoint) => !uploadedIds.has(c.checkpoint_id)
          );
          setStepIdx(firstMissing === -1 ? data.checkpoints.length - 1 : firstMissing);
        }
      } catch {
        setError('שגיאת תקשורת בטעינת האשף.');
      } finally {
        setLoading(false);
      }
    },
    [bookingId, stage]
  );

  useEffect(() => {
    if (!bookingId) return;
    const id = setTimeout(() => {
      void loadWizard(false);
    }, 0);
    return () => clearTimeout(id);
  }, [bookingId, loadWizard]);

  const currentCheckpoint = checkpoints[stepIdx];

  const currentPhoto = useMemo(() => {
    if (!currentCheckpoint) return undefined;
    return photos.find(
      (p) => p.stage === stage && p.checkpoint_id === currentCheckpoint.checkpoint_id
    );
  }, [photos, stage, currentCheckpoint]);

  const matchingBeforePhoto = useMemo(() => {
    if (stage !== 'after' || !currentCheckpoint) return undefined;
    return photos.find(
      (p) => p.stage === 'before' && p.checkpoint_id === currentCheckpoint.checkpoint_id
    );
  }, [photos, stage, currentCheckpoint]);

  const completedCount = useMemo(() => {
    const doneIds = new Set(photos.filter((p) => p.stage === stage).map((p) => p.checkpoint_id));
    return checkpoints.filter((c) => doneIds.has(c.checkpoint_id)).length;
  }, [checkpoints, photos, stage]);

  async function handleFileSelected(file: File | undefined) {
    if (!file || !currentCheckpoint) return;
    setUploading(true);
    setError('');
    try {
      const compressed = await compressImageFile(file);
      const fd = new FormData();
      fd.append('file', compressed);
      fd.append('checkpoint_id', currentCheckpoint.checkpoint_id);
      fd.append('stage', stage);
      fd.append('resident_note', noteText);

      const res = await apiFetch(`/api/bookings/${bookingId}/photos`, {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'העלאת התמונה נכשלה. נסו שוב.');
        return;
      }
      setCacheBust(Date.now());
      await loadWizard(true);
    } catch {
      setError('ההעלאה נכשלה — בדקו קליטה ונסו לצלם שוב.');
    } finally {
      setUploading(false);
      if (cameraInputRef.current) cameraInputRef.current.value = '';
      if (galleryInputRef.current) galleryInputRef.current.value = '';
    }
  }

  function goToStep(nextIdx: number) {
    const nextCp = checkpoints[nextIdx];
    const nextPhoto = nextCp
      ? photos.find((p) => p.stage === stage && p.checkpoint_id === nextCp.checkpoint_id)
      : undefined;
    setStepIdx(nextIdx);
    setNoteText(nextPhoto?.resident_note || '');
    setShowNote(Boolean(nextPhoto?.resident_note));
  }

  function handleNext() {
    if (stepIdx < checkpoints.length - 1) {
      goToStep(stepIdx + 1);
    } else {
      setFinished(true);
    }
  }

  if (loading) {
    return (
      <div className="wizard-wrap card" style={{ textAlign: 'center', padding: 48 }}>
        {t('app.loading')}
      </div>
    );
  }

  if (error && !booking) {
    return (
      <div className="wizard-wrap card stack-md" style={{ textAlign: 'center' }}>
        <div className="alert alert-error">{error}</div>
        <div className="row" style={{ justifyContent: 'center' }}>
          <Link href="/login" className="btn btn-primary">
            {t('nav.login')}
          </Link>
          <Link href="/bookings" className="btn btn-secondary">
            {t('wizard.backToBookings')}
          </Link>
        </div>
      </div>
    );
  }

  if (checkpoints.length === 0) {
    return (
      <div className="wizard-wrap card stack-md" style={{ textAlign: 'center' }}>
        <Link href="/bookings" className="btn btn-primary">
          {t('wizard.backToBookings')}
        </Link>
      </div>
    );
  }

  const progressPct = finished
    ? 100
    : Math.round(((stepIdx + (currentPhoto ? 1 : 0.2)) / checkpoints.length) * 100);

  return (
    <div className="wizard-wrap stack-md">
      <div className="row-between">
        <Link href="/bookings" className="btn btn-ghost btn-sm">
          <ChevronRight size={16} /> {t('wizard.exit')}
        </Link>
        <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink-muted)' }}>
          {stage === 'before' ? t('wizard.beforeTitle') : t('wizard.afterTitle')}
        </div>
        <span className="badge badge-neutral">
          {t('wizard.doneCounter', { done: completedCount, total: checkpoints.length })}
        </span>
      </div>

      <div className="progress-track" aria-label="התקדמות">
        <div className="progress-fill" style={{ width: `${Math.min(100, progressPct)}%` }} />
      </div>

      {finished ? (
        <div className="card stack-md" style={{ textAlign: 'center', padding: '32px 22px' }}>
          <div style={{ display: 'flex', justifyContent: 'center', color: 'var(--success)' }}>
            <CheckCircle2 size={54} />
          </div>
          <div>
            <h1 className="page-title" style={{ fontSize: 24 }}>
              {stage === 'before' ? t('wizard.completeBeforeTitle') : t('wizard.completeAfterTitle')}
            </h1>
            <p className="page-subtitle">
              {stage === 'before'
                ? t('wizard.completeBeforeSub', { count: completedCount })
                : t('wizard.completeAfterSub', { count: completedCount })}
            </p>
          </div>

          {stage === 'before' &&
            booking?.nuki_auth_type === 'keypad_pin' &&
            booking.nuki_access_code && (
              <div className="access-pass" style={{ textAlign: 'right' }}>
                <div>
                  <div className="access-pass-label">{t('bookings.nukiPinLabel')}</div>
                  <div className="access-pass-code ltr">{booking.nuki_access_code}</div>
                </div>
                <KeyRound size={26} />
              </div>
            )}

          <div className="stack-sm">
            <Link href="/bookings" className="btn btn-primary btn-lg btn-full">
              {t('wizard.backToBookings')}
            </Link>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setFinished(false);
                goToStep(0);
              }}
            >
              {t('wizard.reviewPhotos')}
            </button>
          </div>
        </div>
      ) : (
        currentCheckpoint && (
          <div className="card stack-md">
            <div>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: stage === 'before' ? 'var(--primary)' : 'var(--accent)',
                }}
              >
                {t('wizard.stepOf', { current: stepIdx + 1, total: checkpoints.length })}
                {currentCheckpoint.required ? '' : t('wizard.optionalTag')}
              </div>
              <h1 className="page-title" style={{ fontSize: 23, marginTop: 4 }}>
                {currentCheckpoint.label}
              </h1>
              {currentCheckpoint.instructions && (
                <p className="page-subtitle">{currentCheckpoint.instructions}</p>
              )}
            </div>

            {error && <div className="alert alert-error">{error}</div>}

            {stage === 'after' && matchingBeforePhoto && (
              <div className="card-subtle stack-sm">
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-muted)' }}>
                  {t('wizard.matchBeforeLabel')}
                </div>
                <div className="photo-frame" style={{ aspectRatio: '16 / 9' }}>
                  <img
                    src={resolvePhotoSrc(matchingBeforePhoto.photo_id)}
                    alt={currentCheckpoint.label}
                  />
                </div>
              </div>
            )}

            {stage === 'before' && currentCheckpoint.example_photo_url && (
              <div className="card-subtle stack-sm">
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-muted)' }}>
                  {t('wizard.exampleLabel')}
                </div>
                <div className="photo-frame" style={{ aspectRatio: '16 / 9' }}>
                  <img
                    src={currentCheckpoint.example_photo_url}
                    alt={currentCheckpoint.label}
                  />
                </div>
              </div>
            )}

            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              style={{ display: 'none' }}
              onChange={(e) => handleFileSelected(e.target.files?.[0])}
            />
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => handleFileSelected(e.target.files?.[0])}
            />

            {currentPhoto ? (
              <div className="stack-sm">
                <div className="photo-frame">
                  <img
                    src={resolvePhotoSrc(currentPhoto.photo_id, cacheBust)}
                    alt={currentCheckpoint.label}
                  />
                </div>
                <div className="row-between">
                  <span className="badge badge-complete">
                    <CheckCircle2 size={13} /> {t('wizard.savedBadge')}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={uploading}
                    onClick={() => cameraInputRef.current?.click()}
                  >
                    <RotateCcw size={14} /> {uploading ? t('wizard.uploading') : t('wizard.retake')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="stack-sm">
                <button
                  type="button"
                  className="capture-zone"
                  disabled={uploading}
                  onClick={() => cameraInputRef.current?.click()}
                >
                  <Camera size={38} color="var(--primary)" />
                  <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--primary)' }}>
                    {uploading
                      ? t('wizard.uploading')
                      : t('wizard.tapToPhoto', { spot: currentCheckpoint.label })}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                    {t('wizard.cameraHint')}
                  </div>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-full"
                  disabled={uploading}
                  onClick={() => galleryInputRef.current?.click()}
                >
                  <Upload size={14} /> {t('wizard.fromGallery')}
                </button>
              </div>
            )}

            <div>
              {!showNote ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowNote(true)}
                >
                  <AlertTriangle size={14} />{' '}
                  {stage === 'before' ? t('wizard.addNoteBefore') : t('wizard.addNoteAfter')}
                </button>
              ) : (
                <div className="field">
                  <textarea
                    id="resident-note"
                    rows={2}
                    className="textarea"
                    placeholder={t('wizard.notePlaceholder')}
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                  />
                </div>
              )}
            </div>

            <div className="row-between" style={{ paddingTop: 8, borderTop: '1px solid var(--border)' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={stepIdx === 0 || uploading}
                onClick={() => goToStep(Math.max(0, stepIdx - 1))}
              >
                <ChevronRight size={16} /> {t('wizard.back')}
              </button>

              <button
                type="button"
                className="btn btn-primary btn-lg"
                disabled={uploading || (currentCheckpoint.required && !currentPhoto)}
                onClick={handleNext}
              >
                {stepIdx === checkpoints.length - 1
                  ? stage === 'before'
                    ? t('wizard.finishBefore')
                    : t('wizard.finishAfter')
                  : t('wizard.next')}
                <ChevronLeft size={17} />
              </button>
            </div>
          </div>
        )
      )}
    </div>
  );
}

'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Mail, ArrowLeft, KeyRound, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '@/lib/client/api';
import { useTexts } from '@/components/TextsContext';

export default function LoginPage() {
  const router = useRouter();
  const { t } = useTexts();
  const [step, setStep] = useState<'identifier' | 'otp'>('identifier');
  const [identifier, setIdentifier] = useState('');
  const [challengeToken, setChallengeToken] = useState('');
  const [maskedDest, setMaskedDest] = useState('');
  const [demoCode, setDemoCode] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [demoMode, setDemoMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch('/api/auth/me')
      .then((r) => r.json())
      .then((d) => {
        setDemoMode(Boolean(d.demoMode));
        if (d.authenticated) router.replace('/');
      })
      .catch(() => {});
  }, [router]);

  async function handleRequestOtp(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch('/api/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'לא ניתן לשלוח קוד אימות.');
        return;
      }
      if (!data.challengeToken) {
        setError(data.message || '');
        return;
      }
      setChallengeToken(data.challengeToken);
      setMaskedDest(data.maskedDestination || identifier);
      setDemoCode(data.demoCode || null);
      setStep('otp');
    } catch {
      setError('שגיאת תקשורת. אנא נסו שוב.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken, code: code.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'קוד שגוי.');
        return;
      }
      router.push('/');
      router.refresh();
    } catch {
      setError('שגיאת תקשורת. אנא נסו שוב.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 420, margin: '26px auto 0' }}>
      <div className="card stack-md">
        <div>
          <h1 className="page-title" style={{ fontSize: 24 }}>
            {step === 'identifier' ? t('login.title') : t('login.otpTitle')}
          </h1>
          <p className="page-subtitle">
            {step === 'identifier'
              ? t('login.subtitle')
              : t('login.otpSubtitle', { dest: maskedDest })}
          </p>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {step === 'identifier' ? (
          <form onSubmit={handleRequestOtp} className="stack-md">
            <div className="field">
              <label htmlFor="identifier-input" className="label">
                {t('login.identifierLabel')}
              </label>
              <input
                id="identifier-input"
                type="text"
                dir="ltr"
                className="input"
                placeholder={t('login.identifierPlaceholder')}
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
                autoFocus
              />
            </div>

            <button type="submit" className="btn btn-primary btn-lg btn-full" disabled={busy}>
              <Mail size={17} />
              {busy ? t('login.sending') : t('login.sendCode')}
              <ArrowLeft size={16} />
            </button>

            {demoMode && (
              <div className="card-subtle stack-sm" style={{ marginTop: 4 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-muted)' }}>
                  {t('login.demoAccountsTitle')}
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setIdentifier('dana@oakwood.house')}
                  >
                    דנה (דירה 4ב)
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setIdentifier('admin@oakwood.house')}
                  >
                    ועד הבית (דירה 1א)
                  </button>
                </div>
              </div>
            )}
          </form>
        ) : (
          <form onSubmit={handleVerifyOtp} className="stack-md">
            {demoCode && (
              <div className="alert alert-info">
                <strong>{t('login.demoCodeLabel')}</strong>{' '}
                <span className="mono ltr" style={{ fontSize: 16, fontWeight: 700 }}>
                  {demoCode}
                </span>{' '}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ marginRight: 8, textDecoration: 'underline' }}
                  onClick={() => setCode(demoCode)}
                >
                  {t('login.autoFill')}
                </button>
              </div>
            )}

            <div className="field">
              <label htmlFor="otp-input" className="label">
                {t('login.codeLabel')}
              </label>
              <input
                id="otp-input"
                type="text"
                dir="ltr"
                inputMode="numeric"
                maxLength={6}
                className="input mono"
                style={{ fontSize: 22, letterSpacing: '0.28em', textAlign: 'center' }}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                required
                autoFocus
              />
            </div>

            <button
              type="submit"
              className="btn btn-primary btn-lg btn-full"
              disabled={busy || code.length !== 6}
            >
              <CheckCircle2 size={17} />
              {busy ? t('login.verifying') : t('login.verify')}
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-sm btn-full"
              onClick={() => {
                setStep('identifier');
                setCode('');
                setError('');
              }}
            >
              {t('login.changeIdentifier')}
            </button>
          </form>
        )}

        <div className="row" style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>
          <KeyRound size={14} />
          <span>{t('login.sessionHint')}</span>
        </div>
      </div>
    </div>
  );
}

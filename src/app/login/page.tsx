'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Mail, ArrowRight, KeyRound, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '@/lib/client/api';

export default function LoginPage() {
  const router = useRouter();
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
        setError(data.error || 'Could not send sign-in code.');
        return;
      }
      if (!data.challengeToken) {
        setError(data.message || 'Check your inbox for your sign-in code.');
        return;
      }
      setChallengeToken(data.challengeToken);
      setMaskedDest(data.maskedDestination || identifier);
      setDemoCode(data.demoCode || null);
      setStep('otp');
    } catch {
      setError('Network error. Please try again.');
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
        setError(data.error || 'Invalid code.');
        return;
      }
      router.push('/');
      router.refresh();
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 440, margin: '26px auto 0' }}>
      <div className="card stack-md">
        <div>
          <h1 className="page-title" style={{ fontSize: 24 }}>
            {step === 'identifier' ? 'Resident Sign In' : 'Enter 6-Digit Code'}
          </h1>
          <p className="page-subtitle">
            {step === 'identifier'
              ? 'Use your registered apartment email or phone number. No password needed.'
              : `We sent a 6-digit verification code to ${maskedDest}.`}
          </p>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {step === 'identifier' ? (
          <form onSubmit={handleRequestOtp} className="stack-md">
            <div className="field">
              <label htmlFor="identifier-input" className="label">
                Email or Phone Number
              </label>
              <input
                id="identifier-input"
                type="text"
                className="input"
                placeholder="name@email.com or +972501234567"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
                autoFocus
              />
            </div>

            <button type="submit" className="btn btn-primary btn-lg btn-full" disabled={busy}>
              <Mail size={17} />
              {busy ? 'Sending code...' : 'Send Verification Code'}
              <ArrowRight size={16} />
            </button>

            {demoMode && (
              <div className="card-subtle stack-sm" style={{ marginTop: 6 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-muted)' }}>
                  DEMO QUICK-FILL ACCOUNTS
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setIdentifier('dana@oakwood.house')}
                  >
                    Resident (Apt 4B)
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setIdentifier('admin@oakwood.house')}
                  >
                    Committee Admin (Apt 1A)
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setIdentifier('+972503333333')}
                  >
                    Phone Login (Apt 7C)
                  </button>
                </div>
              </div>
            )}
          </form>
        ) : (
          <form onSubmit={handleVerifyOtp} className="stack-md">
            {demoCode && (
              <div className="alert alert-info">
                <strong>Sandbox Code:</strong>{' '}
                <span className="mono" style={{ fontSize: 16, fontWeight: 700 }}>
                  {demoCode}
                </span>{' '}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ marginLeft: 8, textDecoration: 'underline' }}
                  onClick={() => setCode(demoCode)}
                >
                  Auto-fill
                </button>
              </div>
            )}

            <div className="field">
              <label htmlFor="otp-input" className="label">
                Verification Code
              </label>
              <input
                id="otp-input"
                type="text"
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
              {busy ? 'Verifying...' : 'Verify & Sign In'}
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
              Use a different email or phone
            </button>
          </form>
        )}

        <div className="row" style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: 4 }}>
          <KeyRound size={14} />
          <span>Sessions stay signed in for 30 days on your device.</span>
        </div>
      </div>
    </div>
  );
}

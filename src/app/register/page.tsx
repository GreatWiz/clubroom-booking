'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  Mail,
  Phone,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { apiFetch } from '@/lib/client/api';
import type { OccupancyRole, RegistrationRequestType } from '@/lib/types';

interface PublicApt {
  apartment_id: string;
  entrance: string;
  floor: string;
}

interface PublicPolicy {
  allowNonResidentOwnerClubroom: boolean;
  requireProofForOwner: boolean;
  requireProofForTenant: boolean;
  defaultMaxParkingPhones: number;
  defaultMaxIntercomPhones: number;
  proofRetentionDays: number;
}

export default function RegisterPage() {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [loading, setLoading] = useState(true);
  const [buildingName, setBuildingName] = useState('');
  const [apartments, setApartments] = useState<PublicApt[]>([]);
  const [policy, setPolicy] = useState<PublicPolicy>({
    allowNonResidentOwnerClubroom: false,
    requireProofForOwner: false,
    requireProofForTenant: false,
    defaultMaxParkingPhones: 2,
    defaultMaxIntercomPhones: 2,
    proofRetentionDays: 7,
  });

  // Step 1 fields
  const [apartment, setApartment] = useState('');
  const [claimedRole, setClaimedRole] = useState<OccupancyRole>('owner_resident');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [leaseStart, setLeaseStart] = useState('');
  const [leaseEnd, setLeaseEnd] = useState('');

  // Step 2 OTP state
  const [challengeToken, setChallengeToken] = useState('');
  const [demoCode, setDemoCode] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [registrationToken, setRegistrationToken] = useState('');

  // Step 3 access & proof state
  const [requestedClubroom, setRequestedClubroom] = useState(true);
  const [intercomDisplayName, setIntercomDisplayName] = useState('');
  const [intercomPhone, setIntercomPhone] = useState('');
  const [parkingPhone1, setParkingPhone1] = useState('');
  const [parkingPhone2, setParkingPhone2] = useState('');
  const [parkingPlate, setParkingPlate] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [submittedRequestId, setSubmittedRequestId] = useState('');

  useEffect(() => {
    apiFetch('/api/registry/apartments/public', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        setBuildingName(d.buildingName || 'הבניין');
        const apts = (d.apartments || []) as PublicApt[];
        setApartments(apts);
        if (apts[0]) setApartment(apts[0].apartment_id);
        if (d.policy) setPolicy(d.policy);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const isNonResOwner = claimedRole === 'non_resident_owner';
  const isTenant = claimedRole === 'tenant';

  async function handleStep1Next(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!apartment || !fullName.trim() || !email.trim() || !phone.trim()) {
      setError('יש למלא את כל שדות החובה.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch('/api/registry/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'שליחת קוד האימות נכשלה.');
        return;
      }
      setChallengeToken(data.challengeToken || '');
      setDemoCode(data.demoCode || null);
      setOtpCode('');
      if (!intercomPhone) setIntercomPhone(phone.trim());
      if (!parkingPhone1) setParkingPhone1(phone.trim());
      if (!intercomDisplayName) setIntercomDisplayName(fullName.trim());
      if (isNonResOwner && !policy.allowNonResidentOwnerClubroom) {
        setRequestedClubroom(false);
      }
      setStep(2);
    } catch {
      setError('שגיאת תקשורת. נסו שוב.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch('/api/registry/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken, code: otpCode.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'קוד האימות שגוי.');
        return;
      }
      setRegistrationToken(data.registrationToken || '');
      setStep(3);
    } catch {
      setError('שגיאת תקשורת.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitFinal(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const needsProof =
      (isTenant && policy.requireProofForTenant) ||
      (!isTenant && claimedRole !== 'household_member' && policy.requireProofForOwner);
    if (needsProof && !proofFile) {
      setError('יש לצרף אסמכתא (חוזה שכירות מושחר / אישור בעלות) לפני השליחה.');
      return;
    }

    const requestType: RegistrationRequestType =
      claimedRole === 'tenant'
        ? 'new_tenant'
        : claimedRole === 'household_member'
          ? 'household_member'
          : 'new_owner';

    const parkingPhones = [parkingPhone1, parkingPhone2]
      .map((v) => v.trim())
      .filter(Boolean)
      .map((value) => ({ value, label: fullName.trim() }));
    const parkingPlates = parkingPlate.trim()
      ? [{ value: parkingPlate.trim(), label: fullName.trim() }]
      : [];

    const payload = {
      registrationToken,
      request_type: requestType,
      apartment,
      applicant_name: fullName.trim(),
      applicant_email: email.trim().toLowerCase(),
      applicant_phone: phone.trim(),
      claimed_role: claimedRole,
      lease_start: isTenant ? leaseStart : '',
      lease_end: isTenant ? leaseEnd : '',
      requested_clubroom:
        isNonResOwner && !policy.allowNonResidentOwnerClubroom ? false : requestedClubroom,
      intercom: {
        display_name: intercomDisplayName.trim() || undefined,
        phones: intercomPhone.trim() ? [intercomPhone.trim()] : [],
      },
      parking: {
        phones: parkingPhones,
        plates: parkingPlates,
      },
      proof_type: proofFile ? (isTenant ? 'lease_cover' : 'ownership_proof') : '',
    };

    setBusy(true);
    try {
      let res: Response;
      if (proofFile) {
        const fd = new FormData();
        fd.append('payload', JSON.stringify(payload));
        fd.append('proof', proofFile);
        res = await apiFetch('/api/registry/requests', { method: 'POST', body: fd });
      } else {
        res = await apiFetch('/api/registry/requests', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'שליחת הבקשה נכשלה.');
        return;
      }
      setSubmittedRequestId(data.request?.request_id || '');
      setStep(4);
    } catch {
      setError('שגיאת תקשורת.');
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 48, color: 'var(--ink-muted)' }}>
        טוען טופס הרשמה...
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 620, margin: '0 auto' }} className="stack-md">
      <div className="card stack-md">
        <div>
          <h1 className="page-title" style={{ fontSize: 22 }}>
            הרשמה לפורטל {buildingName}
          </h1>
          <p className="page-subtitle">
            בקשת גישה למועדון, אינטרקום ושערי חניה (באישור ועד הבית).
          </p>
        </div>

        {/* Stepper */}
        <div className="stepper" aria-label="שלבי הרשמה">
          <div className={`stepper-item ${step === 1 ? 'active' : step > 1 ? 'done' : ''}`}>
            {step > 1 ? '✓ ' : ''}1. דירה ותפקיד
          </div>
          <div className={`stepper-item ${step === 2 ? 'active' : step > 2 ? 'done' : ''}`}>
            {step > 2 ? '✓ ' : ''}2. אימות מייל
          </div>
          <div className={`stepper-item ${step === 3 ? 'active' : step > 3 ? 'done' : ''}`}>
            {step > 3 ? '✓ ' : ''}3. גישות ושליחה
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {step === 1 && (
          <form onSubmit={handleStep1Next} className="stack-md">
            <div className="grid-2">
              <div className="field">
                <label htmlFor="reg-apartment" className="label">
                  מספר דירה
                </label>
                <select
                  id="reg-apartment"
                  className="select"
                  value={apartment}
                  onChange={(e) => setApartment(e.target.value)}
                  required
                >
                  {apartments.map((a) => (
                    <option key={a.apartment_id} value={a.apartment_id}>
                      דירה {a.apartment_id}
                      {a.floor ? ` (קומה ${a.floor})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="reg-name" className="label">
                  שם מלא
                </label>
                <input
                  id="reg-name"
                  type="text"
                  className="input"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="למשל: תומר לוי"
                  required
                />
              </div>
            </div>

            <div className="field">
              <span className="label">הקשר שלי לדירה</span>
              <div className="role-grid">
                {(
                  [
                    ['owner_resident', 'בעל/ת דירה (גר בדירה)'],
                    ['non_resident_owner', 'בעל/ת דירה (משכיר)'],
                    ['tenant', 'שוכר/ת בדירה'],
                    ['household_member', 'בן/בת בית נוספ/ת'],
                  ] as const
                ).map(([roleKey, label]) => (
                  <button
                    key={roleKey}
                    type="button"
                    className={`role-card ${claimedRole === roleKey ? 'active' : ''}`}
                    onClick={() => setClaimedRole(roleKey)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="reg-phone" className="label">
                  טלפון נייד
                </label>
                <input
                  id="reg-phone"
                  type="tel"
                  dir="ltr"
                  className="input"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="050-1234567"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="reg-email" className="label">
                  אימייל
                </label>
                <input
                  id="reg-email"
                  type="email"
                  dir="ltr"
                  className="input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  required
                />
              </div>
            </div>

            {isTenant && (
              <div className="card-subtle grid-2">
                <div className="field">
                  <label htmlFor="reg-lease-start" className="label">
                    תחילת שכירות
                  </label>
                  <input
                    id="reg-lease-start"
                    type="date"
                    dir="ltr"
                    className="input"
                    value={leaseStart}
                    onChange={(e) => setLeaseStart(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="reg-lease-end" className="label">
                    סיום שכירות
                  </label>
                  <input
                    id="reg-lease-end"
                    type="date"
                    dir="ltr"
                    className="input"
                    value={leaseEnd}
                    onChange={(e) => setLeaseEnd(e.target.value)}
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              id="reg-step1-next"
              className="btn btn-primary btn-lg btn-full"
              disabled={busy}
            >
              <Mail size={17} />
              {busy ? 'שולח קוד אימות...' : 'המשך לאימות אימייל'}
              <ArrowLeft size={16} />
            </button>
          </form>
        )}

        {step === 2 && (
          <form onSubmit={handleVerifyOtp} className="stack-md">
            <div className="stack-xs">
              <strong>אימות כתובת האימייל</strong>
              <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink-muted)' }}>
                שלחנו קוד בן 6 ספרות אל <span className="ltr mono">{email}</span> כדי למנוע בקשות ספאם.
              </p>
            </div>

            {demoCode && (
              <div className="alert alert-info">
                <strong>קוד הדגמה:</strong>{' '}
                <span className="mono ltr" style={{ fontWeight: 700, fontSize: 16 }}>
                  {demoCode}
                </span>{' '}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ textDecoration: 'underline' }}
                  onClick={() => setOtpCode(demoCode)}
                >
                  מלא אוטומטית
                </button>
              </div>
            )}

            <div className="field">
              <label htmlFor="reg-otp-input" className="label">
                קוד אימות (6 ספרות)
              </label>
              <input
                id="reg-otp-input"
                type="text"
                dir="ltr"
                inputMode="numeric"
                maxLength={6}
                className="input mono"
                style={{ fontSize: 22, letterSpacing: '0.28em', textAlign: 'center' }}
                placeholder="000000"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                required
                autoFocus
              />
            </div>

            <div className="row" style={{ gap: 10 }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setStep(1)}
              >
                <ArrowRight size={15} /> חזרה
              </button>
              <button
                type="submit"
                id="reg-step2-verify"
                className="btn btn-primary btn-lg"
                style={{ flex: 1 }}
                disabled={busy || otpCode.length !== 6}
              >
                <CheckCircle2 size={17} />
                {busy ? 'מאמת...' : 'אמת והמשך'}
              </button>
            </div>
          </form>
        )}

        {step === 3 && (
          <form onSubmit={handleSubmitFinal} className="stack-md">
            <div style={{ fontWeight: 700 }}>אילו גישות תרצו לבקש עבור דירה {apartment}?</div>

            {/* Club room */}
            <label className="card-subtle row" style={{ alignItems: 'flex-start', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={
                  isNonResOwner && !policy.allowNonResidentOwnerClubroom ? false : requestedClubroom
                }
                disabled={isNonResOwner && !policy.allowNonResidentOwnerClubroom}
                onChange={(e) => setRequestedClubroom(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <div>
                <div style={{ fontWeight: 600 }}>
                  <KeyRound size={14} style={{ verticalAlign: 'middle', marginLeft: 4 }} />
                  מועדון הדיירים
                </div>
                <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                  {isNonResOwner && !policy.allowNonResidentOwnerClubroom
                    ? 'לפי תקנון הבניין, הזמנת מועדון הדיירים מוגבלת לדיירים המתגוררים בפועל בדירה.'
                    : 'הזמנת המועדון וקבלת קוד Nuki זמני לכניסה.'}
                </div>
              </div>
            </label>

            {/* Door Intercom */}
            <div className="card-subtle stack-sm">
              <div style={{ fontWeight: 600 }}>
                <Phone size={14} style={{ verticalAlign: 'middle', marginLeft: 4 }} />
                אינטרקום דלת כניסה
              </div>
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="reg-intercom-name" className="label">
                    שם לתצוגה בפאנל הדלת
                  </label>
                  <input
                    id="reg-intercom-name"
                    type="text"
                    className="input"
                    value={intercomDisplayName}
                    onChange={(e) => setIntercomDisplayName(e.target.value)}
                    placeholder="משפחת לוי"
                  />
                </div>
                <div className="field">
                  <label htmlFor="reg-intercom-phone" className="label">
                    טלפון לחיוג מהאינטרקום
                  </label>
                  <input
                    id="reg-intercom-phone"
                    type="tel"
                    dir="ltr"
                    className="input"
                    value={intercomPhone}
                    onChange={(e) => setIntercomPhone(e.target.value)}
                    placeholder="050-1234567"
                  />
                </div>
              </div>
            </div>

            {/* PalGate Parking Gates */}
            <div className="card-subtle stack-sm">
              <div className="row-between">
                <div style={{ fontWeight: 600 }}>שערי חניה (PalGate)</div>
                <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  עד {policy.defaultMaxParkingPhones} טלפונים לחניה · משויך אוטומטית לשערי הדירה
                </span>
              </div>
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="reg-palgate-1" className="label">
                    טלפון ראשי ל-PalGate
                  </label>
                  <input
                    id="reg-palgate-1"
                    type="tel"
                    dir="ltr"
                    className="input"
                    value={parkingPhone1}
                    onChange={(e) => setParkingPhone1(e.target.value)}
                    placeholder="050-1234567"
                  />
                </div>
                <div className="field">
                  <label htmlFor="reg-palgate-2" className="label">
                    טלפון נוסף (אופציונלי)
                  </label>
                  <input
                    id="reg-palgate-2"
                    type="tel"
                    dir="ltr"
                    className="input"
                    value={parkingPhone2}
                    onChange={(e) => setParkingPhone2(e.target.value)}
                    placeholder="052-7654321"
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="reg-plate" className="label">
                  לוחית רישוי (אופציונלי)
                </label>
                <input
                  id="reg-plate"
                  type="text"
                  dir="ltr"
                  className="input"
                  value={parkingPlate}
                  onChange={(e) => setParkingPlate(e.target.value)}
                  placeholder="123-45-678"
                />
              </div>
            </div>

            {/* Optional / Configurable Redacted Proof */}
            <div className="card-subtle stack-sm" style={{ borderStyle: 'dashed' }}>
              <div style={{ fontWeight: 600 }}>
                <Upload size={14} style={{ verticalAlign: 'middle', marginLeft: 4 }} />
                אסמכתא ({isTenant ? 'עמוד ראשון של חוזה שכירות' : 'אישור בעלות / ארנונה'})
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                <ShieldCheck size={13} style={{ verticalAlign: 'middle', marginLeft: 4 }} />
                <strong>פרטיות:</strong> נא להשחיר מספר ת״ז וסכום שכירות. הקובץ נמחק אוטומטית מהאחסון מיד לאחר החלטת הוועד (ולא יאוחר מ-{policy.proofRetentionDays} ימים).
              </div>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                onChange={(e) => setProofFile(e.target.files?.[0] ?? null)}
              />
            </div>

            <div className="row" style={{ gap: 10 }}>
              <button type="button" className="btn btn-secondary" onClick={() => setStep(2)}>
                <ArrowRight size={15} /> חזרה
              </button>
              <button
                type="submit"
                id="reg-submit-btn"
                className="btn btn-primary btn-lg"
                style={{ flex: 1 }}
                disabled={busy}
              >
                <CheckCircle2 size={17} />
                {busy ? 'שולח בקשה...' : 'שליחת בקשה לאישור הוועד'}
              </button>
            </div>
          </form>
        )}

        {step === 4 && (
          <div className="stack-md" style={{ textAlign: 'center', padding: '16px 0' }}>
            <CheckCircle2 size={44} color="var(--success)" style={{ margin: '0 auto' }} />
            <h2 style={{ margin: 0 }}>הבקשה נשלחה בהצלחה!</h2>
            <p style={{ margin: 0, color: 'var(--ink-muted)', fontSize: 14 }}>
              מספר בקשה: <strong className="mono ltr">{submittedRequestId}</strong>
              <br />
              {isTenant
                ? 'הודעה נשלחה לבעל הדירה הרשום לאימות היכרות ראשוני, והבקשה הועברה לאישור סופי של ועד הבית.'
                : 'הודעה נשלחה לוועד הבית לאישור.'}{' '}
              תקבלו מייל מיד עם אישור הבקשה ע״י ועד הבית והפעלת הגישות.
            </p>
            <div>
              <Link href="/" className="btn btn-primary">
                חזרה לדף הבית
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

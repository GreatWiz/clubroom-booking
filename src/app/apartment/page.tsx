'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Building2,
  Car,
  Check,
  KeyRound,
  LogOut,
  Phone,
  Plus,
  RefreshCw,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/client/api';
import {
  APARTMENT_OCCUPANCY_HE,
  CREDENTIAL_STATUS_HE,
  OCCUPANCY_ROLE_HE,
  REQUEST_TYPE_HE,
} from '@/lib/i18n/he';
import type {
  AccessCredential,
  AccessGate,
  Apartment,
  OccupancyRole,
  RegistrationRequest,
} from '@/lib/types';

interface ApartmentPortalData {
  activeMembership: {
    resident_id: string;
    full_name: string;
    apartment: string;
    occupancy_role: OccupancyRole;
    clubroom_enabled: boolean;
    lease_start_date: string;
    lease_end_date: string;
    isOwner: boolean;
  };
  isAdmin?: boolean;
  linkedApartments: Array<{ apartment: string; occupancy_role: OccupancyRole }>;
  apartment: Apartment;
  gates: {
    all: AccessGate[];
    parking: AccessGate[];
    intercom: AccessGate[];
  };
  people: Array<{
    resident_id: string;
    full_name: string;
    occupancy_role: OccupancyRole;
    clubroom_enabled: boolean;
    lease_start_date: string;
    lease_end_date: string;
    email: string;
    phone_e164: string;
  }>;
  credentials: AccessCredential[];
  quotas: {
    parkingPhones: { used: number; limit: number };
    parkingPlates: { used: number; limit: number };
    intercomPhones: { used: number; limit: number };
  };
  pendingEndorsements: Array<{
    request_id: string;
    apartment: string;
    applicant_name: string;
    applicant_phone: string;
    lease_start: string;
    lease_end: string;
    created_at: string;
  }>;
  pendingRequests: Array<{
    request_id: string;
    request_type: RegistrationRequest['request_type'];
    applicant_name: string;
    claimed_role: OccupancyRole;
    owner_approval_status: RegistrationRequest['owner_approval_status'];
    committee_status: RegistrationRequest['committee_status'];
    created_at: string;
  }>;
}

export default function ApartmentPortalPage() {
  const [selectedApt, setSelectedApt] = useState<string>('');
  const [data, setData] = useState<ApartmentPortalData | null>(null);
  const [unauth, setUnauth] = useState(false);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Access change modal (PalGate / Intercom)
  const [accessForm, setAccessForm] = useState<{
    system: 'parking' | 'intercom';
    credentialType: 'gate_phone' | 'license_plate' | 'intercom_phone';
  } | null>(null);
  const [newValue, setNewValue] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [intercomName, setIntercomName] = useState('');
  const [replaceId, setReplaceId] = useState('');

  // Owner registers new tenant inline form
  const [showTenantForm, setShowTenantForm] = useState(false);
  const [tenantName, setTenantName] = useState('');
  const [tenantEmail, setTenantEmail] = useState('');
  const [tenantPhone, setTenantPhone] = useState('');
  const [tenantLeaseStart, setTenantLeaseStart] = useState('');
  const [tenantLeaseEnd, setTenantLeaseEnd] = useState('');

  const load = useCallback(async (aptOverride?: string) => {
    setLoading(true);
    setError('');
    try {
      const q = aptOverride ? `?apartment=${encodeURIComponent(aptOverride)}` : '';
      const res = await apiFetch(`/api/apartment${q}`, { cache: 'no-store' });
      if (res.status === 401) {
        setUnauth(true);
        setLoading(false);
        return;
      }
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'טעינת פרטי הדירה נכשלה.');
        setLoading(false);
        return;
      }
      setUnauth(false);
      setData(json);
      setSelectedApt(json.activeMembership.apartment);
    } catch {
      setError('שגיאת תקשורת.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(id);
  }, [load]);

  function notify(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(''), 4500);
  }

  // Group multi-gate parking phones by unique value so residents see "פעיל (2 שערים)" cleanly
  const groupedParkingPhones = useMemo(() => {
    if (!data) return [];
    const map = new Map<
      string,
      { primary: AccessCredential; gateIds: string[]; statuses: Set<string> }
    >();
    for (const c of data.credentials) {
      if (c.system !== 'parking' || c.credential_type !== 'gate_phone') continue;
      const entry = map.get(c.value);
      if (!entry) {
        map.set(c.value, { primary: c, gateIds: [c.gate_id], statuses: new Set([c.status]) });
      } else {
        if (!entry.gateIds.includes(c.gate_id)) entry.gateIds.push(c.gate_id);
        entry.statuses.add(c.status);
      }
    }
    return Array.from(map.values());
  }, [data]);

  const intercomPhones = useMemo(
    () =>
      (data?.credentials ?? []).filter(
        (c) => c.system === 'intercom' && c.credential_type === 'intercom_phone'
      ),
    [data]
  );

  async function handleEndorse(requestId: string, decision: 'approve' | 'reject') {
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch(`/api/apartment/endorse/${requestId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'הפעולה נכשלה.');
        return;
      }
      notify(
        decision === 'approve'
          ? 'היכרות השוכר אומתה! הבקשה הועברה לאישור סופי של ועד הבית.'
          : 'הבקשה סומנה כלא מוכרת ונשלחה התראה לוועד הבית.'
      );
      await load(selectedApt);
    } finally {
      setBusy(false);
    }
  }

  async function handleAccessSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!data || !accessForm) return;
    setBusy(true);
    setError('');
    try {
      const isFull =
        accessForm.system === 'parking'
          ? data.quotas.parkingPhones.used >= data.quotas.parkingPhones.limit
          : data.quotas.intercomPhones.used >= data.quotas.intercomPhones.limit;

      const res = await apiFetch('/api/apartment/access-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apartment: data.apartment.apartment_id,
          system: accessForm.system,
          action: isFull || replaceId ? 'replace' : 'add',
          credentialType: accessForm.credentialType,
          value: newValue.trim(),
          label: newLabel.trim() || data.activeMembership.full_name,
          intercomDisplayName: intercomName.trim() || undefined,
          replacesCredentialId: replaceId || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'שליחת הבקשה נכשלה.');
        return;
      }
      setAccessForm(null);
      setNewValue('');
      setNewLabel('');
      setReplaceId('');
      notify('בקשת העדכון נשלחה לאישור ועד הבית. השינוי ייכנס לתוקף רק לאחר אישור הוועד.');
      await load(selectedApt);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveCredential(cred: AccessCredential) {
    if (!data) return;
    const targetDesc =
      cred.system === 'intercom' ? 'מאינטרקום דלת הכניסה' : 'מכל שערי החניה של הדירה';
    const promptMsg = data.isAdmin
      ? `להעביר את ${cred.value} לתור ההסרה ${targetDesc}?`
      : `לשלוח לוועד הבית בקשה להסרת ${cred.value} ${targetDesc}?`;
    if (!confirm(promptMsg)) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch('/api/apartment/access-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apartment: data.apartment.apartment_id,
          system: cred.system,
          action: 'remove',
          credentialType: cred.credential_type === 'intercom_label' ? 'intercom_phone' : cred.credential_type,
          replacesCredentialId: cred.credential_id,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'הבקשה נכשלה.');
        return;
      }
      notify(
        json.request
          ? 'בקשת ההסרה נשלחה לאישור ועד הבית. המספר יישאר פעיל עד לאישור הוועד.'
          : 'המספר הועבר לתור ההסרה בוועד הבית.'
      );
      await load(selectedApt);
    } finally {
      setBusy(false);
    }
  }

  async function handleOwnerAddTenant(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch('/api/registry/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request_type: 'new_tenant',
          apartment: data.apartment.apartment_id,
          applicant_name: tenantName.trim(),
          applicant_email: tenantEmail.trim().toLowerCase(),
          applicant_phone: tenantPhone.trim(),
          claimed_role: 'tenant',
          lease_start: tenantLeaseStart,
          lease_end: tenantLeaseEnd,
          requested_clubroom: true,
          intercom: { display_name: tenantName.trim(), phones: [tenantPhone.trim()] },
          parking: { phones: [{ value: tenantPhone.trim(), label: tenantName.trim() }] },
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'רישום השוכר נכשל.');
        return;
      }
      setShowTenantForm(false);
      setTenantName('');
      setTenantEmail('');
      setTenantPhone('');
      notify('בקשת רישום השוכר נשלחה לאישור ועד הבית (עם אימות בעל הדירה).');
      await load(selectedApt);
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveOut(residentId: string, name: string) {
    if (
      !confirm(
        `לשלוח לוועד הבית דיווח על סיום שכירות / מעבר דירה עבור ${name}?\nלאחר אישור ועד הבית תיחסם הגישה למועדון, יבוטלו קודי Nuki עתידיים ויוסרו מספרי PalGate והאינטרקום.`
      )
    ) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch('/api/apartment/move-out', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resident_id: residentId }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'הפעולה נכשלה.');
        return;
      }
      if (json.mode === 'pending_committee') {
        notify(
          `דיווח סיום השכירות עבור ${name} נשלח לאישור ועד הבית. הניתוק בפועל יתבצע רק לאחר אישור הוועד.`
        );
      } else {
        notify(
          `בוצע ניתוק עבור ${name}: בוטלו ${json.cancelledBookings} הזמנות מועדון והועברו ${json.queuedRevocations} פריטי PalGate/אינטרקום להסרה.`
        );
      }
      await load(selectedApt);
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 48, color: 'var(--ink-muted)' }}>
        טוען את פרטי הדירה...
      </div>
    );
  }

  if (unauth) {
    return (
      <div className="card stack-md" style={{ maxWidth: 480, margin: '24px auto', textAlign: 'center' }}>
        <Building2 size={36} color="var(--primary)" style={{ margin: '0 auto' }} />
        <h1 className="page-title" style={{ fontSize: 22 }}>
          התחברו כדי לצפות בפרטי הדירה והגישות
        </h1>
        <p className="page-subtitle">
          ניהול דיירי הדירה, שוכרים, אינטרקום דלת כניסה ושערי חניה PalGate.
        </p>
        <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
          <Link href="/login" className="btn btn-primary">
            התחברות לדיירים רשומים
          </Link>
          <Link href="/register" className="btn btn-secondary">
            הרשמה חדשה
          </Link>
        </div>
      </div>
    );
  }

  if (!data) {
    return <div className="alert alert-error">{error || 'לא ניתן לטעון את פרטי הדירה.'}</div>;
  }

  const { activeMembership, apartment, gates, quotas } = data;
  const parkingPct =
    quotas.parkingPhones.limit > 0
      ? Math.min(100, Math.round((quotas.parkingPhones.used / quotas.parkingPhones.limit) * 100))
      : 100;
  const parkingFull = quotas.parkingPhones.used >= quotas.parkingPhones.limit;
  const intercomFull = quotas.intercomPhones.used >= quotas.intercomPhones.limit;

  return (
    <div className="stack-lg">
      {toast && <div className="alert alert-success">{toast}</div>}
      {error && <div className="alert alert-error">{error}</div>}

      {/* Apartment Header Card */}
      <section className="card row-between" style={{ gap: 16 }}>
        <div className="stack-xs">
          <div className="row" style={{ gap: 10 }}>
            <h1 className="page-title" style={{ fontSize: 24 }}>
              דירה {apartment.apartment_id}
            </h1>
            <span className="badge badge-success">
              {APARTMENT_OCCUPANCY_HE[apartment.occupancy_status]}
            </span>
            {data.linkedApartments.length > 1 && (
              <select
                className="select"
                style={{ width: 'auto', padding: '5px 10px', fontSize: 13 }}
                value={selectedApt}
                onChange={(e) => void load(e.target.value)}
              >
                {data.linkedApartments.map((m) => (
                  <option key={m.apartment} value={m.apartment}>
                    דירה {m.apartment} ({OCCUPANCY_ROLE_HE[m.occupancy_role]})
                  </option>
                ))}
              </select>
            )}
          </div>
          <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
            {apartment.floor ? `קומה ${apartment.floor} · ` : ''}
            חניה מוקצית: <strong>{apartment.parking_spots || 'לא הוגדר'}</strong> · שערי PalGate:{' '}
            <strong>{gates.parking.map((g) => g.name).join(' + ') || 'לא הוגדר'}</strong>
          </div>
        </div>

        <div className="row" style={{ gap: 8 }}>
          {activeMembership.isOwner && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setShowTenantForm((v) => !v)}
            >
              <UserPlus size={15} /> רישום שוכר חדש
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void load(selectedApt)}
            title="רענון"
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </section>

      {/* Owner Endorsement Banner */}
      {data.pendingEndorsements.map((req) => (
        <section
          key={req.request_id}
          className="card row-between"
          style={{ borderColor: 'var(--accent)', background: 'var(--surface-warm)' }}
        >
          <div className="stack-xs">
            <div style={{ fontWeight: 700 }}>אימות היכרות שוכר (האישור הסופי מתבצע ע״י ועד הבית בלבד)</div>
            <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
              <strong>{req.applicant_name}</strong> (<span className="ltr mono">{req.applicant_phone}</span>) ביקש/ה להירשם כשוכר/ת בדירה{' '}
              {req.apartment}
              {req.lease_start || req.lease_end ? (
                <>
                  {' '}
                  (<span className="ltr">{req.lease_start} – {req.lease_end}</span>)
                </>
              ) : (
                ''
              )}
              .
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => void handleEndorse(req.request_id, 'approve')}
            >
              <Check size={15} /> אמת כשוכר שלי
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={() => void handleEndorse(req.request_id, 'reject')}
            >
              <X size={15} /> לא מוכר לי
            </button>
          </div>
        </section>
      ))}

      {/* Owner-initiated New Tenant Form */}
      {showTenantForm && activeMembership.isOwner && (
        <form onSubmit={handleOwnerAddTenant} className="card stack-md">
          <div className="row-between">
            <div style={{ fontWeight: 700 }}>בקשת רישום שוכר חדש לדירה {apartment.apartment_id} (ממתין לאישור ועד הבית)</div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowTenantForm(false)}>
              <X size={16} />
            </button>
          </div>
          <div className="grid-2">
            <div className="field">
              <label className="label">שם מלא של השוכר/ת</label>
              <input className="input" value={tenantName} onChange={(e) => setTenantName(e.target.value)} required />
            </div>
            <div className="field">
              <label className="label">טלפון נייד (יירשם גם ל-PalGate ואינטרקום)</label>
              <input className="input" dir="ltr" value={tenantPhone} onChange={(e) => setTenantPhone(e.target.value)} placeholder="050-1234567" required />
            </div>
            <div className="field">
              <label className="label">אימייל</label>
              <input className="input" type="email" dir="ltr" value={tenantEmail} onChange={(e) => setTenantEmail(e.target.value)} required />
            </div>
            <div className="grid-2">
              <div className="field">
                <label className="label">תחילת שכירות</label>
                <input className="input" type="date" value={tenantLeaseStart} onChange={(e) => setTenantLeaseStart(e.target.value)} />
              </div>
              <div className="field">
                <label className="label">סיום שכירות</label>
                <input className="input" type="date" value={tenantLeaseEnd} onChange={(e) => setTenantLeaseEnd(e.target.value)} />
              </div>
            </div>
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            שליחת בקשה לאישור ועד הבית
          </button>
        </form>
      )}

      {/* Main 2-Column Access Grid */}
      <div className="grid-2">
        {/* PalGate Parking Gates Card */}
        <section className="card stack-md">
          <div className="row-between">
            <div>
              <div className="row" style={{ gap: 6, fontWeight: 700, fontSize: 16 }}>
                <Car size={18} color="var(--primary)" /> שערי חניה — PalGate
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                שערים משויכים: <strong>{gates.parking.map((g) => g.name).join(' + ')}</strong> · מכסה:{' '}
                <strong>
                  {quotas.parkingPhones.used} מתוך {quotas.parkingPhones.limit}
                </strong>
              </div>
            </div>
            <button
              type="button"
              id="open-palgate-change-btn"
              className="btn btn-accent btn-sm"
              onClick={() => {
                setAccessForm({ system: 'parking', credentialType: 'gate_phone' });
                setReplaceId(parkingFull && groupedParkingPhones[0] ? groupedParkingPhones[0].primary.credential_id : '');
              }}
            >
              <Plus size={14} /> {parkingFull ? 'החלפת מספר' : 'הוספה / החלפה'}
            </button>
          </div>

          <div className="quota-track">
            <div className={`quota-fill ${parkingFull ? 'full' : ''}`} style={{ width: `${parkingPct}%` }} />
          </div>

          {groupedParkingPhones.length === 0 ? (
            <div className="card-subtle" style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
              אין מספרי טלפון רשומים לשערי החניה עדיין.
            </div>
          ) : (
            <div className="stack-sm">
              {groupedParkingPhones.map(({ primary, gateIds, statuses }) => (
                <div key={primary.value} className="card-subtle row-between">
                  <div>
                    <div style={{ fontWeight: 600 }}>{primary.label || activeMembership.full_name}</div>
                    <div className="mono ltr" style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                      {primary.value}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <span
                      className={`badge ${
                        statuses.has('pending_revocation')
                          ? 'badge-danger'
                          : statuses.has('approved_to_provision')
                            ? 'badge-warn'
                            : 'badge-success'
                      }`}
                    >
                      {statuses.has('pending_revocation')
                        ? 'ממתין להסרה'
                        : statuses.has('approved_to_provision')
                          ? 'ממתין ל-PalGate'
                          : `פעיל (${gateIds.length} שערים)`}
                    </span>
                    {!statuses.has('pending_revocation') && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title="בקשת הסרה"
                        onClick={() => void handleRemoveCredential(primary)}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Door Intercom + Club Room Column */}
        <div className="stack-md">
          <section className="card stack-md">
            <div className="row-between">
              <div>
                <div className="row" style={{ gap: 6, fontWeight: 700, fontSize: 16 }}>
                  <Phone size={18} color="var(--primary)" /> אינטרקום דלת כניסה
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                  שם בפאנל: <strong>{apartment.intercom_display_name || 'לא הוגדר'}</strong> · מכסה:{' '}
                  <strong>
                    {quotas.intercomPhones.used}/{quotas.intercomPhones.limit}
                  </strong>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setAccessForm({ system: 'intercom', credentialType: 'intercom_phone' });
                  setIntercomName(apartment.intercom_display_name || '');
                  setReplaceId(intercomFull && intercomPhones[0] ? intercomPhones[0].credential_id : '');
                }}
              >
                עדכון
              </button>
            </div>

            {intercomPhones.length === 0 ? (
              <div className="card-subtle" style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
                אין מספרי טלפון רשומים לאינטרקום הדלת.
              </div>
            ) : (
              <div className="stack-sm">
                {intercomPhones.map((cred) => (
                  <div key={cred.credential_id} className="card-subtle row-between">
                    <span className="mono ltr" style={{ fontSize: 13.5 }}>
                      {cred.value}
                    </span>
                    <div className="row" style={{ gap: 6 }}>
                      <span className={`badge ${cred.status === 'active' ? 'badge-success' : 'badge-warn'}`}>
                        {CREDENTIAL_STATUS_HE[cred.status]}
                      </span>
                      {cred.status !== 'pending_revocation' && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          title="בקשת הסרה"
                          onClick={() => void handleRemoveCredential(cred)}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card stack-sm">
            <div className="row-between">
              <div className="row" style={{ gap: 6, fontWeight: 700, fontSize: 16 }}>
                <KeyRound size={18} color="var(--primary)" /> גישה למועדון הדיירים
              </div>
              <span className={`badge ${activeMembership.clubroom_enabled ? 'badge-success' : 'badge-neutral'}`}>
                {activeMembership.clubroom_enabled
                  ? 'פעילה'
                  : activeMembership.occupancy_role === 'non_resident_owner'
                    ? 'מועברת לשוכר'
                    : 'לא פעילה'}
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink-muted)' }}>
              {activeMembership.clubroom_enabled
                ? 'חשבונך מאושר להזמנת מועדון הדיירים וקבלת קוד כניסה ל-Nuki.'
                : activeMembership.occupancy_role === 'non_resident_owner'
                  ? 'לפי מדיניות הבניין, בעל דירה משכיר אינו מזמין את המועדון כשהדירה מושכרת.'
                  : 'הגישה למועדון הדיירים אינה פעילה עבור חשבון זה. להפעלה יש לפנות לוועד הבית.'}
            </p>
            {activeMembership.clubroom_enabled && (
              <div>
                <Link href="/clubroom" className="btn btn-secondary btn-sm">
                  מעבר ללוח מועדון הדיירים
                </Link>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Inline Add/Replace Access Modal */}
      {accessForm && (
        <form onSubmit={handleAccessSubmit} className="card stack-md" style={{ borderColor: 'var(--primary)' }}>
          <div className="row-between">
            <div style={{ fontWeight: 700, fontSize: 16 }}>
              {accessForm.system === 'parking'
                ? `בקשת עדכון שערי חניה PalGate (${gates.parking.map((g) => g.name).join(' + ')})`
                : 'בקשת עדכון אינטרקום דלת כניסה'}
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAccessForm(null)}>
              <X size={16} />
            </button>
          </div>

          {((accessForm.system === 'parking' && parkingFull) ||
            (accessForm.system === 'intercom' && intercomFull)) && (
            <div className="alert alert-warn">
              מכסת המספרים לדירה מלאה — בחרו איזה מספר קיים להחליף כדי שהוועד יסיר את הישן ויוסיף את החדש בפעולה אחת.
            </div>
          )}

          <div className="grid-2">
            {(accessForm.system === 'parking' ? groupedParkingPhones.length > 0 : intercomPhones.length > 0) && (
              <div className="field">
                <label className="label">החלפת מספר קיים (אופציונלי / חובה כשהמכסה מלאה)</label>
                <select
                  className="select"
                  value={replaceId}
                  onChange={(e) => setReplaceId(e.target.value)}
                >
                  <option value="">הוספה כמספר חדש (ללא החלפה)</option>
                  {accessForm.system === 'parking'
                    ? groupedParkingPhones.map(({ primary }) => (
                        <option key={primary.credential_id} value={primary.credential_id}>
                          {primary.label} ({primary.value})
                        </option>
                      ))
                    : intercomPhones.map((c) => (
                        <option key={c.credential_id} value={c.credential_id}>
                          {c.value}
                        </option>
                      ))}
                </select>
              </div>
            )}

            <div className="field">
              <label className="label">מספר טלפון חדש</label>
              <input
                type="tel"
                dir="ltr"
                className="input"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                placeholder="050-1234567"
                required
              />
            </div>

            {accessForm.system === 'parking' ? (
              <div className="field">
                <label className="label">שם בעל הטלפון / הערה</label>
                <input
                  type="text"
                  className="input"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder={activeMembership.full_name}
                />
              </div>
            ) : (
              <div className="field">
                <label className="label">שם לתצוגה בפאנל הדלת</label>
                <input
                  type="text"
                  className="input"
                  value={intercomName}
                  onChange={(e) => setIntercomName(e.target.value)}
                />
              </div>
            )}
          </div>

          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'שולח...' : 'שליחת בקשה לוועד הבית'}
          </button>
        </form>
      )}

      {/* People in This Apartment */}
      <section className="card stack-md">
        <div style={{ fontWeight: 700, fontSize: 16 }}>בעלים ודיירים פעילים בדירה</div>
        <div className="stack-sm">
          {data.people.map((person) => (
            <div key={person.resident_id} className="card-subtle row-between">
              <div>
                <div style={{ fontWeight: 600 }}>
                  {person.full_name}{' '}
                  <span className="badge badge-neutral" style={{ marginRight: 6 }}>
                    {OCCUPANCY_ROLE_HE[person.occupancy_role]}
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                  {person.phone_e164 && <span className="ltr mono">{person.phone_e164}</span>}
                  {person.lease_end_date && (
                    <span> · תוקף שכירות עד {person.lease_end_date}</span>
                  )}
                </div>
              </div>
              {activeMembership.isOwner &&
                person.resident_id !== activeMembership.resident_id &&
                person.occupancy_role === 'tenant' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() => void handleMoveOut(person.resident_id, person.full_name)}
                  >
                    <LogOut size={14} /> דווח סיום שכירות
                  </button>
                )}
            </div>
          ))}
        </div>
      </section>

      {/* Pending Requests for this Apartment */}
      {data.pendingRequests.length > 0 && (
        <section className="card stack-sm">
          <div style={{ fontWeight: 700, fontSize: 15 }}>בקשות פתוחות לדירה זו</div>
          {data.pendingRequests.map((r) => (
            <div key={r.request_id} className="card-subtle row-between" style={{ fontSize: 13.5 }}>
              <div>
                <strong>{REQUEST_TYPE_HE[r.request_type]}</strong> · {r.applicant_name}
              </div>
              <span className="badge badge-warn">ממתין לאישור ועד</span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

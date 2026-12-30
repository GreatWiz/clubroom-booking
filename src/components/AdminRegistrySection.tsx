'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Car,
  Check,
  Copy,
  Download,
  Eye,
  LogOut,
  Plus,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, assetUrl } from '@/lib/client/api';
import { formatPalGatePhone, type PalGateDriftReport } from '@/lib/access/palgate';
import {
  APARTMENT_OCCUPANCY_HE,
  OCCUPANCY_ROLE_HE,
  OWNER_APPROVAL_HE,
  REQUEST_TYPE_HE,
} from '@/lib/i18n/he';
import type {
  AccessCredential,
  AccessGate,
  Apartment,
  RegistrationRequest,
  Resident,
} from '@/lib/types';

export type RegistryAdminSubTab = 'requests' | 'provisioning' | 'directory';

interface RegistryAdminData {
  gates: AccessGate[];
  apartments: Apartment[];
  residents: Resident[];
  requests: RegistrationRequest[];
  credentials: AccessCredential[];
}

export function AdminRegistrySection({
  subTab,
  onToast,
  onChanged,
}: {
  subTab: RegistryAdminSubTab;
  onToast: (msg: string) => void;
  onChanged?: () => void;
}) {
  const [data, setData] = useState<RegistryAdminData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);

  // Per-gate filter for PalGate + Door Intercom queue
  const [gateFilter, setGateFilter] = useState<string>('all');
  const [driftOpen, setDriftOpen] = useState(false);
  const [driftGateId, setDriftGateId] = useState<string>('');
  const [driftCsv, setDriftCsv] = useState('');
  const [driftReport, setDriftReport] = useState<PalGateDriftReport | null>(null);

  // Proof preview modal state
  const [proofRequestId, setProofRequestId] = useState<string | null>(null);

  // Apartment directory search + bulk import
  const [dirSearch, setDirSearch] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('15,ראשי,5,P-30,GATE-MAIN|GATE-L1\n16,ראשי,5,P-31,GATE-MAIN|GATE-L2');

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const res = await apiFetch('/api/admin/registry', { cache: 'no-store' });
      if (!res.ok) {
        setLoadError('טעינת נתוני המרשם והגישות נכשלה.');
        return;
      }
      const json = (await res.json()) as RegistryAdminData;
      setData(json);
      const firstParking = json.gates.find((g) => g.system === 'parking' && g.active);
      if (firstParking && !driftGateId) setDriftGateId(firstParking.gate_id);
    } catch {
      setLoadError('שגיאת תקשורת בטעינת נתוני המרשם.');
    } finally {
      setLoading(false);
    }
  }, [driftGateId]);

  useEffect(() => {
    const id = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(id);
  }, [load]);

  const gateById = useMemo(
    () => new Map((data?.gates ?? []).map((g) => [g.gate_id, g])),
    [data]
  );

  async function handleReviewRequest(id: string, decision: 'approve' | 'reject') {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/admin/requests/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const json = await res.json();
      if (!res.ok) {
        onToast(json.error || 'הפעולה נכשלה.');
        return;
      }
      if (decision === 'approve') {
        if (typeof json.queuedRevocations === 'number') {
          onToast(
            `בקשת הניתוק אושרה! בוטלו ${json.cancelledBookings ?? 0} הזמנות מועדון ו-${json.queuedRevocations} פריטי שער/אינטרקום הועברו לתור ההסרה.`
          );
        } else {
          onToast(
            `הבקשה אושרה! נוצרו ${(json.createdCredentials || []).length} רשומות בתור השערים והאינטרקום.`
          );
        }
      } else {
        onToast('הבקשה נדחתה והאסמכתא נמחקה.');
      }
      await load();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  async function handleMarkCredential(cred: AccessCredential, nextStatus: 'active' | 'revoked') {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/admin/credentials/${cred.credential_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        onToast('העדכון נכשל.');
        return;
      }
      onToast(
        nextStatus === 'active'
          ? `סומן כפעיל ב-${gateById.get(cred.gate_id)?.name ?? cred.gate_id} ונשלח מייל לדייר.`
          : `סומן כהוסר מ-${gateById.get(cred.gate_id)?.name ?? cred.gate_id}.`
      );
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function handleRunDrift(e: React.FormEvent) {
    e.preventDefault();
    if (!driftGateId || !driftCsv.trim()) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/admin/palgate/drift', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'diff', gateId: driftGateId, csvText: driftCsv }),
      });
      const json = await res.json();
      if (!res.ok) {
        onToast(json.error || 'ניתוח ההשוואה נכשל.');
        return;
      }
      setDriftReport(json.report);
      onToast(`נבדקו ${json.parsedRowCount} שורות מול מרשם הבניין.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleQueueGhost(gateId: string, phone: string, label: string) {
    setBusy(true);
    try {
      const res = await apiFetch('/api/admin/palgate/drift', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'queue_ghost', gateId, phone, label }),
      });
      if (res.ok) {
        onToast(`מספר הרפאים ${phone} נוסף לתור ההסרה!`);
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleOffboard(resItem: Resident) {
    if (
      !confirm(
        `לסמן את ${resItem.full_name} (דירה ${resItem.apartment}) כעוזב/ת?\nפעולה זו תבטל הזמנות מועדון + קודי Nuki ותעביר את כל שערי PalGate והאינטרקום לתור ההסרה.`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch('/api/apartment/move-out', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resident_id: resItem.resident_id }),
      });
      const json = await res.json();
      if (res.ok) {
        onToast(
          `נותק בהצלחה: בוטלו ${json.cancelledBookings} הזמנות מועדון ו-${json.queuedRevocations} פריטי שער/אינטרקום הועברו להסרה.`
        );
        await load();
        onChanged?.();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkImportApartments(e: React.FormEvent) {
    e.preventDefault();
    const lines = importText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const apartments = lines.map((line) => {
      const [apartment_id, entrance = 'ראשי', floor = '', parking_spots = '', gatesRaw = ''] =
        line.split(',').map((s) => s.trim());
      const allowed_gates = gatesRaw
        ? gatesRaw
            .split('|')
            .map((g) => g.trim())
            .filter(Boolean)
        : [];
      return { apartment_id, entrance, floor, parking_spots, allowed_gates };
    });
    if (apartments.length === 0) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/admin/apartments/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apartments }),
      });
      const json = await res.json();
      if (res.ok) {
        onToast(`יובאו בהצלחה: ${json.added} דירות חדשות, ${json.updated} עודכנו.`);
        setShowImport(false);
        await load();
      } else {
        onToast(json.error || 'הייבוא נכשל.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleExportPalGateCsv() {
    const isParkingFilter =
      gateFilter !== 'all' && gateById.get(gateFilter)?.system === 'parking';
    const queryGate = isParkingFilter ? `gateId=${encodeURIComponent(gateFilter)}&` : '';
    const res = await apiFetch(`/api/admin/palgate/export?${queryGate}scope=pending`);
    if (!res.ok) {
      onToast('ייצוא CSV נכשל.');
      return;
    }
    const text = await res.text();
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `palgate-${isParkingFilter ? gateFilter : 'all-gates'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('הורד קובץ CSV מוכן לייבוא ב-portal.pal-es.com.');
  }

  if (loading) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 36, color: 'var(--ink-muted)' }}>
        טוען נתוני מרשם וגישות...
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="card stack-md" style={{ textAlign: 'center', padding: 36 }}>
        <div className="alert alert-error">{loadError || 'טעינת נתוני המרשם נכשלה.'}</div>
        <div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void load()}>
            נסו שוב
          </button>
        </div>
      </div>
    );
  }

  /* ===================== SUB-TAB 1: PENDING APPROVALS ===================== */
  if (subTab === 'requests') {
    const pending = data.requests.filter((r) => r.committee_status === 'pending');
    const handled = data.requests.filter((r) => r.committee_status !== 'pending').slice(0, 15);

    return (
      <div className="stack-md">
        <div className="card stack-md">
          <div className="row-between">
            <div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>
                בקשות ממתינות לאישור ועד הבית ({pending.length})
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                אישור מעדכן את המועדון, מעביר לתור השערים ומוחק את האסמכתא אוטומטית.
              </div>
            </div>
          </div>

          {pending.length === 0 ? (
            <div className="card-subtle" style={{ textAlign: 'center', color: 'var(--ink-muted)' }}>
              אין בקשות ממתינות כרגע.
            </div>
          ) : (
            <div className="stack-sm">
              {pending.map((req) => {
                let intercomSummary = '';
                let parkingSummary = '';
                try {
                  if (req.requested_intercom_json) {
                    const ic = JSON.parse(req.requested_intercom_json);
                    intercomSummary = [ic.display_name, ...(ic.phones || [])].filter(Boolean).join(' · ');
                  }
                  if (req.requested_parking_json) {
                    const pk = JSON.parse(req.requested_parking_json);
                    const items = [
                      ...(pk.phones || []).map((p: { value: string }) => p.value),
                      ...(pk.plates || []).map((p: { value: string }) => `לוחית ${p.value}`),
                    ];
                    parkingSummary = items.join(', ');
                  }
                } catch {
                  /* ignore */
                }
                const apt = data.apartments.find((a) => a.apartment_id === req.apartment);
                const aptGateNames = (apt?.allowed_gates ?? [])
                  .map((gid) => gateById.get(gid)?.name ?? gid)
                  .join(' + ');

                return (
                  <article key={req.request_id} className="card-subtle stack-sm">
                    <div className="row-between">
                      <div className="row" style={{ gap: 8 }}>
                        <span className="badge badge-neutral">דירה {req.apartment}</span>
                        <strong>{req.applicant_name}</strong>
                        <span style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                          · {REQUEST_TYPE_HE[req.request_type]} ({OCCUPANCY_ROLE_HE[req.claimed_role]})
                        </span>
                      </div>
                      {req.owner_approval_status !== 'not_required' && (
                        <span
                          className={`badge ${
                            req.owner_approval_status === 'owner_approved'
                              ? 'badge-success'
                              : req.owner_approval_status === 'owner_rejected'
                                ? 'badge-danger'
                                : 'badge-warn'
                          }`}
                        >
                          {OWNER_APPROVAL_HE[req.owner_approval_status]}
                        </span>
                      )}
                    </div>

                    <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                      <span className="ltr mono">{req.applicant_email}</span> ·{' '}
                      <span className="ltr mono">{req.applicant_phone}</span>
                      {req.lease_end && (
                        <span>
                          {' '}
                          · חוזה עד <span className="ltr mono">{req.lease_end}</span>
                        </span>
                      )}
                    </div>

                    <div className="row" style={{ gap: 12, fontSize: 13, flexWrap: 'wrap' }}>
                      {req.request_type === 'move_out' ? (
                        <span style={{ color: 'var(--danger)' }}>
                          <strong>ניתוק דייר והסרת כל הגישות</strong>
                          {req.review_note ? ` · ${req.review_note}` : ''}
                        </span>
                      ) : (
                        <>
                          <span>
                            מועדון: <strong>{req.requested_clubroom ? 'יופעל' : 'ללא'}</strong>
                          </span>
                          {intercomSummary && (
                            <span>
                              אינטרקום דלת: <strong>{intercomSummary}</strong>
                            </span>
                          )}
                          {parkingSummary && (
                            <span>
                              PalGate ({aptGateNames || 'שערי הדירה'}):{' '}
                              <strong className="ltr mono">{parkingSummary}</strong>
                            </span>
                          )}
                          {req.replaces_credential_ids && !parkingSummary && !intercomSummary && (
                            <span style={{ color: 'var(--danger)' }}>
                              <strong>בקשת הסרת גישה קיימת</strong>
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    <div className="row" style={{ gap: 8, paddingTop: 4 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() => void handleReviewRequest(req.request_id, 'approve')}
                      >
                        <Check size={14} />{' '}
                        {req.request_type === 'move_out'
                          ? 'אשר ונתק דייר'
                          : 'אשר והעבר לתור השערים'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() => void handleReviewRequest(req.request_id, 'reject')}
                      >
                        <X size={14} /> דחה
                      </button>
                      {req.proof_file_id && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            setProofRequestId(proofRequestId === req.request_id ? null : req.request_id)
                          }
                        >
                          <Eye size={14} /> צפה באסמכתא
                        </button>
                      )}
                    </div>

                    {proofRequestId === req.request_id && req.proof_file_id && (
                      <div className="card" style={{ padding: 12 }}>
                        <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 8 }}>
                          תצוגה מוגנת לוועד בלבד — הקובץ יימחק אוטומטית מיד בלחיצה על אישור/דחייה.
                        </div>
                        <iframe
                          src={assetUrl(`/api/admin/proofs/${req.request_id}`)}
                          title="תצוגת אסמכתא"
                          style={{ width: '100%', height: 280, border: '1px solid var(--border)', borderRadius: 8 }}
                        />
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {handled.length > 0 && (
          <div className="card stack-sm">
            <div style={{ fontWeight: 700, fontSize: 14 }}>היסטוריית בקשות אחרונות</div>
            {handled.map((req) => (
              <div key={req.request_id} className="row-between" style={{ fontSize: 13 }}>
                <span>
                  דירה {req.apartment} · {req.applicant_name} ({REQUEST_TYPE_HE[req.request_type]})
                </span>
                <span className={`badge ${req.committee_status === 'approved' ? 'badge-success' : 'badge-danger'}`}>
                  {req.committee_status === 'approved' ? 'אושר' : 'נדחה'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  /* ===================== SUB-TAB 2: PER-GATE PALGATE & INTERCOM QUEUE ===================== */
  if (subTab === 'provisioning') {
    const queueItems = data.credentials.filter(
      (c) => c.status === 'approved_to_provision' || c.status === 'pending_revocation'
    );
    const filtered =
      gateFilter === 'all' ? queueItems : queueItems.filter((c) => c.gate_id === gateFilter);
    const toRemove = filtered.filter((c) => c.status === 'pending_revocation');
    const toAdd = filtered.filter((c) => c.status === 'approved_to_provision');
    const parkingGates = data.gates.filter((g) => g.system === 'parking' && g.active);

    return (
      <div className="stack-md">
        {/* Per-Gate Filter Pills */}
        <div className="filter-pills">
          <button
            type="button"
            className={`filter-pill ${gateFilter === 'all' ? 'active' : ''}`}
            onClick={() => setGateFilter('all')}
          >
            הכל ({queueItems.length})
          </button>
          {data.gates
            .filter((g) => g.active)
            .map((gate) => {
              const cnt = queueItems.filter((c) => c.gate_id === gate.gate_id).length;
              return (
                <button
                  key={gate.gate_id}
                  type="button"
                  className={`filter-pill ${gateFilter === gate.gate_id ? 'active' : ''}`}
                  onClick={() => setGateFilter(gate.gate_id)}
                >
                  {gate.name} ({cnt})
                </button>
              );
            })}
        </div>

        {/* PalGate Toolbar */}
        <div className="card row-between" style={{ gap: 10 }}>
          <div>
            <div style={{ fontWeight: 700 }}>
              <Car size={16} style={{ verticalAlign: 'middle', marginLeft: 6 }} />
              סנכרון PalGate ואינטרקום
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
              ייצוא CSV לפי שער והשוואת Drift לאיתור מספרי רפאים.
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleExportPalGateCsv()}>
              <Download size={14} /> ייצוא CSV ל-PalGate
            </button>
            <button
              type="button"
              className="btn btn-accent btn-sm"
              onClick={() => setDriftOpen((v) => !v)}
            >
              <Search size={14} /> השוואת Drift מול PalGate
            </button>
          </div>
        </div>

        {/* Drift Audit Panel */}
        {driftOpen && (
          <form onSubmit={handleRunDrift} className="card stack-md" style={{ borderColor: 'var(--primary)' }}>
            <div className="row-between">
              <strong>השוואת ייצוא PalGate מול המרשם (איתור מספרי רפאים)</strong>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDriftOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="grid-2">
              <div className="field">
                <label className="label">בחרו שער PalGate להשוואה</label>
                <select
                  className="select"
                  value={driftGateId}
                  onChange={(e) => setDriftGateId(e.target.value)}
                >
                  {parkingGates.map((g) => (
                    <option key={g.gate_id} value={g.gate_id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">או טענו קובץ CSV מ-portal.pal-es.com</label>
                <input
                  type="file"
                  accept=".csv,.txt"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) setDriftCsv(await f.text());
                  }}
                />
              </div>
            </div>
            <div className="field">
              <label className="label">הדביקו שורות CSV/טקסט מתוך הייצוא של PalGate</label>
              <textarea
                className="textarea ltr"
                rows={4}
                placeholder={'Dana Cohen,972502222222\nEx Tenant,972508889999'}
                value={driftCsv}
                onChange={(e) => setDriftCsv(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              הרץ השוואת Drift
            </button>

            {driftReport && (
              <div className="stack-sm">
                <div className="alert alert-info">
                  תואמים: <strong>{driftReport.matchedCount}</strong> · מספרי רפאים ב-PalGate:{' '}
                  <strong>{driftReport.ghostInPalGate.length}</strong> · חסרים ב-PalGate:{' '}
                  <strong>{driftReport.missingInPalGate.length}</strong>
                </div>
                {driftReport.ghostInPalGate.map((g) => (
                  <div key={g.phoneE164} className="card-subtle row-between">
                    <div>
                      <span className="badge badge-danger" style={{ marginLeft: 6 }}>
                        מספר רפאים
                      </span>
                      <strong className="ltr mono">{g.phoneE164}</strong> · {g.rawLabel}
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void handleQueueGhost(driftReport.gateId, g.phoneE164, g.rawLabel)}
                    >
                      הוסף לתור הסרה
                    </button>
                  </div>
                ))}
                {driftReport.missingInPalGate.map((m) => (
                  <div key={m.credential_id} className="card-subtle row-between">
                    <div>
                      <span className="badge badge-warn" style={{ marginLeft: 6 }}>
                        חסר ב-PalGate
                      </span>
                      דירה {m.apartment} · {m.label} ·{' '}
                      <strong className="ltr mono">{formatPalGatePhone(m.value)}</strong>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        void navigator.clipboard?.writeText(formatPalGatePhone(m.value));
                        onToast(`הועתק: ${formatPalGatePhone(m.value)}`);
                      }}
                    >
                      <Copy size={14} /> העתק
                    </button>
                  </div>
                ))}
              </div>
            )}
          </form>
        )}

        {/* To Remove Queue (High Priority) */}
        <div className="card stack-sm">
          <div style={{ fontWeight: 700, color: 'var(--danger)' }}>
            להסיר מהמערכת ({toRemove.length})
          </div>
          {toRemove.length === 0 ? (
            <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
              אין מספרים הממתינים להסרה במסנן זה.
            </div>
          ) : (
            toRemove.map((cred) => {
              const displayValue =
                cred.system === 'parking' ? formatPalGatePhone(cred.value) : cred.value;
              return (
                <div key={cred.credential_id} className="card-subtle row-between">
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      דירה {cred.apartment} · {cred.label}{' '}
                      <span className="badge badge-neutral" style={{ marginRight: 6 }}>
                        {gateById.get(cred.gate_id)?.name ?? cred.gate_id}
                      </span>
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                      <span className="mono ltr">{displayValue}</span>
                      {cred.notes ? ` · ${cred.notes}` : ''}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        void navigator.clipboard?.writeText(displayValue);
                        onToast(`הועתק: ${displayValue}`);
                      }}
                    >
                      <Copy size={14} /> העתק
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => void handleMarkCredential(cred, 'revoked')}
                    >
                      <Check size={14} /> הוסר
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* To Add Queue */}
        <div className="card stack-sm">
          <div style={{ fontWeight: 700, color: 'var(--success)' }}>
            להוסיף למערכת ({toAdd.length})
          </div>
          {toAdd.length === 0 ? (
            <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
              אין מספרים הממתינים להוספה במסנן זה.
            </div>
          ) : (
            toAdd.map((cred) => {
              const displayValue =
                cred.system === 'parking' ? formatPalGatePhone(cred.value) : cred.value;
              return (
                <div key={cred.credential_id} className="card-subtle row-between">
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      דירה {cred.apartment} · {cred.label}{' '}
                      <span className="badge badge-neutral" style={{ marginRight: 6 }}>
                        {gateById.get(cred.gate_id)?.name ?? cred.gate_id}
                      </span>
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                      <span className="mono ltr">{displayValue}</span>
                      {cred.parking_spot ? ` · חניה ${cred.parking_spot}` : ''}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        void navigator.clipboard?.writeText(displayValue);
                        onToast(`הועתק: ${displayValue}`);
                      }}
                    >
                      <Copy size={14} /> העתק
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => void handleMarkCredential(cred, 'active')}
                    >
                      <Check size={14} /> בוצע
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    );
  }

  /* ===================== SUB-TAB 3: APARTMENT DIRECTORY ===================== */
  const registeredCount = data.apartments.filter((a) => a.occupancy_status !== 'unregistered').length;
  const totalCount = data.apartments.length;
  const regPct = totalCount > 0 ? Math.round((registeredCount / totalCount) * 100) : 0;

  const filteredApts = data.apartments.filter((apt) => {
    if (!dirSearch.trim()) return true;
    const q = dirSearch.trim().toLowerCase();
    const resNames = data.residents
      .filter((r) => r.apartment === apt.apartment_id)
      .map((r) => r.full_name.toLowerCase())
      .join(' ');
    return (
      apt.apartment_id.toLowerCase().includes(q) ||
      apt.parking_spots.toLowerCase().includes(q) ||
      resNames.includes(q)
    );
  });

  return (
    <div className="stack-md">
      {/* Registration Progress */}
      <div className="card stack-sm">
        <div className="row-between">
          <div style={{ fontWeight: 700 }}>
            <Building2 size={16} style={{ verticalAlign: 'middle', marginLeft: 6 }} />
            התקדמות רישום דירות הבניין
          </div>
          <div className="mono" style={{ fontWeight: 700 }}>
            {registeredCount} / {totalCount} דירות ({regPct}%)
          </div>
        </div>
        <div className="quota-track">
          <div className="quota-fill" style={{ width: `${regPct}%` }} />
        </div>
        <div className="row-between" style={{ gap: 10, paddingTop: 6 }}>
          <input
            type="text"
            className="input"
            style={{ maxWidth: 320 }}
            placeholder="חיפוש לפי מספר דירה, חניה או שם דייר..."
            value={dirSearch}
            onChange={(e) => setDirSearch(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowImport((v) => !v)}
          >
            <Upload size={14} /> ייבוא / הוספת דירות
          </button>
        </div>
      </div>

      {showImport && (
        <form onSubmit={handleBulkImportApartments} className="card stack-sm">
          <strong>ייבוא מהיר של דירות (שורה לדירה: דירה,כניסה,קומה,חניות,שערים מופרדים ב-|)</strong>
          <textarea
            className="textarea ltr"
            rows={4}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
          />
          <div className="row">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              <Plus size={14} /> שמור דירות
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowImport(false)}>
              ביטול
            </button>
          </div>
        </form>
      )}

      {/* Apartments Table */}
      <div className="card stats-table-wrap">
        <table className="stats-table">
          <thead>
            <tr>
              <th>דירה</th>
              <th>סטטוס</th>
              <th>חניה ושערי PalGate</th>
              <th>בעלים ודיירים פעילים</th>
              <th>פעולות</th>
            </tr>
          </thead>
          <tbody>
            {filteredApts.map((apt) => {
              const aptResidents = data.residents.filter(
                (r) => r.apartment === apt.apartment_id && r.status === 'active'
              );
              const gateLabels = apt.allowed_gates
                .map((gid) => gateById.get(gid)?.name ?? gid)
                .join(' + ');
              return (
                <tr key={apt.apartment_id}>
                  <td>
                    <strong>{apt.apartment_id}</strong>
                    {apt.floor && (
                      <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>קומה {apt.floor}</div>
                    )}
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        apt.occupancy_status === 'owner_occupied'
                          ? 'badge-success'
                          : apt.occupancy_status === 'rented'
                            ? 'badge-accent'
                            : 'badge-neutral'
                      }`}
                    >
                      {APARTMENT_OCCUPANCY_HE[apt.occupancy_status]}
                    </span>
                  </td>
                  <td>
                    <div>{apt.parking_spots || '—'}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>{gateLabels || '—'}</div>
                  </td>
                  <td>
                    {aptResidents.length === 0 ? (
                      <span style={{ color: 'var(--ink-soft)' }}>טרם נרשמו</span>
                    ) : (
                      <div className="stack-xs">
                        {aptResidents.map((r) => (
                          <div key={r.resident_id} style={{ fontSize: 13 }}>
                            <strong>{r.full_name}</strong>{' '}
                            <span style={{ color: 'var(--ink-muted)', fontSize: 12 }}>
                              ({OCCUPANCY_ROLE_HE[r.occupancy_role ?? 'owner_resident']})
                              {r.lease_end_date ? ` · עד ${r.lease_end_date}` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                  <td>
                    <div className="stack-xs">
                      {aptResidents
                        .filter((r) => r.role !== 'admin')
                        .map((r) => (
                          <button
                            key={r.resident_id}
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busy}
                            onClick={() => void handleOffboard(r)}
                            title="ניתוק מעבר דירה / סיום שכירות"
                          >
                            <LogOut size={13} /> סיום ({r.full_name.split(' ')[0]})
                          </button>
                        ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

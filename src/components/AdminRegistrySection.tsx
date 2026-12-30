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
  RefreshCw,
  Search,
  Shield,
  Sliders,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, assetUrl } from '@/lib/client/api';
import { formatPalGatePhone, type PalGateDriftReport } from '@/lib/access/palgate';
import type {
  PalGateDeviceSummary,
  PalGateSyncPlan,
} from '@/lib/access/palgate-sync';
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

interface PalGateSyncPreviewState {
  configured: boolean;
  mode: 'live' | 'demo' | 'unconfigured';
  linkedPhoneMasked: string | null;
  devices: PalGateDeviceSummary[];
  plan: PalGateSyncPlan | null;
  planToken: string | null;
  authError?: string;
  lastSyncAt?: string | null;
}

interface PalGateSyncApplyState {
  ok: boolean;
  error?: string;
  counts?: {
    added: number;
    updated: number;
    removed: number;
    reconciled: number;
    failed: number;
    remaining: number;
  };
  results?: Array<{
    opKey: string;
    kind: string;
    phoneE164: string;
    apartment: string;
    ok: boolean;
    error?: string;
  }>;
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

  // Disconnected PalGate Linked-Device Sync (explicit Preview -> Confirm -> Apply)
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncPreview, setSyncPreview] = useState<PalGateSyncPreviewState | null>(null);
  const [syncApplyResult, setSyncApplyResult] = useState<PalGateSyncApplyState | null>(null);
  const [gateMappingOpen, setGateMappingOpen] = useState(false);
  const [gateDrafts, setGateDrafts] = useState<AccessGate[]>([]);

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
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        onToast(`מספר הרפאים ${phone} נוסף לתור ההסרה!`);
        await load();
      } else {
        onToast(json.error || 'הוספת מספר הרפאים לתור ההסרה נכשלה.');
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
    onToast('הורד קובץ CSV מוכן לייבוא.');
  }

  async function handlePreviewPalGateSync(filterOverride?: string) {
    const targetFilter = filterOverride ?? gateFilter;
    const effectiveGate =
      targetFilter !== 'all' && gateById.get(targetFilter)?.system === 'parking'
        ? targetFilter
        : 'all';
    setSyncLoading(true);
    setSyncApplyResult(null);
    try {
      const res = await apiFetch(
        `/api/admin/palgate/sync?gateId=${encodeURIComponent(effectiveGate)}`,
        { cache: 'no-store' }
      );
      const json = await res.json();
      if (!res.ok) {
        onToast(json.error || 'טעינת תצוגה מקדימה מול PalGate נכשלה.');
        return;
      }
      setSyncPreview(json as PalGateSyncPreviewState);
      if (data?.gates) setGateDrafts(data.gates);
    } catch {
      onToast('שגיאת תקשורת מול PalGate.');
    } finally {
      setSyncLoading(false);
    }
  }

  async function handleApplyPalGateSync() {
    if (!syncPreview?.planToken) return;
    const effectiveGate =
      gateFilter !== 'all' && gateById.get(gateFilter)?.system === 'parking' ? gateFilter : 'all';
    setBusy(true);
    try {
      const res = await apiFetch('/api/admin/palgate/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planToken: syncPreview.planToken, gateId: effectiveGate }),
      });
      const json = (await res.json()) as PalGateSyncApplyState;
      setSyncApplyResult(json);
      if (!res.ok) {
        onToast(json.error || 'סנכרון PalGate נכשל.');
      } else if (json.counts) {
        const c = json.counts;
        onToast(
          `סנכרון PalGate הושלם: ${c.added} נוספו, ${c.updated} עודכנו, ${c.removed} הוסרו${
            c.reconciled > 0 ? `, ${c.reconciled} סונכרנו בגיליון` : ''
          }${c.failed > 0 ? ` (${c.failed} נכשלו)` : ''}.`
        );
      }
      setSyncPreview(null);
      await load();
      onChanged?.();
    } catch {
      onToast('שגיאת תקשורת בביצוע סנכרון PalGate.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveGateMappings(e: React.FormEvent) {
    e.preventDefault();
    if (gateDrafts.length === 0) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/admin/registry', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'gates', gates: gateDrafts }),
      });
      const json = await res.json();
      if (!res.ok) {
        onToast(json.error || 'שמירת שיוך השערים נכשלה.');
        return;
      }
      onToast('שיוך בקרי PalGate לשערים נשמר בהצלחה.');
      setGateMappingOpen(false);
      await load();
      if (syncPreview) {
        await handlePreviewPalGateSync();
      }
    } finally {
      setBusy(false);
    }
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
            onClick={() => {
              setGateFilter('all');
              setSyncPreview(null);
              setSyncApplyResult(null);
            }}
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
                  onClick={() => {
                    setGateFilter(gate.gate_id);
                    setSyncPreview(null);
                    setSyncApplyResult(null);
                  }}
                >
                  {gate.name} ({cnt})
                </button>
              );
            })}
        </div>

        {/* Disconnected Admin-Triggered PalGate Sync Panel */}
        <div className="card stack-md">
          <div className="row-between" style={{ gap: 10 }}>
            <div>
              <div className="row" style={{ gap: 8 }}>
                <span style={{ fontWeight: 700 }}>
                  <Car size={16} style={{ verticalAlign: 'middle', marginLeft: 6 }} />
                  סנכרון PalGate ואינטרקום
                </span>
                {syncPreview && (
                  <span
                    className={`badge ${
                      syncPreview.authError
                        ? 'badge-danger'
                        : syncPreview.mode === 'live'
                          ? 'badge-success'
                          : syncPreview.mode === 'demo'
                            ? 'badge-accent'
                            : 'badge-neutral'
                    }`}
                  >
                    {syncPreview.authError ? (
                      'חיבור פג תוקף'
                    ) : syncPreview.mode === 'live' ? (
                      <>
                        מחובר · <span className="ltr">{syncPreview.linkedPhoneMasked ?? ''}</span>
                      </>
                    ) : syncPreview.mode === 'demo' ? (
                      'מצב הדגמה (סימולטור)'
                    ) : (
                      'לא מקושר'
                    )}
                  </span>
                )}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 2 }}>
                אישורי דיירים נשמרים בגיליון בלבד. סנכרון מול בקרי PalGate מתבצע רק בלחיצה יזומה כאן.
                {syncPreview?.lastSyncAt && (
                  <>
                    {' '}
                    · סנכרון אחרון:{' '}
                    <span className="ltr">
                      {new Date(syncPreview.lastSyncAt).toLocaleString('he-IL', {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </span>
                  </>
                )}
              </div>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button
                id="palgate-preview-btn"
                type="button"
                className="btn btn-primary btn-sm"
                disabled={syncLoading || busy}
                onClick={() => void handlePreviewPalGateSync()}
              >
                <RefreshCw size={14} />{' '}
                {syncLoading ? 'בודק מול PalGate...' : 'תצוגה מקדימה לסנכרון PalGate'}
              </button>
              <button
                id="palgate-mapping-btn"
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const willOpen = !gateMappingOpen;
                  if (willOpen && data?.gates) setGateDrafts(data.gates);
                  setGateMappingOpen(willOpen);
                  if (willOpen && !syncPreview && !syncLoading) {
                    void handlePreviewPalGateSync();
                  }
                }}
              >
                <Sliders size={14} /> שיוך בקרים
              </button>
            </div>
          </div>

          {syncApplyResult && (
            <div
              className={`alert ${syncApplyResult.ok ? 'alert-success' : 'alert-warn'} stack-xs`}
              id="palgate-sync-result"
            >
              {syncApplyResult.error && <div>{syncApplyResult.error}</div>}
              {syncApplyResult.counts && (
                <div>
                  <strong>{syncApplyResult.ok ? 'הסנכרון הושלם:' : 'תוצאות הסנכרון:'}</strong>{' '}
                  {syncApplyResult.counts.added} נוספו · {syncApplyResult.counts.updated} עודכנו ·{' '}
                  {syncApplyResult.counts.removed} הוסרו
                  {syncApplyResult.counts.reconciled > 0
                    ? ` · ${syncApplyResult.counts.reconciled} סונכרנו בגיליון`
                    : ''}
                  {syncApplyResult.counts.failed > 0
                    ? ` · ${syncApplyResult.counts.failed} נכשלו`
                    : ''}
                  {syncApplyResult.counts.remaining > 0
                    ? ` · נותרו ${syncApplyResult.counts.remaining} (הריצו תצוגה מקדימה לסבב נוסף)`
                    : ''}
                </div>
              )}
              {syncApplyResult.results && syncApplyResult.results.some((r) => !r.ok) && (
                <ul style={{ margin: '4px 0 0', paddingInlineStart: 18, fontSize: 12.5 }}>
                  {syncApplyResult.results
                    .filter((r) => !r.ok)
                    .map((r) => (
                      <li key={r.opKey}>
                        דירה {r.apartment} ·{' '}
                        <span className="mono ltr">{formatPalGatePhone(r.phoneE164)}</span>:{' '}
                        {r.error || 'נכשל'}
                      </li>
                    ))}
                </ul>
              )}
            </div>
          )}

          {syncPreview && !syncPreview.configured && (
            <div className="alert alert-info" style={{ fontSize: 13 }}>
              חיבור Linked Device ל-PalGate עדיין לא מוגדר בשרת. להפעלה הריצו פעם אחת{' '}
              <code className="ltr">npm run palgate:link</code> (אינו מנתק את אפליקציית הטלפון) והגדירו{' '}
              <code className="ltr">PALGATE_PHONE</code> +{' '}
              <code className="ltr">PALGATE_SESSION_TOKEN</code>. בינתיים ניתן להמשיך בתור הידני או בכלי ה-CSV למטה.
            </div>
          )}

          {syncPreview?.authError && (
            <div className="alert alert-error" style={{ fontSize: 13 }}>
              {syncPreview.authError}
            </div>
          )}

          {/* Gate-to-PalGate Controller Mapping Editor */}
          {gateMappingOpen && (
            <form
              onSubmit={handleSaveGateMappings}
              className="card-subtle stack-sm"
              style={{ borderColor: 'var(--primary)' }}
            >
              <div className="row-between">
                <strong style={{ fontSize: 14 }}>שיוך שערי חניה לבקרי PalGate (יציאה 1 / 2)</strong>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setGateMappingOpen(false)}
                >
                  <X size={15} />
                </button>
              </div>
              {gateDrafts
                .filter((g) => g.system === 'parking' && g.active)
                .map((gate) => {
                  const devices = syncPreview?.devices ?? [];
                  return (
                    <div key={gate.gate_id} className="grid-2" style={{ gap: 8, alignItems: 'end' }}>
                      <div className="field">
                        <label className="label">{gate.name} — בקר PalGate</label>
                        {devices.length > 0 ? (
                          <select
                            className="select"
                            value={gate.palgate_device_id || ''}
                            onChange={(e) =>
                              setGateDrafts((prev) =>
                                prev.map((x) =>
                                  x.gate_id === gate.gate_id
                                    ? { ...x, palgate_device_id: e.target.value }
                                    : x
                                )
                              )
                            }
                          >
                            <option value="">לא משויך (תור ידני בלבד)</option>
                            {devices.map((d) => (
                              <option key={d.deviceId} value={d.deviceId}>
                                {d.name} ({d.deviceId}){d.isAdmin ? '' : ' — ללא הרשאת מנהל'}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            dir="ltr"
                            className="input"
                            placeholder="4G123456789"
                            value={gate.palgate_device_id || ''}
                            onChange={(e) =>
                              setGateDrafts((prev) =>
                                prev.map((x) =>
                                  x.gate_id === gate.gate_id
                                    ? { ...x, palgate_device_id: e.target.value }
                                    : x
                                )
                              )
                            }
                          />
                        )}
                      </div>
                      <div className="field">
                        <label className="label">יציאה בבקר (Relay)</label>
                        <select
                          className="select"
                          value={gate.relay || '1'}
                          onChange={(e) =>
                            setGateDrafts((prev) =>
                              prev.map((x) =>
                                x.gate_id === gate.gate_id ? { ...x, relay: e.target.value } : x
                              )
                            )
                          }
                        >
                          <option value="1">יציאה 1 (Output 1)</option>
                          <option value="2">יציאה 2 (Output 2)</option>
                        </select>
                      </div>
                    </div>
                  );
                })}
              <div className="row" style={{ gap: 8 }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                  שמור שיוך בקרים
                </button>
              </div>
            </form>
          )}

          {/* 2-Phase Sync Preview Results */}
          {syncPreview?.plan && (
            <div className="stack-sm" id="palgate-preview-panel">
              <div className="status-strip">
                <span className="status-pill">
                  להוספה: <strong>{syncPreview.plan.counts.add}</strong>
                </span>
                <span className="status-pill">
                  לעדכון: <strong>{syncPreview.plan.counts.update}</strong>
                </span>
                <span className="status-pill">
                  להסרה: <strong>{syncPreview.plan.counts.remove}</strong>
                </span>
                {syncPreview.plan.counts.reconcileSheetOnly > 0 && (
                  <span className="status-pill">
                    גיליון בלבד: <strong>{syncPreview.plan.counts.reconcileSheetOnly}</strong>
                  </span>
                )}
                <span className="status-pill">
                  רפאים (ללא מחיקה): <strong>{syncPreview.plan.counts.ghosts}</strong>
                </span>
                <span className="status-pill">
                  <Shield size={13} color="var(--primary)" />
                  מנהלים מוגנים: <strong>{syncPreview.plan.counts.protected}</strong>
                </span>
              </div>

              {syncPreview.plan.controllers.some((c) => c.error) && (
                <div className="alert alert-warn stack-xs" style={{ fontSize: 13 }}>
                  {syncPreview.plan.controllers
                    .filter((c) => c.error)
                    .map((c) => (
                      <div key={c.physicalDeviceId}>
                        <strong>{c.physicalDeviceId}:</strong> {c.error}
                      </div>
                    ))}
                </div>
              )}

              {syncPreview.plan.unmappedGates.length > 0 && (
                <div className="alert alert-info" style={{ fontSize: 13 }}>
                  שערים ללא שיוך בקר PalGate (מדולגים):{' '}
                  {syncPreview.plan.unmappedGates.map((u) => u.gateName).join(', ')} — לחצו על{' '}
                  <strong>שיוך בקרים</strong> לחיבור.
                </div>
              )}

              {syncPreview.plan.operations.length === 0 ? (
                <div className="alert alert-success" style={{ fontSize: 13.5 }}>
                  כל השערים המסונכרנים תואמים למרשם הבניין — אין שינויים ממתינים לביצוע.
                </div>
              ) : (
                <>
                  <div className="stack-xs">
                    {syncPreview.plan.operations.map((op) => (
                      <div key={op.opKey} className="card-subtle row-between" style={{ fontSize: 13 }}>
                        <div>
                          <span
                            className={`badge ${
                              op.kind === 'remove'
                                ? 'badge-danger'
                                : op.kind === 'add'
                                  ? 'badge-success'
                                  : op.kind === 'update'
                                    ? 'badge-warn'
                                    : 'badge-neutral'
                            }`}
                            style={{ marginLeft: 6 }}
                          >
                            {op.kind === 'add'
                              ? 'הוספה'
                              : op.kind === 'update'
                                ? 'עדכון'
                                : op.kind === 'remove'
                                  ? 'הסרה'
                                  : 'עדכון גיליון'}
                          </span>
                          <strong>
                            דירה {op.apartment} · {op.label}
                          </strong>{' '}
                          <span className="mono ltr" style={{ color: 'var(--ink-muted)' }}>
                            {formatPalGatePhone(op.phoneE164)}
                          </span>
                          <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
                            {op.gateNames.join(' + ')} · {op.reasonHe}
                          </div>
                        </div>
                        <span className="mono ltr" style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                          {op.physicalDeviceId}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="row" style={{ gap: 8 }}>
                    <button
                      id="palgate-apply-btn"
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || !syncPreview.planToken}
                      onClick={() => void handleApplyPalGateSync()}
                    >
                      <Check size={15} />{' '}
                      {busy
                        ? 'מסנכרן מול PalGate...'
                        : `אשר וסנכרן מול PalGate (${syncPreview.plan.operations.length} פעולות)`}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setSyncPreview(null)}
                    >
                      סגור תצוגה מקדימה
                    </button>
                  </div>
                </>
              )}

              {/* Unmanaged Remote Ghost Users — NEVER auto-deleted */}
              {syncPreview.plan.ghosts.length > 0 && (
                <details className="card-subtle collapsible-card" style={{ padding: 0 }}>
                  <summary style={{ fontSize: 13.5 }}>
                    <span>
                      מספרים ב-PalGate שאינם במרשם ({syncPreview.plan.ghosts.length}) — לא נמחקים
                      אוטומטית
                    </span>
                  </summary>
                  <div className="collapsible-body">
                    {syncPreview.plan.ghosts.map((g) => (
                      <div
                        key={`${g.physicalDeviceId}-${g.phoneE164}`}
                        className="row-between"
                        style={{ fontSize: 13 }}
                      >
                        <div>
                          <span className="badge badge-warn" style={{ marginLeft: 6 }}>
                            רפאים
                          </span>
                          <strong className="mono ltr">{g.phoneE164}</strong> · {g.remoteLabel} (
                          {g.gateNames.join(' + ')})
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={async () => {
                            for (const gid of g.gateIds) {
                              await handleQueueGhost(gid, g.phoneE164, g.remoteLabel);
                            }
                            await handlePreviewPalGateSync();
                          }}
                        >
                          הוסף לתור הסרה
                        </button>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}

          {/* Collapsible Legacy Manual CSV / Drift Tools (always available fallback) */}
          <details className="collapsible-card" style={{ borderTop: '1px solid var(--border)', borderRadius: 0 }}>
            <summary style={{ padding: '10px 0 4px', fontSize: 13, color: 'var(--ink-muted)' }}>
              כלי CSV ידניים והשוואת Drift (גיבוי ידני)
            </summary>
            <div className="row" style={{ gap: 8, paddingTop: 8 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleExportPalGateCsv()}
              >
                <Download size={14} /> ייצוא CSV ל-PalGate
              </button>
              <button
                type="button"
                className="btn btn-accent btn-sm"
                onClick={() => setDriftOpen((v) => !v)}
              >
                <Search size={14} /> השוואת Drift מקובץ CSV
              </button>
            </div>
          </details>
        </div>

        {/* Manual CSV Drift Audit Panel */}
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
                <label className="label">או טענו קובץ CSV</label>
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

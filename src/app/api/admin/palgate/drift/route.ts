import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { getConfig } from '@/lib/config';
import { withDistributedLock } from '@/lib/security/rate-limit';
import {
  computePalGateDrift,
  normalizeIsraeliPhone,
  parsePalGateExportText,
} from '@/lib/access/palgate';
import { parseAccessGates } from '@/lib/types';

const diffSchema = z.object({
  action: z.literal('diff').default('diff'),
  gateId: z.string().trim().min(1).max(40),
  csvText: z.string().min(1).max(500_000),
});

const queueGhostSchema = z.object({
  action: z.literal('queue_ghost'),
  gateId: z.string().trim().min(1).max(40),
  phone: z.string().trim().min(7).max(25),
  label: z.string().max(80).default('מספר רפאים מ-PalGate'),
});

export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const json = await req.json().catch(() => null);
  const repo = getRepository();
  const settings = await repo.getSettings();
  const activeParkingGates = parseAccessGates(settings.access_gates_json).filter(
    (g) => g.active && g.system === 'parking'
  );

  if (json?.action === 'queue_ghost') {
    const parsed = queueGhostSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: 'נתוני מספר רפאים לא תקינים' }, { status: 400 });
    }
    if (!activeParkingGates.some((g) => g.gate_id === parsed.data.gateId)) {
      return NextResponse.json({ error: 'מזהה שער חניה PalGate אינו תקין.' }, { status: 400 });
    }
    const norm = normalizeIsraeliPhone(parsed.data.phone);
    if (!norm) {
      return NextResponse.json({ error: 'מספר טלפון לא תקין' }, { status: 400 });
    }
    const cfg = getConfig();
    const linkedAdminNorm = cfg.PALGATE_PHONE ? normalizeIsraeliPhone(cfg.PALGATE_PHONE) : null;
    if (linkedAdminNorm && norm === linkedAdminNorm) {
      return NextResponse.json(
        { error: 'לא ניתן להסיר את מספר המנהל המקושר ל-PalGate (הגנה מפני נעילה עצמית).' },
        { status: 400 }
      );
    }

    return withDistributedLock(
      'registry',
      async () => {
        // Idempotent: avoid creating duplicate pending_revocation rows for the same gate + phone
        const existing = (
          await repo.listAccessCredentials({ gateId: parsed.data.gateId }, { fresh: true })
        ).find(
          (c) =>
            c.system === 'parking' &&
            c.credential_type === 'gate_phone' &&
            c.value === norm &&
            c.status === 'pending_revocation'
        );
        if (existing) {
          return NextResponse.json(
            { ok: true, credential: existing, alreadyQueued: true },
            { status: 200 }
          );
        }

        const nowIso = new Date().toISOString();
        const cred = await repo.upsertAccessCredential({
          credential_id: `ACC-GHOST-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          apartment: 'לא משויך',
          resident_id: '',
          system: 'parking',
          gate_id: parsed.data.gateId,
          credential_type: 'gate_phone',
          value: norm,
          label: parsed.data.label,
          parking_spot: '',
          status: 'pending_revocation',
          external_ref: 'drift_audit',
          requested_at: nowIso,
          provisioned_at: '',
          provisioned_by: '',
          revoked_at: '',
          notes: 'זוהה בהשוואת Drift מול PalGate — יש להסיר מהשער',
        });
        await repo.appendAudit({
          timestamp: nowIso,
          actor_id: auth.resident.resident_id,
          action: 'PALGATE_GHOST_QUEUED',
          booking_id: cred.credential_id,
          status: 'warn',
          details: `${parsed.data.gateId} ${norm} (${parsed.data.label})`,
        });
        return NextResponse.json({ ok: true, credential: cred }, { status: 201 });
      },
      { ttlMs: 20_000, waitMs: 10_000 }
    );
  }

  const parsed = diffSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'קובץ הייצוא ריק או לא תקין' },
      { status: 400 }
    );
  }
  if (!activeParkingGates.some((g) => g.gate_id === parsed.data.gateId)) {
    return NextResponse.json({ error: 'מזהה שער חניה PalGate אינו תקין.' }, { status: 400 });
  }

  const palgateRows = parsePalGateExportText(parsed.data.csvText);
  const credentials = await repo.listAccessCredentials({ gateId: parsed.data.gateId });
  const report = computePalGateDrift({
    gateId: parsed.data.gateId,
    palgateRows,
    credentials,
  });

  return NextResponse.json({
    ok: true,
    parsedRowCount: palgateRows.length,
    report,
  });
}

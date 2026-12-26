import { NextRequest, NextResponse } from 'next/server';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { formatPalGateCsv } from '@/lib/access/palgate';
import { parseAccessGates } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const gateId = req.nextUrl.searchParams.get('gateId')?.trim() || '';
  const rawScope = req.nextUrl.searchParams.get('scope') || 'pending';
  const scope: 'pending' | 'active' | 'all' =
    rawScope === 'active' || rawScope === 'all' ? rawScope : 'pending';

  const repo = getRepository();
  const [settings, allCreds] = await Promise.all([
    repo.getSettings(),
    repo.listAccessCredentials(gateId ? { gateId } : undefined),
  ]);

  const filtered = allCreds.filter((c) => {
    if (c.system !== 'parking' || c.credential_type !== 'gate_phone') return false;
    if (scope === 'pending') return c.status === 'approved_to_provision';
    // Never include pending_revocation, pending_approval, revoked, or rejected rows in PalGate import CSVs
    return c.status === 'active' || c.status === 'approved_to_provision';
  });

  const gateMap = new Map(parseAccessGates(settings.access_gates_json).map((g) => [g.gate_id, g]));
  const csv = formatPalGateCsv(filtered, gateMap);
  const safeGate = (gateId || 'all-gates').replace(/[^a-zA-Z0-9_-]/g, '_');

  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="palgate-${safeGate}-${scope}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { suspendResidentAccess } from '@/lib/bookings/service';
import { serverText } from '@/lib/i18n/server-texts';
import { getRepository } from '@/lib/sheets/repository';
import { SHEET_TABS } from '@/lib/sheets/schema';
import { getNukiClient } from '@/lib/nuki/client';
import { getConfig } from '@/lib/config';
import { computeUsageStatsBundle } from '@/lib/stats/usage-stats';
import { isLoanActive, isLoanOverdue } from '@/lib/resources/rules';

const patchSettingsSchema = z.object({
  type: z.literal('settings'),
  settings: z.object({
    building_name: z.string().min(1).max(80).optional(),
    timezone: z.string().min(1).max(60).optional(),
    open_hour: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    close_hour: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    min_duration_minutes: z.coerce.number().int().min(30).max(1440).optional(),
    max_duration_minutes: z.coerce.number().int().min(60).max(1440).optional(),
    buffer_before_minutes: z.coerce.number().int().min(0).max(120).optional(),
    buffer_after_minutes: z.coerce.number().int().min(0).max(120).optional(),
    max_active_bookings_per_apt: z.coerce.number().int().min(1).max(10).optional(),
    short_notice_window_days: z.coerce.number().int().min(0).max(14).optional(),
    max_guests: z.coerce.number().int().min(1).max(500).optional(),
    require_admin_approval: z.boolean().optional(),
    nuki_mode: z.enum(['keypad_pin', 'app_invite', 'disabled']).optional(),
    show_apartment_on_calendar: z.boolean().optional(),
    post_booking_reminder_minutes: z.coerce.number().int().min(-60).max(240).optional(),
    photo_overdue_minutes: z.coerce.number().int().min(30).max(1440).optional(),
    rules_markdown: z.string().max(4000).optional(),
    hub_announcement_text: z.string().max(400).optional(),
    hub_announcement_type: z.enum(['info', 'warn']).optional(),
    allow_non_resident_owner_clubroom: z.boolean().optional(),
    require_proof_for_owner: z.boolean().optional(),
    require_proof_for_tenant: z.boolean().optional(),
    default_max_intercom_phones: z.coerce.number().int().min(0).max(10).optional(),
    default_max_parking_phones_per_spot: z.coerce.number().int().min(0).max(10).optional(),
    default_max_parking_plates_per_spot: z.coerce.number().int().min(0).max(10).optional(),
    proof_retention_days: z.coerce.number().int().min(1).max(90).optional(),
    lease_expiry_warning_days: z.coerce.number().int().min(1).max(90).optional(),
    module_registry_enabled: z.boolean().optional(),
    module_resources_enabled: z.boolean().optional(),
    module_maintenance_enabled: z.boolean().optional(),
    module_notices_enabled: z.boolean().optional(),
    module_polls_enabled: z.boolean().optional(),
    chairs_total_inventory: z.coerce.number().int().min(0).max(500).optional(),
    chairs_reserved_for_clubroom: z.coerce.number().int().min(0).max(500).optional(),
    chairs_max_per_apartment: z.coerce.number().int().min(1).max(200).optional(),
    chairs_max_loan_hours: z.coerce.number().int().min(1).max(336).optional(),
    fridge_max_concurrent_slots: z.coerce.number().int().min(0).max(20).optional(),
    fridge_max_loan_hours: z.coerce.number().int().min(1).max(336).optional(),
    resource_nuki_access_enabled: z.boolean().optional(),
    resource_nuki_window_minutes: z.coerce.number().int().min(15).max(60).optional(),
    resource_handover_instructions: z.string().max(400).optional(),
  }),
});

const patchResidentSchema = z.object({
  type: z.literal('resident'),
  resident: z.object({
    resident_id: z.string().min(2).max(40),
    full_name: z.string().min(2).max(80),
    apartment: z.string().min(1).max(20),
    email: z.string().email(),
    phone_e164: z.string().min(6).max(25),
    role: z.enum(['resident', 'admin']),
    status: z.enum(['active', 'pending', 'suspended', 'moved_out']),
    preferred_channel: z.enum(['email', 'whatsapp', 'both']).default('email'),
    notes: z.string().max(200).default(''),
    occupancy_role: z
      .enum(['owner_resident', 'non_resident_owner', 'tenant', 'household_member'])
      .optional(),
    clubroom_enabled: z.boolean().optional(),
    lease_start_date: z.string().max(20).optional(),
    lease_end_date: z.string().max(20).optional(),
  }),
});

export async function GET() {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const repo = getRepository();
  await repo.prefetchTabs?.([
    SHEET_TABS.SETTINGS,
    SHEET_TABS.RESIDENTS,
    SHEET_TABS.BOOKINGS,
    SHEET_TABS.REGISTRATION_REQUESTS,
    SHEET_TABS.ACCESS_CREDENTIALS,
    SHEET_TABS.RESOURCE_LOANS,
  ]);
  const [
    settings,
    residents,
    bookings,
    checkpoints,
    photos,
    auditLogs,
    lockHealth,
    requests,
    credentials,
    resourceLoans,
  ] = await Promise.all([
    repo.getSettings(),
    repo.listResidents(),
    repo.listBookings(),
    repo.listCheckpoints(),
    repo.listPhotos(),
    repo.listAuditLogs(100),
    getNukiClient()
      .getLockHealth()
      .catch((err) => ({
        configured: true,
        mockMode: false,
        smartlockId: getConfig().NUKI_SMARTLOCK_ID || '',
        name: 'Unreachable Nuki Lock',
        online: false,
        batteryCharge: null,
        batteryCritical: false,
        keypadPaired: false,
        activeAuthCount: 0,
        stateName: `Error: ${String(err)}`,
      })),
    repo.listRegistrationRequests(),
    repo.listAccessCredentials(),
    repo.listResourceLoans(),
  ]);

  const sortedBookings = [...bookings].sort((a, b) => b.start_iso.localeCompare(a.start_iso));
  const now = new Date();
  const sortedLoans = [...resourceLoans].sort((a, b) => b.start_iso.localeCompare(a.start_iso));
  const stats = computeUsageStatsBundle({
    bookings,
    residents,
    photos,
    auditLogs,
    settings,
  });

  const registryCounts = {
    pendingRequests: requests.filter((r) => r.committee_status === 'pending').length,
    pendingProvisioning: credentials.filter(
      (c) => c.status === 'approved_to_provision' || c.status === 'pending_revocation'
    ).length,
  };
  const resourceCounts = {
    active: resourceLoans.filter((l) => isLoanActive(l)).length,
    overdue: resourceLoans.filter((l) => isLoanOverdue(l, now)).length,
  };

  return NextResponse.json(
    {
      demoMode: getConfig().DEMO_MODE,
      spreadsheetUrl: getConfig().GOOGLE_SPREADSHEET_ID
        ? `https://docs.google.com/spreadsheets/d/${getConfig().GOOGLE_SPREADSHEET_ID}/edit`
        : null,
      settings,
      residents,
      bookings: sortedBookings,
      resourceLoans: sortedLoans,
      checkpoints,
      photos,
      auditLogs,
      lockHealth,
      stats,
      registryCounts,
      resourceCounts,
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;
  const session = auth.session;

  const json = await req.json();
  const repo = getRepository();

  if (json?.type === 'settings') {
    const parsed = patchSettingsSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid settings' },
        { status: 400 }
      );
    }
    const updated = await repo.updateSettings(parsed.data.settings);
    await repo.appendAudit({
      timestamp: new Date().toISOString(),
      actor_id: session.resident_id,
      action: 'SETTINGS_UPDATED',
      booking_id: '',
      status: 'ok',
      details: `Updated keys: ${Object.keys(parsed.data.settings).join(', ')}`,
    });
    return NextResponse.json({ ok: true, settings: updated });
  }

  if (json?.type === 'resident') {
    const parsed = patchResidentSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid resident record' },
        { status: 400 }
      );
    }
    const incoming = parsed.data.resident;
    const previous = await repo.findResidentById(incoming.resident_id);

    // Committee members cannot change their own role/status (prevents self-restoration
    // and accidental self-lockout). Another admin must do it. SEC-02.
    if (
      incoming.resident_id === auth.resident.resident_id &&
      (incoming.role !== auth.resident.role || incoming.status !== auth.resident.status)
    ) {
      return NextResponse.json(
        { error: await serverText('errors.selfRoleChange') },
        { status: 400 }
      );
    }

    // Merge with previous record so optional trailing registry columns (J:O) are never silently wiped (P0 #2).
    const merged = previous ? { ...previous, ...incoming } : incoming;
    const saved = await repo.upsertResident(merged);

    // Suspending/deactivating a resident cancels future Club Room bookings, revokes Nuki PINs,
    // and queues active PalGate/intercom credentials for revocation. SEC-08.
    let revokedBookings = 0;
    if (previous && previous.status === 'active' && saved.status !== 'active') {
      revokedBookings = await suspendResidentAccess(auth.resident, saved.resident_id);
    }
    await repo.appendAudit({
      timestamp: new Date().toISOString(),
      actor_id: session.resident_id,
      action: 'RESIDENT_UPSERTED',
      booking_id: '',
      status: 'ok',
      details: `${saved.full_name} (Apt ${saved.apartment})`,
    });
    return NextResponse.json({ ok: true, resident: saved, revokedBookings });
  }

  return NextResponse.json({ error: 'Unsupported patch type' }, { status: 400 });
}

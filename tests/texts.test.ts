import { describe, it, expect } from 'vitest';
import { DEFAULT_TEXTS, formatText, mergeTexts } from '@/lib/i18n/texts';
import { validateBookingCandidate } from '@/lib/bookings/rules';
import { DEFAULT_SETTINGS, type Resident } from '@/lib/types';

describe('Externalized texts registry & overrides', () => {
  it('loads default Hebrew texts from config/texts.he.json and merges overrides', () => {
    expect(DEFAULT_TEXTS['home.title']).toBeTruthy();
    const merged = mergeTexts({ 'home.title': 'הזמנת אולם הדיירים' });
    expect(merged['home.title']).toBe('הזמנת אולם הדיירים');
    expect(merged['nav.calendar']).toBe(DEFAULT_TEXTS['nav.calendar']);
  });

  it('interpolates placeholders cleanly', () => {
    const out = formatText(DEFAULT_TEXTS, 'wizard.stepOf', { current: 2, total: 4 });
    expect(out).toBe('שלב 2 מתוך 4');
  });

  it('applies custom overridden error text inside booking validation rules', () => {
    const resident: Resident = {
      resident_id: 'R1',
      full_name: 'דנה',
      apartment: '4ב',
      email: 'dana@test.il',
      phone_e164: '+972501111111',
      role: 'resident',
      status: 'active',
      preferred_channel: 'email',
      notes: '',
    };
    const customTexts = mergeTexts({ 'errors.acceptRules': 'חובה לסמן אישור תקנון PDF!' });
    const res = validateBookingCandidate(
      {
        date: '2026-12-20',
        start_time: '18:00',
        end_time: '20:00',
        guests_count: 10,
        event_title: 'אירוע',
        accepted_rules: false,
      },
      resident,
      [],
      DEFAULT_SETTINGS,
      new Date('2026-12-01T10:00:00Z'),
      customTexts
    );
    expect(res.valid).toBe(false);
    expect(res.error).toBe('חובה לסמן אישור תקנון PDF!');
  });
});

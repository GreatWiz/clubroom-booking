import { describe, it, expect } from 'vitest';
import { formatNukiAuthName, generateNukiPin, isValidNukiPin } from '@/lib/nuki/pin';

describe('Nuki Keypad PIN generator', () => {
  it('validates Nuki PIN rules accurately', () => {
    expect(isValidNukiPin(482917)).toBe(true);
    expect(isValidNukiPin('999999')).toBe(true);
    expect(isValidNukiPin('123456')).toBe(false); // cannot start with 12
    expect(isValidNukiPin('482017')).toBe(false); // contains 0
    expect(isValidNukiPin('12345')).toBe(false); // too short
    expect(isValidNukiPin('1345678')).toBe(false); // too long
  });

  it('generates 5,000 valid PINs obeying every Nuki hardware constraint', () => {
    const existing = [345678, 918273, 555555];
    for (let i = 0; i < 5000; i++) {
      const pin = generateNukiPin(existing);
      expect(isValidNukiPin(pin)).toBe(true);
      expect(existing).not.toContain(pin);
    }
  });

  it('truncates authorization names to Nuki 20-character limit', () => {
    const name = formatNukiAuthName('Penthouse12B', '2026-12-15', '18:30');
    expect(name.length).toBeLessThanOrEqual(20);
    expect(name).toContain('AptPenthouse');
  });
});

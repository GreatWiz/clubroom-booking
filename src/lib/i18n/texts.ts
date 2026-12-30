import defaultTextsJson from '../../../config/texts.he.json';

export type TextMap = Record<string, string>;
export type TextKey = keyof typeof defaultTextsJson;

export const DEFAULT_TEXTS: Record<TextKey, string> = { ...defaultTextsJson };

export const TEXT_KEYS = Object.keys(DEFAULT_TEXTS) as TextKey[];

export function mergeTexts(overrides?: Record<string, string> | null): Record<string, string> {
  if (!overrides) return { ...DEFAULT_TEXTS };
  const merged: Record<string, string> = { ...DEFAULT_TEXTS };
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v === 'string' && v.length > 0) {
      merged[k] = v;
    }
  }
  return merged;
}

export function formatText(
  texts: Record<string, string>,
  key: TextKey | string,
  vars?: Record<string, string | number>
): string {
  const template = texts[key] ?? (DEFAULT_TEXTS as Record<string, string>)[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    vars[name] !== undefined ? String(vars[name]) : `{${name}}`
  );
}

export const TEXT_GROUP_LABELS: Record<string, string> = {
  app: 'כללי',
  nav: 'תפריט וניווט',
  hub: 'דף הבית — פורטל הבניין',
  login: 'מסך התחברות',
  home: 'לוח שנה ומסך ראשי',
  order: 'טופס הזמנה ותקנון',
  bookings: 'ההזמנות שלי ומפתח Nuki',
  resources: 'השאלת כיסאות ושימוש במקרר',
  wizard: 'אשף צילומי לפני ואחרי',
  admin: 'מסך ועד הבית',
  status: 'סטטוסים ותוויות',
  errors: 'הודעות שגיאה ואימות',
};

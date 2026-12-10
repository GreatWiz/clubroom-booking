import { getRepository } from '@/lib/sheets/repository';
import { formatText, mergeTexts, type TextKey } from '@/lib/i18n/texts';

/** Server-side text lookup honouring the committee's overrides (Texts sheet tab). */
export async function serverText(
  key: TextKey,
  vars?: Record<string, string | number>
): Promise<string> {
  const overrides = await getRepository()
    .getTexts()
    .catch(() => ({}));
  return formatText(mergeTexts(overrides), key, vars);
}

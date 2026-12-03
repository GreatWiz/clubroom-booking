'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { DEFAULT_TEXTS, formatText, mergeTexts, type TextKey } from '@/lib/i18n/texts';
import { apiFetch } from '@/lib/client/api';

interface TextsContextValue {
  texts: Record<string, string>;
  t: (key: TextKey | string, vars?: Record<string, string | number>) => string;
  refreshTexts: () => Promise<void>;
}

const TextsContext = createContext<TextsContextValue>({
  texts: DEFAULT_TEXTS,
  t: (key, vars) => formatText(DEFAULT_TEXTS, key, vars),
  refreshTexts: async () => {},
});

export function TextsProvider({ children }: { children: React.ReactNode }) {
  const [texts, setTexts] = useState<Record<string, string>>(DEFAULT_TEXTS);

  const refreshTexts = useCallback(async () => {
    try {
      const res = await apiFetch('/api/texts', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.texts) {
        setTexts(mergeTexts(data.texts));
      }
    } catch {
      // Fallback gracefully to bundled config/texts.he.json
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void refreshTexts();
    }, 0);
    return () => clearTimeout(id);
  }, [refreshTexts]);

  const t = useCallback(
    (key: TextKey | string, vars?: Record<string, string | number>) => formatText(texts, key, vars),
    [texts]
  );

  return (
    <TextsContext.Provider value={{ texts, t, refreshTexts }}>{children}</TextsContext.Provider>
  );
}

export function useTexts() {
  return useContext(TextsContext);
}

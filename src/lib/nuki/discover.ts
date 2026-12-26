export interface DiscoveredNukiLock {
  smartlockId: number;
  name: string;
  online: boolean;
  serverState: number;
  keypadPaired: boolean;
  batteryCharge: number | null;
  batteryCritical: boolean;
  recommendedMode: 'keypad_pin' | 'app_invite';
}

interface NukiSmartlockRaw {
  smartlockId: number;
  name?: string;
  serverState?: number;
  config?: { keypadPaired?: boolean; keypad2Paired?: boolean };
  state?: { batteryChargeState?: number; batteryCritical?: boolean };
}

/**
 * Queries Nuki Web API (`GET /smartlock`) with a bounded timeout and returns
 * structured lock metadata + recommended `nuki_mode` based on keypad pairing.
 */
export async function discoverNukiLocks(
  apiToken: string,
  options?: { timeoutMs?: number; fetchFn?: typeof fetch }
): Promise<DiscoveredNukiLock[]> {
  const token = apiToken.trim();
  if (!token) {
    throw new Error('Missing NUKI_API_TOKEN');
  }
  const timeoutMs = options?.timeoutMs ?? 10_000;
  const fetchFn = options?.fetchFn ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn('https://api.nuki.io/smartlock', {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Nuki API error (${res.status}): ${body.slice(0, 200)}`);
    }
    const raw = (await res.json()) as NukiSmartlockRaw[];
    if (!Array.isArray(raw)) return [];
    return raw.map((lock) => {
      const keypadPaired = Boolean(lock.config?.keypadPaired || lock.config?.keypad2Paired);
      const serverState = typeof lock.serverState === 'number' ? lock.serverState : -1;
      const batteryCharge =
        typeof lock.state?.batteryChargeState === 'number'
          ? lock.state.batteryChargeState
          : null;
      return {
        smartlockId: lock.smartlockId,
        name: lock.name || `Smart Lock ${lock.smartlockId}`,
        online: serverState === 0,
        serverState,
        keypadPaired,
        batteryCharge,
        batteryCritical: Boolean(lock.state?.batteryCritical),
        recommendedMode: keypadPaired ? 'keypad_pin' : 'app_invite',
      };
    });
  } finally {
    clearTimeout(timer);
  }
}

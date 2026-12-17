/**
 * The hub client.
 *
 * Two things it is responsible for beyond fetching:
 *
 *   1. **A command id on every state change** (rule 9). Generated here, kept
 *      with the request, and REUSED on retry — that is what makes a retry
 *      harmless rather than a second charge.
 *   2. **A durable outbox** (rule 11). A command that cannot be delivered is
 *      kept in localStorage and retried, and the counter is told plainly that
 *      something has not gone through. It does not disappear with the page.
 */

export type Json = Record<string, unknown>;

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly body: Json) {
    super(String(body.error ?? `HTTP ${status}`));
    this.name = 'ApiError';
  }
}

/** Not an error — the hub is unreachable. The caller must not assume failure. */
export class Unreachable extends Error {
  constructor() { super('hub unreachable'); this.name = 'Unreachable'; }
}

const OUTBOX_KEY = 'pos.outbox';
const DEVICE_KEY = 'pos.deviceToken';
const SESSION_KEY = 'pos.session';
const CURSOR_KEY = 'pos.cursor';

interface Pending { commandId: string; method: string; url: string; body: Json; at: number }

function readStore<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch { return fallback; }
}
function writeStore(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not fatal */ }
}

export const newCommandId = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export class Api {
  deviceToken: string | null = readStore<string | null>(DEVICE_KEY, null);
  session: string | null = readStore<string | null>(SESSION_KEY, null);

  /** Our own replay cursor. NOT EventSource's Last-Event-ID, which a page
   *  reload destroys — and a reload is what a sleeping tablet does. */
  cursor: number = readStore<number>(CURSOR_KEY, 0);

  onUnsentChange: ((count: number) => void) | null = null;
  onReachableChange: ((reachable: boolean) => void) | null = null;

  #reachable = true;
  #draining = false;

  get unsent(): Pending[] { return readStore<Pending[]>(OUTBOX_KEY, []); }
  private set unsent(v: Pending[]) {
    writeStore(OUTBOX_KEY, v);
    this.onUnsentChange?.(v.length);
  }

  setDeviceToken(t: string) { this.deviceToken = t; writeStore(DEVICE_KEY, t); }
  setSession(s: string | null) { this.session = s; writeStore(SESSION_KEY, s); }
  setCursor(n: number) { this.cursor = n; writeStore(CURSOR_KEY, n); }

  #headers(): HeadersInit {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.deviceToken) h['x-device-token'] = this.deviceToken;
    if (this.session) h['x-session'] = this.session;
    return h;
  }

  #setReachable(v: boolean) {
    if (this.#reachable !== v) { this.#reachable = v; this.onReachableChange?.(v); }
  }

  async get<T>(url: string): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url, { headers: this.#headers() });
    } catch { this.#setReachable(false); throw new Unreachable(); }
    this.#setReachable(true);
    const body = (await res.json().catch(() => ({}))) as Json;
    if (!res.ok) throw new ApiError(res.status, body);
    return body as T;
  }

  /**
   * A state-changing call.
   *
   * `queue: true` means the command is written to the durable outbox BEFORE
   * being attempted, so an unreachable hub leaves a record rather than a
   * silent loss. Deliberately NOT used for payment — money is never taken
   * optimistically; if the hub cannot be reached, the barista is told so and
   * nothing is recorded as paid.
   */
  /**
   * NOTE on command ids: if the caller does not supply one, a fresh id is
   * minted — which means a retry of the same logical action is a NEW command
   * and rule 9's protection does not apply to it. For anything that moves
   * money, the caller must mint the id once and pass the SAME one on retry.
   * `confirmPayment` in app.ts does exactly that.
   */
  async post<T>(url: string, body: Json = {}, opts: { queue?: boolean } = {}): Promise<T> {
    const commandId = (body.commandId as string) ?? newCommandId();
    const payload = { ...body, commandId };

    if (opts.queue) {
      this.unsent = [...this.unsent, { commandId, method: 'POST', url, body: payload, at: Date.now() }];
    }

    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers: this.#headers(), body: JSON.stringify(payload) });
    } catch {
      this.#setReachable(false);
      if (!opts.queue) throw new Unreachable();
      throw new Unreachable();
    }
    this.#setReachable(true);

    const out = (await res.json().catch(() => ({}))) as Json;
    if (!res.ok) {
      // A rejected command is settled, not pending. Keeping it in the outbox
      // would retry something the hub has already refused.
      if (opts.queue) this.unsent = this.unsent.filter((p) => p.commandId !== commandId);
      throw new ApiError(res.status, out);
    }
    if (opts.queue) this.unsent = this.unsent.filter((p) => p.commandId !== commandId);
    return out as T;
  }

  /**
   * Retry everything in the outbox.
   *
   * Each entry keeps its ORIGINAL command id, so a command that did in fact
   * arrive the first time is absorbed by the hub rather than applied twice.
   */
  async drain(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      for (const p of this.unsent) {
        try {
          const res = await fetch(p.url, {
            method: p.method, headers: this.#headers(), body: JSON.stringify(p.body),
          });
          // 403 is a settled refusal. 409 is settled EXCEPT for
          // command_in_flight, which means the hub is still working on it —
          // dropping that entry would discard a command that never ran and
          // tell the staff member nothing.
          let settled = res.ok || res.status === 403;
          if (res.status === 409) {
            const body = (await res.json().catch(() => ({}))) as Json;
            settled = body.error !== 'command_in_flight';
          }
          if (settled) {
            this.unsent = this.unsent.filter((x) => x.commandId !== p.commandId);
          }
        } catch { return; } // still unreachable; keep the rest for next time
      }
    } finally { this.#draining = false; }
  }

  clearSession() { this.setSession(null); }
}

export const api = new Api();

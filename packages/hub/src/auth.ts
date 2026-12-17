/**
 * Staff sign-in and role enforcement. Rule 14.
 *
 * Two things this file exists to guarantee:
 *   1. A PIN is never stored, logged or compared in plaintext.
 *   2. The HUB decides what a role may do. The screen hides what a staff
 *      member cannot do, but hiding is a courtesy, not the control —
 *      required test 12 calls the hub directly to prove it.
 */

import { hash, verify } from '@node-rs/argon2';
import type { Db } from './db/index.js';

export type Role = 'staff' | 'owner';

export interface Staff {
  readonly id: string;
  readonly shopId: string;
  readonly name: string;
  readonly role: Role;
}

/* ------------------------------------------------------------------ *
 * Lockout policy
 * ------------------------------------------------------------------ */

export const MAX_ATTEMPTS = 5;

/**
 * Backoff after repeated wrong attempts.
 *
 * Deliberately not exponential-to-the-moon. This is a coffee shop: a barista
 * who fat-fingers their PIN during a rush must not be locked out for an hour,
 * and the realistic threat is someone idly guessing at an unattended tablet,
 * not an offline brute force. The device is paired (rule 15) and on the shop
 * LAN, so a 10-minute cap is the right trade.
 */
export function lockoutMs(failedCount: number): number {
  if (failedCount < MAX_ATTEMPTS) return 0;
  const over = failedCount - MAX_ATTEMPTS;
  return Math.min(30_000 * 2 ** over, 10 * 60_000);
}

/* ------------------------------------------------------------------ *
 * PINs
 * ------------------------------------------------------------------ */

export async function hashPin(pin: string): Promise<string> {
  assertPinShape(pin);
  return hash(pin, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export function assertPinShape(pin: string): void {
  if (!/^\d{4,8}$/.test(pin)) {
    throw new Error('PIN must be 4 to 8 digits');
  }
  // Rejecting the obvious ones is worth more here than PIN length rules: the
  // prototype shipped 1234 and that is exactly what a real shop would pick.
  if (/^(\d)\1+$/.test(pin) || pin === '1234' || pin === '0000' || pin === '12345678') {
    throw new Error('That PIN is too easy to guess. Choose another.');
  }
}

export type SignInResult =
  | { ok: true; staff: Staff }
  | { ok: false; reason: 'unknown_pin' }
  | { ok: false; reason: 'locked'; until: number };

interface StaffRow {
  id: string; shop_id: string; name: string; role: Role;
  pin_hash: string; failed_count: number; locked_until: number | null; active: number;
}

/**
 * Sign in by PIN alone — no username. A barista with milk on their hands is
 * not typing an email address, and the device is already paired and on the
 * shop's own network.
 *
 * Consequence: the PIN identifies the person, so PINs must be unique within a
 * shop. `setPin` enforces that.
 *
 * Every candidate is checked even after a match is found, so the time taken
 * does not reveal how many staff exist or where in the list a PIN sits.
 */
export async function signIn(db: Db, shopId: string, pin: string, now: number): Promise<SignInResult> {
  const rows = db
    .prepare(`SELECT * FROM staff WHERE shop_id = ? AND active = 1`)
    .all(shopId) as StaffRow[];

  let matched: StaffRow | null = null;
  for (const row of rows) {
    let isMatch = false;
    try {
      isMatch = await verify(row.pin_hash, pin);
    } catch {
      isMatch = false;
    }
    if (isMatch && matched === null) matched = row;
  }

  if (matched === null) return { ok: false, reason: 'unknown_pin' };

  if (matched.locked_until !== null && matched.locked_until > now) {
    return { ok: false, reason: 'locked', until: matched.locked_until };
  }

  db.prepare(`UPDATE staff SET failed_count = 0, locked_until = NULL WHERE id = ?`).run(matched.id);
  return {
    ok: true,
    staff: { id: matched.id, shopId: matched.shop_id, name: matched.name, role: matched.role },
  };
}

/**
 * Record a failed attempt against the shop.
 *
 * Because sign-in is by PIN alone, a wrong PIN matches nobody, so there is no
 * individual account to count against. The counter is therefore per device,
 * held by the caller, and this records the shop-wide signal for the audit log.
 */
export function recordFailure(db: Db, shopId: string, deviceId: string, now: number): void {
  db.prepare(
    `INSERT INTO audit_log (id, shop_id, at, device_id, kind, subject_type, subject_id, reason)
     VALUES (?, ?, ?, ?, 'sign_in_failed', 'device', ?, 'wrong PIN')`,
  ).run(`af_${now}_${Math.random().toString(36).slice(2, 8)}`, shopId, now, deviceId, deviceId);
}

/* ------------------------------------------------------------------ *
 * Roles — enforced HERE, not in the screen
 * ------------------------------------------------------------------ */

/**
 * Actions that require the owner role.
 *
 * A deny-by-default list: an action absent from `STAFF_ALLOWED` and from this
 * set is refused. Adding a route should not silently grant permission.
 */
export const OWNER_ONLY = new Set([
  'product.create', 'product.update', 'product.remove',
  'price.change',
  'vat.create', 'vat.update',
  'staff.create', 'staff.update', 'staff.set_pin',
  'device.pair', 'device.revoke',
  'refund.create',
  'report.read', 'report.export',
  'day.close',
  'backup.restore',
]);

export const STAFF_ALLOWED = new Set([
  'order.open', 'order.add_line', 'order.remove_line', 'order.set_quantity',
  'order.set_customer', 'order.set_service', 'order.clear', 'order.repeat_last',
  'order.undo',
  'payment.take',
  'receipt.retry', 'receipt.resolve',
  'ticket.advance',
  'product.set_sold_out',   // staff must be able to say "we're out of oat milk"
  'day.open',
]);

export class Forbidden extends Error {
  constructor(public readonly action: string, public readonly role: Role) {
    super(`role ${role} may not perform ${action}`);
    this.name = 'Forbidden';
  }
}

export function may(role: Role, action: string): boolean {
  if (role === 'owner') return OWNER_ONLY.has(action) || STAFF_ALLOWED.has(action);
  return STAFF_ALLOWED.has(action);
}

/** Throws `Forbidden`. Called in the route handler, never only in the UI. */
export function authorise(role: Role, action: string): void {
  if (!may(role, action)) throw new Forbidden(action, role);
}

/* ------------------------------------------------------------------ *
 * Managing staff
 * ------------------------------------------------------------------ */

export async function setPin(
  db: Db, shopId: string, staffId: string, pin: string, now: number,
): Promise<void> {
  assertPinShape(pin);

  // PIN identifies the person, so it must be unique within the shop.
  const others = db
    .prepare(`SELECT pin_hash FROM staff WHERE shop_id = ? AND id <> ? AND active = 1`)
    .all(shopId, staffId) as Array<{ pin_hash: string }>;
  for (const o of others) {
    if (await verify(o.pin_hash, pin).catch(() => false)) {
      throw new Error('Another member of staff already uses that PIN. Choose another.');
    }
  }

  const pinHash = await hashPin(pin);
  db.prepare(`UPDATE staff SET pin_hash = ?, failed_count = 0, locked_until = NULL WHERE id = ?`)
    .run(pinHash, staffId);

  // Rule 17. Note what is NOT recorded: the PIN, old or new.
  db.prepare(
    `INSERT INTO audit_log (id, shop_id, at, staff_id, kind, subject_type, subject_id, reason)
     VALUES (?, ?, ?, ?, 'pin_change', 'staff', ?, 'PIN changed')`,
  ).run(`pc_${now}_${Math.random().toString(36).slice(2, 8)}`, shopId, now, staffId, staffId);
}

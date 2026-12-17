/**
 * Orders: numbering, lines, availability, undo.
 *
 * The rules this file is responsible for:
 *   rule 3  — an order line stores its own copy; menu changes never reach it
 *   rule 9  — every command carries a client id; replaying it is harmless
 *   rule 10 — the hub assigns order numbers
 *   rule 12 — undo reverses only its own action
 *   rule 13 — sold out or removed products cannot be added, ever
 */

import { ulid } from 'ulid';
import { createHash } from 'node:crypto';
import type { Db } from './db/index.js';
import { bani, mul, sum, type Bani } from '@pos/shared';

export type Service = 'takeaway' | 'sit_in';

/* ------------------------------------------------------------------ *
 * Rule 9 — idempotency
 * ------------------------------------------------------------------ */

export class CommandConflict extends Error {
  constructor(public readonly commandId: string) {
    super(`command ${commandId} was already used with a different request body`);
    this.name = 'CommandConflict';
  }
}

export class CommandInFlight extends Error {
  constructor(public readonly commandId: string) {
    super(`command ${commandId} is still in progress`);
    this.name = 'CommandInFlight';
  }
}

const hashBody = (body: unknown): string =>
  createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex');

/**
 * Run a state-changing command exactly once.
 *
 * Sending the same command id twice must have no extra effect: the second
 * call returns the first call's response rather than doing the work again.
 *
 * Three outcomes beyond "run it":
 *   - same id, same body, completed  -> replay the stored response
 *   - same id, same body, in flight  -> say so honestly. The caller is told
 *     the work is still happening; it is not given a placeholder and not
 *     told it failed. This is the double-tap-during-a-fiscal-round-trip case.
 *   - same id, DIFFERENT body        -> reject. That is a bug or an attack,
 *     not a retry, and quietly returning the old answer would hide it.
 */
export function runOnce<T>(
  db: Db,
  args: {
    commandId: string; shopId: string; deviceId: string; staffId: string | null;
    kind: string; body: unknown; now: number;
  },
  work: () => T,
): T {
  const existing = db
    .prepare(`SELECT request_hash, status, response_json FROM command_log WHERE id = ?`)
    .get(args.commandId) as { request_hash: string; status: string; response_json: string | null } | undefined;

  const bodyHash = hashBody(args.body);

  if (existing) {
    if (existing.request_hash !== bodyHash) throw new CommandConflict(args.commandId);
    if (existing.status === 'in_flight') throw new CommandInFlight(args.commandId);
    return JSON.parse(existing.response_json!) as T;
  }

  // Claim the id first. If two requests race, the UNIQUE primary key makes one
  // of them lose, and the loser is handled as a duplicate rather than doing
  // the work twice.
  try {
    db.prepare(
      `INSERT INTO command_log (id, shop_id, device_id, staff_id, kind, request_hash, status, received_at)
       VALUES (?, ?, ?, ?, ?, ?, 'in_flight', ?)`,
    ).run(args.commandId, args.shopId, args.deviceId, args.staffId, args.kind, bodyHash, args.now);
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw new CommandInFlight(args.commandId);
    throw e;
  }

  let result: T;
  try {
    result = work();
  } catch (e) {
    // Release the claim. Without this the id stays `in_flight` forever and
    // every later attempt — including a legitimate retry after the staff
    // member fixes whatever was wrong — is rejected as a duplicate.
    //
    // Deleting rather than marking failed is deliberate: the work did not
    // happen, so there is nothing to replay, and the same id retried later
    // should be treated as a first attempt.
    db.prepare(`DELETE FROM command_log WHERE id = ? AND status = 'in_flight'`).run(args.commandId);
    throw e;
  }

  db.prepare(`UPDATE command_log SET status = 'complete', response_json = ?, completed_at = ? WHERE id = ?`)
    .run(JSON.stringify(result ?? null), args.now, args.commandId);

  return result;
}

/* ------------------------------------------------------------------ *
 * Request validation
 * ------------------------------------------------------------------ */

export class BadRequest extends Error {
  constructor(public readonly field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = 'BadRequest';
  }
}

/**
 * A command id must be a real string.
 *
 * `command_log.id` is `TEXT PRIMARY KEY`, and SQLite — unlike every other
 * database — allows NULL in a non-INTEGER primary key. A client sending
 * `{"commandId": null}` would insert a fresh NULL-id row every time and
 * `WHERE id = NULL` would never match, bypassing rule 9 entirely.
 */
export function requireCommandId(v: unknown): string {
  if (typeof v !== 'string' || v.length < 8 || v.length > 64) {
    throw new BadRequest('commandId', 'must be a string of 8 to 64 characters');
  }
  return v;
}

/** A money amount from a client: a non-negative integer number of bani. */
export function requireBani(v: unknown, field: string, { min = 0 } = {}): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) {
    throw new BadRequest(field, `must be a whole number of bani, at least ${min}`);
  }
  if (v > 100_000_000) throw new BadRequest(field, 'is implausibly large');
  return v;
}

export function requireQuantity(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > 99) {
    throw new BadRequest('quantity', 'must be a whole number from 1 to 99');
  }
  return v;
}

export function requireOneOf<T extends string>(v: unknown, field: string, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) {
    throw new BadRequest(field, `must be one of ${allowed.join(', ')}`);
  }
  return v as T;
}

/** Options supplied by a device are never trusted for their surcharges. */
export function priceOptions(db: Db, raw: unknown): ChosenOption[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new BadRequest('options', 'must be a list');
  if (raw.length > 12) throw new BadRequest('options', 'too many');

  return raw.map((o) => {
    const id = (o as { id?: unknown })?.id;
    if (typeof id !== 'string') throw new BadRequest('options', 'each option needs an id');
    const row = db.prepare(
      `SELECT id, kind, name, surcharge_bani FROM option_choice WHERE id = ? AND removed_at IS NULL`,
    ).get(id) as { id: string; kind: 'size' | 'milk' | 'extra'; name: string; surcharge_bani: number } | undefined;
    if (!row) throw new BadRequest('options', `unknown option ${id}`);
    // The SURCHARGE comes from the database, never from the request. A device
    // that sends its own price is ignored rather than believed.
    return { kind: row.kind, id: row.id, name: row.name, surchargeBani: row.surcharge_bani };
  });
}

/* ------------------------------------------------------------------ *
 * Rule 10 — the hub assigns order numbers
 * ------------------------------------------------------------------ */

/**
 * Allocate the next order number for a business day.
 *
 * MUST be called inside the same transaction that inserts the order. The
 * prototype let each device infer the next number from what it had seen
 * (`if (o.num >= num) num = o.num + 1`), so two counters paying in the same
 * second produced the same number. Here the number comes from one place, and
 * `UNIQUE (shop_id, business_day_id, order_number)` makes a collision an
 * error rather than a silent duplicate.
 */
export function nextOrderNumber(db: Db, shopId: string, businessDayId: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(MAX(order_number), 0) + 1 AS n
         FROM "order" WHERE shop_id = ? AND business_day_id = ?`,
    )
    .get(shopId, businessDayId) as { n: number };
  return row.n;
}

/* ------------------------------------------------------------------ *
 * Rule 2 — VAT resolution against the business DATE
 * ------------------------------------------------------------------ */

export class NoVatRate extends Error {
  constructor(groupId: string, date: string) {
    super(`no VAT rate is in force for group ${groupId} on ${date}`);
    this.name = 'NoVatRate';
  }
}

/**
 * The rate in force for a group on a given business date.
 *
 * Future-dated rows are how a rate change is scheduled: a row starting next
 * month is simply not selected until then. There is no rate anywhere in this
 * codebase — they are owner settings confirmed by the accountant.
 */
export function vatRateOn(db: Db, vatGroupId: string, businessDate: string): number {
  const row = db
    .prepare(
      `SELECT rate_bp FROM vat_rate
        WHERE vat_group_id = ? AND starts_on <= ?
        ORDER BY starts_on DESC LIMIT 1`,
    )
    .get(vatGroupId, businessDate) as { rate_bp: number } | undefined;
  if (!row) throw new NoVatRate(vatGroupId, businessDate);
  return row.rate_bp;
}

/* ------------------------------------------------------------------ *
 * Rule 13 — availability, checked on the HUB
 * ------------------------------------------------------------------ */

export type Unavailable =
  | { reason: 'sold_out'; productId: string; name: string }
  | { reason: 'removed'; productId: string; name: string }
  | { reason: 'no_price'; productId: string; name: string }
  | { reason: 'no_vat_group'; productId: string; name: string }
  | { reason: 'vat_unconfirmed'; productId: string; name: string };

export interface AvailableProduct {
  id: string; name: string; vatGroupId: string; priceBani: Bani; options: string;
}

/**
 * Can this product be added right now?
 *
 * Checked here rather than trusted from the device, because a tablet with a
 * stale menu will cheerfully ask for something that sold out two minutes ago —
 * and Repeat last order asks for things chosen yesterday.
 */
export function checkAvailable(
  db: Db, productId: string, now: number,
): { ok: true; product: AvailableProduct } | { ok: false; problem: Unavailable } {
  const p = db
    .prepare(`SELECT id, name, vat_group_id, options, sold_out, removed_at FROM product WHERE id = ?`)
    .get(productId) as
    | { id: string; name: string; vat_group_id: string; options: string; sold_out: number; removed_at: number | null }
    | undefined;

  if (!p) return { ok: false, problem: { reason: 'removed', productId, name: productId } };
  if (p.removed_at !== null) return { ok: false, problem: { reason: 'removed', productId, name: p.name } };
  if (p.sold_out === 1) return { ok: false, problem: { reason: 'sold_out', productId, name: p.name } };
  if (!p.vat_group_id) return { ok: false, problem: { reason: 'no_vat_group', productId, name: p.name } };

  // Rule 2: the accountant confirms each VAT group. Until they have, the
  // product cannot be sold. Without this check, the placeholder groups the
  // hub seeds itself would quietly be used for real trading.
  const group = db.prepare(`SELECT confirmed_at FROM vat_group WHERE id = ?`).get(p.vat_group_id) as
    { confirmed_at: number | null } | undefined;
  if (!group || group.confirmed_at === null) {
    return { ok: false, problem: { reason: 'vat_unconfirmed', productId, name: p.name } };
  }

  const price = db
    .prepare(
      `SELECT price_bani FROM product_price
        WHERE product_id = ? AND starts_at <= ?
        ORDER BY starts_at DESC LIMIT 1`,
    )
    .get(productId, now) as { price_bani: number } | undefined;
  if (!price) return { ok: false, problem: { reason: 'no_price', productId, name: p.name } };

  return {
    ok: true,
    product: {
      id: p.id, name: p.name, vatGroupId: p.vat_group_id,
      priceBani: bani(price.price_bani), options: p.options,
    },
  };
}

/* ------------------------------------------------------------------ *
 * Rule 3 — the snapshot
 * ------------------------------------------------------------------ */

export interface ChosenOption {
  readonly kind: 'size' | 'milk' | 'extra';
  readonly id: string;
  readonly name: string;
  readonly surchargeBani: number;
}

export interface AddLineInput {
  readonly orderId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly options: readonly ChosenOption[];
  readonly note?: string;
}

export class NotAvailable extends Error {
  constructor(public readonly problem: Unavailable) {
    super(`${problem.name} is not available (${problem.reason})`);
    this.name = 'NotAvailable';
  }
}

export class OrderNotDraft extends Error {
  constructor(orderId: string, state: string) {
    super(`order ${orderId} is ${state}, not draft`);
    this.name = 'OrderNotDraft';
  }
}

/**
 * Add a line, taking a complete copy of everything that affects its price.
 *
 * After this returns, nothing about this line reads the live menu again —
 * not the price, not the name, not the VAT rate, not the surcharges. That is
 * rule 3, and required tests 1 and 2 exist to keep it true.
 */
export function addLine(db: Db, input: AddLineInput, now: number): { lineId: string; totalBani: Bani } {
  const order = db
    .prepare(`SELECT o.id, o.state, d.business_date
                FROM "order" o JOIN business_day d ON d.id = o.business_day_id
               WHERE o.id = ?`)
    .get(input.orderId) as { id: string; state: string; business_date: string } | undefined;
  if (!order) throw new Error(`no such order: ${input.orderId}`);
  if (order.state !== 'draft') throw new OrderNotDraft(input.orderId, order.state);

  const avail = checkAvailable(db, input.productId, now);
  if (!avail.ok) throw new NotAvailable(avail.problem);
  const product = avail.product;

  const rateBpValue = vatRateOn(db, product.vatGroupId, order.business_date);

  const surcharges = sum(input.options.map((o) => bani(o.surchargeBani)));
  const unitPrice = bani(product.priceBani + surcharges);
  const lineTotal = mul(unitPrice, input.quantity);

  const lineNumber = (
    db.prepare(`SELECT COALESCE(MAX(line_number), 0) + 1 AS n FROM order_line WHERE order_id = ?`)
      .get(input.orderId) as { n: number }
  ).n;

  const lineId = ulid();
  db.prepare(
    `INSERT INTO order_line (
       id, order_id, line_number, product_id, quantity,
       name_snapshot, unit_price_bani, options_snapshot,
       vat_group_snapshot, vat_rate_bp_snapshot, line_total_bani, note, added_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    lineId, input.orderId, lineNumber, input.productId, input.quantity,
    product.name, unitPrice, JSON.stringify(input.options),
    product.vatGroupId, rateBpValue, lineTotal, input.note ?? null, now,
  );

  return { lineId, totalBani: lineTotal };
}

/** The order total, from the stored line totals. Never recomputed from the menu. */
export function orderTotal(db: Db, orderId: string): Bani {
  const rows = db
    .prepare(`SELECT line_total_bani FROM order_line WHERE order_id = ? AND voided_at IS NULL`)
    .all(orderId) as Array<{ line_total_bani: number }>;
  return sum(rows.map((r) => bani(r.line_total_bani)));
}

/**
 * Change a line's quantity, keeping its snapshot.
 *
 * The screens originally did this as remove-then-re-add, which took a FRESH
 * snapshot from the live menu — so pressing minus on a line after the owner
 * changed the price silently re-priced it. That is exactly what rule 3
 * forbids, and it also meant a sold-out product could make the line vanish
 * when the re-add was refused.
 *
 * Here the stored `unit_price_bani` is reused and only the quantity and the
 * line total move.
 */
export function setQuantity(
  db: Db, orderId: string, lineId: string, quantity: number, now: number,
): { totalBani: Bani } {
  const order = db.prepare(`SELECT state FROM "order" WHERE id = ?`).get(orderId) as { state: string } | undefined;
  if (!order) throw new Error(`no such order: ${orderId}`);
  if (order.state !== 'draft') throw new OrderNotDraft(orderId, order.state);

  const line = db.prepare(
    `SELECT unit_price_bani FROM order_line WHERE id = ? AND order_id = ? AND voided_at IS NULL`,
  ).get(lineId, orderId) as { unit_price_bani: number } | undefined;
  if (!line) throw new Error(`no such line: ${lineId}`);

  db.prepare(`UPDATE order_line SET quantity = ?, line_total_bani = ? WHERE id = ?`)
    .run(quantity, mul(bani(line.unit_price_bani), quantity), lineId);

  void now;
  return { totalBani: orderTotal(db, orderId) };
}

/* ------------------------------------------------------------------ *
 * Rule 12 — undo
 * ------------------------------------------------------------------ */

export type UndoRefusal =
  | { reason: 'order_not_draft' }
  | { reason: 'already_undone' }
  | { reason: 'expired' }
  | { reason: 'superseded'; byLine: string };

export class UndoRefused extends Error {
  constructor(public readonly refusal: UndoRefusal) {
    super(`undo refused: ${refusal.reason}`);
    this.name = 'UndoRefused';
  }
}

export const UNDO_WINDOW_MS = 60_000;

/**
 * Void a line, recording how to put it back.
 *
 * Lines are voided, never deleted — a trigger enforces that. Void before
 * payment is an ordinary correction; after payment the order is no longer
 * draft and this refuses.
 */
export function removeLine(
  db: Db, orderId: string, lineId: string, commandId: string, now: number,
): { undoId: string } {
  const order = db.prepare(`SELECT state FROM "order" WHERE id = ?`).get(orderId) as { state: string } | undefined;
  if (!order) throw new Error(`no such order: ${orderId}`);
  if (order.state !== 'draft') throw new OrderNotDraft(orderId, order.state);

  db.prepare(`UPDATE order_line SET voided_at = ? WHERE id = ? AND order_id = ?`).run(now, lineId, orderId);

  const undoId = ulid();
  db.prepare(
    `INSERT INTO undoable_action (id, order_id, command_id, kind, inverse_json, affected_lines, created_at, expires_at)
     VALUES (?,?,?,'remove_line',?,?,?,?)`,
  ).run(
    undoId, orderId, commandId,
    JSON.stringify({ restoreLine: lineId }),
    JSON.stringify([lineId]),
    now, now + UNDO_WINDOW_MS,
  );
  return { undoId };
}

/**
 * Undo one specific action, by id.
 *
 * Three checks, in order. The first is the one the Phase 0 review caught
 * missing: without it, taking payment does not touch any line id, so undo on
 * a paid order would pass the "has anything else touched these lines" test
 * and mutate a finished sale — straight through rule 4.
 *
 * Actions are identified, not positional, so "remove A, add B, undo" restores
 * A and leaves B alone, and two removals are two independent undos rather
 * than one slot that the second silently overwrites (the prototype's bug).
 */
export function undo(db: Db, undoId: string, now: number): { restoredLine: string | null } {
  const a = db.prepare(`SELECT * FROM undoable_action WHERE id = ?`).get(undoId) as
    | { id: string; order_id: string; kind: string; inverse_json: string; affected_lines: string; expires_at: number; undone_at: number | null }
    | undefined;
  if (!a) throw new Error(`no such undoable action: ${undoId}`);

  // 1. The order must still be a draft.
  const order = db.prepare(`SELECT state FROM "order" WHERE id = ?`).get(a.order_id) as { state: string };
  if (order.state !== 'draft') throw new UndoRefused({ reason: 'order_not_draft' });

  // 2. Not already undone, not expired.
  if (a.undone_at !== null) throw new UndoRefused({ reason: 'already_undone' });
  if (a.expires_at < now) throw new UndoRefused({ reason: 'expired' });

  // 3. Nothing later touched the same lines.
  const affected = JSON.parse(a.affected_lines) as string[];
  const later = db
    .prepare(
      `SELECT id, affected_lines FROM undoable_action
        WHERE order_id = ? AND created_at > (SELECT created_at FROM undoable_action WHERE id = ?)
          AND undone_at IS NULL`,
    )
    .all(a.order_id, undoId) as Array<{ id: string; affected_lines: string }>;
  for (const l of later) {
    const theirs = JSON.parse(l.affected_lines) as string[];
    const clash = theirs.find((x) => affected.includes(x));
    if (clash) throw new UndoRefused({ reason: 'superseded', byLine: clash });
  }

  const inverse = JSON.parse(a.inverse_json) as { restoreLine?: string };
  let restored: string | null = null;
  if (inverse.restoreLine) {
    // Restore by identity. Reusing the original row is what makes "remove A,
    // re-add A, undo" merge back into one line instead of leaving two.
    db.prepare(`UPDATE order_line SET voided_at = NULL WHERE id = ?`).run(inverse.restoreLine);
    restored = inverse.restoreLine;
  }

  db.prepare(`UPDATE undoable_action SET undone_at = ? WHERE id = ?`).run(now, undoId);
  return { restoredLine: restored };
}

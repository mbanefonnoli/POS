/**
 * Taking payment, and issuing the receipt that follows it.
 *
 * Rule 6 is the spine of this file: the payment and the sale id are committed
 * to disk BEFORE the fiscal device is contacted. Everything else follows from
 * getting that boundary right.
 */

import { ulid } from 'ulid';
import type { Db } from './db/index.js';
import { orderTotal, runOnce } from './orders.js';
import {
  issueReceipt, resolveReceipt, recoveryActionFor,
  bani, sub, add, type Bani,
  type ReceiptRecord, type ReceiptStore, type AttemptRecord, type Resolution,
  type FiscalDevice, type FiscalSale, type ReceiptState, type IssueResult,
} from '@pos/shared';

/* ------------------------------------------------------------------ *
 * The receipt store, backed by SQLite
 * ------------------------------------------------------------------ */

export class SqliteReceiptStore implements ReceiptStore {
  constructor(private readonly db: Db, private readonly now: () => number) {}

  /** Compare-and-swap: only moves the row if it is still in `from`. */
  async setState(receiptId: string, from: ReceiptState, next: ReceiptState, note?: string): Promise<boolean> {
    const r = this.db.prepare(
      `UPDATE fiscal_receipt SET state = ?, resolution_note = COALESCE(?, resolution_note), updated_at = ?
        WHERE id = ? AND state = ?`,
    ).run(next, note ?? null, this.now(), receiptId, from);
    return r.changes === 1;
  }

  /**
   * Write the attempt AND the `sent` state in one transaction, durably,
   * before the caller transmits anything.
   *
   * better-sqlite3 is synchronous and the database is opened with
   * `synchronous = FULL`, so when this returns the bytes are on the disk.
   * That is what makes it safe to conclude, after a power cut, that a row
   * still reading `pending` never reached the device.
   */
  async commitAttempt(a: AttemptRecord, from: ReceiptState): Promise<boolean> {
    return this.db.transaction(() => {
      // Move the state FIRST, conditionally. If we do not win the swap, no
      // attempt row is written and nothing is transmitted — which is what
      // stops two concurrent requests printing two legal receipts.
      const moved = this.db.prepare(
        `UPDATE fiscal_receipt SET state = 'sent', updated_at = ? WHERE id = ? AND state = ?`,
      ).run(a.committedAt, a.receiptId, from);
      if (moved.changes !== 1) return false;

      this.db.prepare(
        `INSERT INTO fiscal_attempt
           (id, receipt_id, attempt_no, attempt_uuid, number_before, z_number_before, committed_at)
         VALUES (?,?,?,?,?,?,?)`,
      ).run(a.id, a.receiptId, a.attemptNo, a.attemptUuid, a.numberBefore, a.zNumberBefore, a.committedAt);
      return true;
    })();
  }

  async markTransmitted(attemptId: string, at: number): Promise<void> {
    this.db.prepare(`UPDATE fiscal_attempt SET transmitted_at = ? WHERE id = ?`).run(at, attemptId);
  }

  async recordOutcome(receiptId: string, r: Resolution): Promise<void> {
    const now = this.now();
    this.db.transaction(() => {
      if (r.kind === 'printed') {
        this.db.prepare(
          `UPDATE fiscal_receipt SET device_receipt_no = ?, printed_at = ?, updated_at = ?,
                                     resolution_note = ? WHERE id = ?`,
        ).run(r.receiptNumber, now, now, r.evidence, receiptId);
      } else {
        this.db.prepare(`UPDATE fiscal_receipt SET resolution_note = ?, updated_at = ? WHERE id = ?`)
          .run(r.evidence, now, receiptId);
      }
      this.db.prepare(
        `UPDATE fiscal_attempt SET outcome = ?, last_error = ?
          WHERE receipt_id = ? AND attempt_no = (SELECT MAX(attempt_no) FROM fiscal_attempt WHERE receipt_id = ?)`,
      ).run(r.kind, r.kind === 'printed' ? null : r.evidence, receiptId, receiptId);

      // Rule 17: a failed receipt is an audited event.
      if (r.kind !== 'printed') {
        const shop = this.db.prepare(
          `SELECT o.shop_id AS s FROM fiscal_receipt fr JOIN "order" o ON o.id = fr.order_id WHERE fr.id = ?`,
        ).get(receiptId) as { s: string } | undefined;
        if (shop) {
          this.db.prepare(
            `INSERT INTO audit_log (id, shop_id, at, kind, subject_type, subject_id, reason)
             VALUES (?,?,?,'fiscal_failure','fiscal_receipt',?,?)`,
          ).run(ulid(), shop.s, now, receiptId, r.evidence);
        }
      }
    })();
  }

  async nextAttemptNo(receiptId: string): Promise<number> {
    const row = this.db
      .prepare(`SELECT COALESCE(MAX(attempt_no), 0) + 1 AS n FROM fiscal_attempt WHERE receipt_id = ?`)
      .get(receiptId) as { n: number };
    return row.n;
  }

  async latestAttempt(receiptId: string): Promise<AttemptRecord | null> {
    const r = this.db
      .prepare(`SELECT * FROM fiscal_attempt WHERE receipt_id = ? ORDER BY attempt_no DESC LIMIT 1`)
      .get(receiptId) as
      | { id: string; receipt_id: string; attempt_no: number; attempt_uuid: string;
          number_before: number | null; z_number_before: number | null;
          committed_at: number; transmitted_at: number | null }
      | undefined;
    if (!r) return null;
    return {
      id: r.id, receiptId: r.receipt_id, attemptNo: r.attempt_no, attemptUuid: r.attempt_uuid,
      numberBefore: r.number_before, zNumberBefore: r.z_number_before,
      committedAt: r.committed_at, transmittedAt: r.transmitted_at,
    };
  }
}

/* ------------------------------------------------------------------ *
 * Taking payment — rule 6
 * ------------------------------------------------------------------ */

export interface TakePaymentInput {
  readonly orderId: string;
  readonly method: 'cash' | 'card';
  readonly tenderedBani?: number;   // cash only
  readonly tipBani?: number;
  readonly commandId: string;
  readonly deviceId: string;
  readonly staffId: string;
}

export class ShortPayment extends Error {
  constructor(public readonly due: Bani, public readonly tendered: Bani) {
    super(`tendered ${tendered} is less than ${due} due`);
    this.name = 'ShortPayment';
  }
}

export interface PaymentTaken {
  readonly paymentId: string;
  readonly receiptId: string;
  readonly totalBani: number;
  readonly tipBani: number;
  readonly changeBani: number;
}

/**
 * Capture payment and create the receipt and the barista ticket.
 *
 * The transaction boundary is exact and deliberate. Committed here:
 *   - the payment row
 *   - the fiscal_receipt in `payment_captured`
 *   - the ticket, so the drink can be made
 *   - the order marked `paid`
 *
 * NOT here: anything to do with the fiscal device. Rule 6 says the money is
 * durable before we speak to it, and that is also what makes required test 5
 * work — a power cut at any point after this leaves a recoverable sale and
 * exactly one payment.
 *
 * The ticket is created HERE rather than after the receipt resolves. A paper
 * jam must not stop a paid customer's drink being made.
 */
export function takePayment(db: Db, input: TakePaymentInput, now: number): PaymentTaken {
  const shopRow = db.prepare(`SELECT shop_id FROM "order" WHERE id = ?`).get(input.orderId) as
    | { shop_id: string } | undefined;
  if (!shopRow) throw new Error(`no such order: ${input.orderId}`);

  return runOnce(
    db,
    {
      commandId: input.commandId, shopId: shopRow.shop_id, deviceId: input.deviceId,
      staffId: input.staffId, kind: 'payment.take',
      body: { orderId: input.orderId, method: input.method, tendered: input.tenderedBani ?? null, tip: input.tipBani ?? 0 },
      now,
    },
    () => {
      const order = db.prepare(`SELECT state FROM "order" WHERE id = ?`).get(input.orderId) as { state: string };
      if (order.state !== 'draft') throw new Error(`order ${input.orderId} is ${order.state}, not draft`);

      const goods = orderTotal(db, input.orderId);
      const tip = bani(input.tipBani ?? 0);
      const due = add(goods, tip);

      let change: Bani = bani(0);
      if (input.method === 'cash') {
        const tendered = bani(input.tenderedBani ?? due);
        if (tendered < due) throw new ShortPayment(due, tendered);
        change = sub(tendered, due);
      }

      const paymentId = ulid();
      const receiptId = ulid();

      db.transaction(() => {
        db.prepare(
          `INSERT INTO payment (id, order_id, method, total_bani, tip_bani, tendered_bani, change_bani,
                                card_confirmed_by, taken_by, taken_at, command_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          paymentId, input.orderId, input.method, goods, tip,
          input.method === 'cash' ? (input.tenderedBani ?? due) : null,
          input.method === 'cash' ? change : null,
          input.method === 'card' ? input.staffId : null,
          input.staffId, now, input.commandId,
        );

        db.prepare(
          `INSERT INTO fiscal_receipt (id, order_id, payment_id, state, created_at, updated_at)
           VALUES (?,?,?,'payment_captured',?,?)`,
        ).run(receiptId, input.orderId, paymentId, now, now);

        // The drink can be made regardless of what the fiscal device does.
        db.prepare(`INSERT INTO ticket (id, order_id, state, created_at) VALUES (?,?,'new',?)`)
          .run(ulid(), input.orderId, now);

        db.prepare(`UPDATE "order" SET state = 'paid' WHERE id = ?`).run(input.orderId);

        emit(db, shopRow.shop_id, 'ticket.new', input.orderId, { orderId: input.orderId }, now);
      })();

      return { paymentId, receiptId, totalBani: goods, tipBani: tip, changeBani: change };
    },
  );
}

/* ------------------------------------------------------------------ *
 * Events — rule 16 by construction
 * ------------------------------------------------------------------ */

/**
 * Allowed keys in an event payload.
 *
 * An allowlist, not a scan. A Romanian first name is indistinguishable by
 * pattern from a product name or a note, so looking for "name-shaped" strings
 * either misses real leaks or fails constantly. Dropping everything not on
 * this list is the only version that actually holds.
 */
const EVENT_FIELDS = new Set([
  'orderId', 'orderNumber', 'ticketId', 'state', 'from', 'to', 'receiptId',
  'productId', 'soldOut', 'lineId', 'service', 'at', 'itemCount',
]);

export function emit(
  db: Db, shopId: string, kind: string, subjectId: string,
  payload: Record<string, unknown>, now: number, byStaff?: string,
): void {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (EVENT_FIELDS.has(k)) safe[k] = v;
  }
  db.prepare(
    `INSERT INTO shop_event (shop_id, kind, subject_id, payload_json, by_staff, at)
     VALUES (?,?,?,?,?,?)`,
  ).run(shopId, kind, subjectId, JSON.stringify(safe), byStaff ?? null, now);
}

/* ------------------------------------------------------------------ *
 * Issuing, and crash recovery — rules 7 and 8
 * ------------------------------------------------------------------ */

export function loadReceipt(db: Db, receiptId: string): ReceiptRecord {
  const r = db.prepare(`SELECT * FROM fiscal_receipt WHERE id = ?`).get(receiptId) as {
    id: string; order_id: string; state: ReceiptState; device_receipt_no: number | null;
    resolution_note: string | null;
  };
  const attempts = db.prepare(`SELECT COALESCE(MAX(attempt_no),0) n FROM fiscal_attempt WHERE receipt_id = ?`)
    .get(receiptId) as { n: number };
  return {
    id: r.id, orderId: r.order_id, state: r.state,
    deviceReceiptNo: r.device_receipt_no, attempts: attempts.n,
    lastError: null, resolutionNote: r.resolution_note,
  };
}

/** Build the fiscal sale from the order's SNAPSHOTS, never from the live menu. */
export function saleFor(db: Db, orderId: string): Omit<FiscalSale, 'attemptUuid'> {
  const order = db.prepare(`SELECT order_number FROM "order" WHERE id = ?`).get(orderId) as { order_number: number };
  const lines = db.prepare(
    `SELECT name_snapshot, quantity, unit_price_bani, vat_group_snapshot, vat_rate_bp_snapshot
       FROM order_line WHERE order_id = ? AND voided_at IS NULL ORDER BY line_number`,
  ).all(orderId) as Array<{
    name_snapshot: string; quantity: number; unit_price_bani: number;
    vat_group_snapshot: string; vat_rate_bp_snapshot: number;
  }>;
  const pay = db.prepare(`SELECT method, tendered_bani, total_bani FROM payment WHERE order_id = ?`)
    .get(orderId) as { method: 'cash' | 'card'; tendered_bani: number | null; total_bani: number };

  const groups = new Map<string, string>();
  for (const l of lines) {
    if (!groups.has(l.vat_group_snapshot)) {
      const g = db.prepare(`SELECT device_group FROM vat_group WHERE id = ?`).get(l.vat_group_snapshot) as
        | { device_group: string | null } | undefined;
      groups.set(l.vat_group_snapshot, g?.device_group ?? 'A');
    }
  }

  return {
    orderNumber: order.order_number,
    lines: lines.map((l) => ({
      name: l.name_snapshot,
      quantity: l.quantity,
      unitPrice: bani(l.unit_price_bani),
      taxGroup: groups.get(l.vat_group_snapshot)!,
      vatRateBp: l.vat_rate_bp_snapshot as never,
    })),
    payment: { method: pay.method, tendered: bani(pay.tendered_bani ?? pay.total_bani) },
  };
}

/**
 * One issue at a time per receipt.
 *
 * The compare-and-swap in the store is the structural guarantee; this is the
 * belt. Two tablets both resuming the same unresolved receipt after a restart
 * is a realistic trigger, and there is no reason to let them both talk to the
 * fiscal device and have one discover afterwards that it lost.
 */
const issuing = new Map<string, Promise<IssueResult>>();

export async function issueFor(
  db: Db, receiptId: string, device: FiscalDevice, now: () => number,
): Promise<IssueResult> {
  const running = issuing.get(receiptId);
  if (running) return running;

  const task = (async () => {
    const receipt = loadReceipt(db, receiptId);
    const sale = saleFor(db, receipt.orderId);
    return issueReceipt(receipt, sale, {
      device,
      store: new SqliteReceiptStore(db, now),
      newId: () => ulid(),
      newUuid: () => ulid(),
      now,
    });
  })();

  issuing.set(receiptId, task);
  try { return await task; } finally { issuing.delete(receiptId); }
}

export interface RecoveredSale {
  readonly receiptId: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly state: ReceiptState;
  readonly action: ReturnType<typeof recoveryActionFor>;
}

/**
 * Everything that must come back on screen after a restart. Rule 8.
 *
 * TWO queries, because a draft order has no fiscal_receipt row at all —
 * `payment_id` is NOT NULL there. Looking only at receipts would silently
 * discard every unpaid open order on every device after a power cut.
 */
export function unfinishedWork(db: Db, shopId: string): {
  openOrders: Array<{ id: string; orderNumber: number }>;
  unresolvedReceipts: RecoveredSale[];
} {
  const openOrders = db.prepare(
    `SELECT id, order_number AS orderNumber FROM "order"
      WHERE shop_id = ? AND state = 'draft' ORDER BY order_number`,
  ).all(shopId) as Array<{ id: string; orderNumber: number }>;

  const rows = db.prepare(
    `SELECT fr.id AS receiptId, fr.order_id AS orderId, fr.state, o.order_number AS orderNumber
       FROM fiscal_receipt fr JOIN "order" o ON o.id = fr.order_id
      WHERE o.shop_id = ? AND fr.state <> 'printed'
      ORDER BY o.order_number`,
  ).all(shopId) as Array<{ receiptId: string; orderId: string; state: ReceiptState; orderNumber: number }>;

  return {
    openOrders,
    unresolvedReceipts: rows.map((r) => ({ ...r, action: recoveryActionFor(r.state) })),
  };
}

/** The update gate. docs/00-architecture.md §4.4. */
export function safeToUpdate(db: Db, shopId: string): { safe: boolean; reason?: string } {
  const row = db.prepare(
    `SELECT count(*) AS n FROM fiscal_receipt fr JOIN "order" o ON o.id = fr.order_id
      WHERE o.shop_id = ? AND fr.state IN ('pending','sent','unknown','needs_human')`,
  ).get(shopId) as { n: number };
  if (row.n > 0) return { safe: false, reason: `${row.n} receipt(s) still unresolved` };
  return { safe: true };
}

export { resolveReceipt };

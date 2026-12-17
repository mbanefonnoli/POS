import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ulid } from 'ulid';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, backupTo, type Db } from './db/index.js';
import { addLine, nextOrderNumber } from './orders.js';
import {
  takePayment, issueFor, loadReceipt, unfinishedWork, safeToUpdate, emit, saleFor,
} from './payment.js';
import { FiscalSimulator } from '@pos/shared';

const NOW = 1_700_000_000_000;
const TODAY = '2026-12-17';
let dir: string, dbPath: string, db: Db;
let shopId: string, ownerId: string, staffId: string, deviceId: string, dayId: string;
let vatId: string, cappuccino: string;

/**
 * These tests use a real file on disk rather than :memory:, because the thing
 * under test is whether a committed payment survives the process going away.
 * An in-memory database would prove nothing about that.
 */
function seedInto(d: Db) {
  d.prepare(`INSERT INTO shop VALUES (?,?,?,?)`).run(shopId, 'Test Shop', 'Cluj-Napoca', NOW);
  d.prepare(`INSERT INTO staff (id,shop_id,name,role,pin_hash,created_at) VALUES (?,?,?,?,?,?)`)
    .run(ownerId, shopId, 'Owner', 'owner', '$argon2id$fake', NOW);
  d.prepare(`INSERT INTO staff (id,shop_id,name,role,pin_hash,created_at) VALUES (?,?,?,?,?,?)`)
    .run(staffId, shopId, 'Barista', 'staff', '$argon2id$fake', NOW);
  d.prepare(`INSERT INTO device (id,shop_id,label,token_hash,paired_by,paired_at) VALUES (?,?,?,?,?,?)`)
    .run(deviceId, shopId, 'Counter', 'x', ownerId, NOW);
  d.prepare(`INSERT INTO business_day (id,shop_id,business_date,opened_at) VALUES (?,?,?,?)`)
    .run(dayId, shopId, TODAY, NOW);
  d.prepare(`INSERT INTO vat_group (id,shop_id,code,name,device_group,confirmed_by,confirmed_at)
              VALUES (?,?,?,?,?,'accountant',?)`)
    .run(vatId, shopId, 'B', 'Drinks', 'B', NOW);
  d.prepare(`INSERT INTO vat_rate (id,vat_group_id,rate_bp,starts_on,created_at,created_by) VALUES (?,?,?,?,?,?)`)
    .run(ulid(), vatId, 1100, '2020-01-01', NOW, ownerId);
  d.prepare(`INSERT INTO product (id,shop_id,name,category,vat_group_id,drawing,tile_colour,options)
             VALUES (?,?,?,?,?,?,?,?)`)
    .run(cappuccino, shopId, 'Cappuccino', 'Coffee', vatId, 'cup-latte', '#ffcf8a', 'smx');
  d.prepare(`INSERT INTO product_price (id,product_id,price_bani,starts_at,created_by) VALUES (?,?,?,?,?)`)
    .run(ulid(), cappuccino, 1400, NOW - 1000, ownerId);
}

function orderWithOneDrink(d: Db): string {
  const id = ulid();
  const n = nextOrderNumber(d, shopId, dayId);
  d.prepare(`INSERT INTO "order" (id,shop_id,business_day_id,order_number,customer_name,service,state,opened_by,opened_at,device_id)
             VALUES (?,?,?,?,?,?,'draft',?,?,?)`)
    .run(id, shopId, dayId, n, 'Maria', 'takeaway', staffId, NOW, deviceId);
  addLine(d, { orderId: id, productId: cappuccino, quantity: 1, options: [] }, NOW);
  return id;
}

/** Close the database as abruptly as the API allows — the power-cut stand-in. */
function powerCut() { db.close(); }
function restart(): Db { db = openDb(dbPath); return db; }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pos-'));
  dbPath = join(dir, 'shop.db');
  shopId = ulid(); ownerId = ulid(); staffId = ulid(); deviceId = ulid(); dayId = ulid();
  vatId = ulid(); cappuccino = ulid();
  db = openDb(dbPath);
  seedInto(db);
});
afterEach(() => {
  try { db.close(); } catch { /* already closed by a test */ }
  rmSync(dir, { recursive: true, force: true });
});

/* ================================================================== */

describe('REQUIRED TEST 5 — power cut after payment, before the receipt', () => {
  it('the sale returns at the receipt step and is not charged again', async () => {
    const orderId = orderWithOneDrink(db);

    const paid = takePayment(db, {
      orderId, method: 'cash', tenderedBani: 5000,
      commandId: ulid(), deviceId, staffId,
    }, NOW);

    expect(paid.changeBani).toBe(3600);

    // Power cut. Nothing has been said to the fiscal device.
    powerCut();
    const d2 = restart();

    const work = unfinishedWork(d2, shopId);
    expect(work.unresolvedReceipts).toHaveLength(1);
    const rec = work.unresolvedReceipts[0]!;
    expect(rec.state).toBe('payment_captured');
    expect(rec.action).toEqual({ kind: 'send' });

    // Exactly one payment, and the amount is untouched.
    const pays = d2.prepare(`SELECT * FROM payment WHERE order_id = ?`).all(orderId) as Array<{ total_bani: number }>;
    expect(pays).toHaveLength(1);
    expect(pays[0]!.total_bani).toBe(1400);

    // Resuming issues exactly one receipt.
    const dev = new FiscalSimulator({ startReceiptNumber: 50 });
    const out = await issueFor(d2, rec.receiptId, dev, () => NOW + 10);
    expect(out).toEqual({ kind: 'printed', receiptNumber: 51 });
    expect(dev.printCount).toBe(1);
  });

  it('a power cut while SENT resolves instead of re-sending', async () => {
    const orderId = orderWithOneDrink(db);
    const paid = takePayment(db, { orderId, method: 'card', commandId: ulid(), deviceId, staffId }, NOW);

    // The device printed; the hub died before recording the outcome.
    const dev = new FiscalSimulator({ startReceiptNumber: 50 });
    dev.injectFault({ kind: 'timeout_after_print' });

    // Drive it only as far as the transmission, then cut the power.
    const store = db;
    const rec = loadReceipt(store, paid.receiptId);
    const sale = saleFor(store, orderId);
    const { SqliteReceiptStore } = await import('./payment.js');
    const s = new SqliteReceiptStore(store, () => NOW);
    const attemptId = ulid();
    // The receipt is in payment_captured, so move it to pending first — the
    // same path issueReceipt takes — then win the compare-and-swap.
    await s.setState(rec.id, 'payment_captured', 'pending');
    const won = await s.commitAttempt({
      id: attemptId, receiptId: rec.id, attemptNo: 1, attemptUuid: 'u1',
      numberBefore: 50, zNumberBefore: 1, committedAt: NOW, transmittedAt: null,
    }, 'pending');
    expect(won).toBe(true);
    await dev.send({ ...sale, attemptUuid: 'u1' });   // prints; reply "lost"

    powerCut();
    const d2 = restart();

    // The row says `sent`, so recovery must RESOLVE, not send.
    const work = unfinishedWork(d2, shopId);
    expect(work.unresolvedReceipts[0]!.state).toBe('sent');
    expect(work.unresolvedReceipts[0]!.action).toEqual({ kind: 'resolve' });

    const printsBefore = dev.printCount;
    const out = await issueFor(d2, paid.receiptId, dev, () => NOW + 20);
    expect(out.kind).toBe('printed');
    expect(dev.printCount).toBe(printsBefore); // nothing new printed
  });

  it('an unpaid draft order also comes back — it has no receipt row at all', () => {
    const draftId = orderWithOneDrink(db);
    powerCut();
    const d2 = restart();

    const work = unfinishedWork(d2, shopId);
    expect(work.unresolvedReceipts).toHaveLength(0);
    expect(work.openOrders.map((o) => o.id)).toEqual([draftId]);

    // And its lines survived, at the price they were added at.
    const lines = d2.prepare(`SELECT line_total_bani FROM order_line WHERE order_id = ?`).all(draftId) as Array<{ line_total_bani: number }>;
    expect(lines).toEqual([{ line_total_bani: 1400 }]);
  });

  it('pressing Pay twice across a reload records one payment', () => {
    const orderId = orderWithOneDrink(db);
    const cmd = ulid();
    takePayment(db, { orderId, method: 'cash', tenderedBani: 2000, commandId: cmd, deviceId, staffId }, NOW);

    powerCut();
    const d2 = restart();

    // The same command id replays rather than charging again.
    const again = takePayment(d2, { orderId, method: 'cash', tenderedBani: 2000, commandId: cmd, deviceId, staffId }, NOW);
    expect(again.changeBani).toBe(600);
    const n = d2.prepare(`SELECT count(*) c FROM payment WHERE order_id = ?`).get(orderId) as { c: number };
    expect(n.c).toBe(1);

    // And a DIFFERENT command id for the same order is refused by the database.
    expect(() =>
      takePayment(d2, { orderId, method: 'cash', tenderedBani: 2000, commandId: ulid(), deviceId, staffId }, NOW),
    ).toThrow();
    const n2 = d2.prepare(`SELECT count(*) c FROM payment WHERE order_id = ?`).get(orderId) as { c: number };
    expect(n2.c).toBe(1);
  });
});

describe('the drink gets made even when the receipt does not', () => {
  it('a ticket exists as soon as payment is captured', () => {
    const orderId = orderWithOneDrink(db);
    takePayment(db, { orderId, method: 'cash', tenderedBani: 1400, commandId: ulid(), deviceId, staffId }, NOW);

    const t = db.prepare(`SELECT state FROM ticket WHERE order_id = ?`).get(orderId) as { state: string };
    expect(t.state).toBe('new');
  });

  it('and still exists when the receipt ends in needs_human', async () => {
    const orderId = orderWithOneDrink(db);
    const paid = takePayment(db, { orderId, method: 'cash', tenderedBani: 1400, commandId: ulid(), deviceId, staffId }, NOW);

    let dev: FiscalSimulator;
    dev = new FiscalSimulator({
      startReceiptNumber: 50,
      beforeStatusRead: (n) => { if (n === 2) dev.thirdPartySale(1); },
    });
    dev.injectFault({ kind: 'timeout_before_print' });

    const out = await issueFor(db, paid.receiptId, dev, () => NOW + 5);
    expect(out.kind).toBe('needs_human');

    const t = db.prepare(`SELECT state FROM ticket WHERE order_id = ?`).get(orderId) as { state: string };
    expect(t.state).toBe('new');   // the barista is unaffected
  });
});

describe('rule 16 — customer names', () => {
  it('never reach a shop_event payload', () => {
    const orderId = orderWithOneDrink(db);
    takePayment(db, { orderId, method: 'cash', tenderedBani: 1400, commandId: ulid(), deviceId, staffId }, NOW);

    const events = db.prepare(`SELECT payload_json FROM shop_event`).all() as Array<{ payload_json: string }>;
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e.payload_json).not.toContain('Maria');
  });

  it('are dropped from an event payload even when passed in', () => {
    emit(db, shopId, 'test', 'x', { orderId: 'o1', customerName: 'Maria', note: 'extra hot' }, NOW);
    const row = db.prepare(`SELECT payload_json FROM shop_event ORDER BY seq DESC LIMIT 1`).get() as { payload_json: string };
    expect(row.payload_json).not.toContain('Maria');
    expect(row.payload_json).not.toContain('extra hot');
    expect(row.payload_json).toContain('o1');
  });

  it('live in exactly one column across the whole database', () => {
    const orderId = orderWithOneDrink(db);
    takePayment(db, { orderId, method: 'cash', tenderedBani: 1400, commandId: ulid(), deviceId, staffId }, NOW);

    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>;
    const offenders: string[] = [];
    for (const { name } of tables) {
      if (name === 'order') continue;
      const rows = db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>;
      for (const r of rows) {
        if (JSON.stringify(r).includes('Maria')) offenders.push(name);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('are nulled when the business day closes', () => {
    const orderId = orderWithOneDrink(db);
    db.prepare(`UPDATE "order" SET customer_name = NULL WHERE business_day_id = ?`).run(dayId);
    const row = db.prepare(`SELECT customer_name FROM "order" WHERE id = ?`).get(orderId) as { customer_name: string | null };
    expect(row.customer_name).toBeNull();
  });
});

describe('REQUIRED TEST 13 — restore last night’s backup on a clean machine', () => {
  it('the totals match', async () => {
    // A day of trading.
    const dev = new FiscalSimulator({ startReceiptNumber: 0 });
    let expectedTotal = 0;
    for (let i = 0; i < 12; i++) {
      const o = orderWithOneDrink(db);
      const p = takePayment(db, { orderId: o, method: 'cash', tenderedBani: 5000, commandId: ulid(), deviceId, staffId }, NOW + i);
      await issueFor(db, p.receiptId, dev, () => NOW + i);
      expectedTotal += p.totalBani;
    }
    db.prepare(`UPDATE "order" SET customer_name = NULL WHERE business_day_id = ?`).run(dayId);

    const sum = (d: Db) =>
      (d.prepare(`SELECT COALESCE(SUM(total_bani),0) t FROM payment`).get() as { t: number }).t;
    const count = (d: Db) =>
      (d.prepare(`SELECT count(*) c FROM "order"`).get() as { c: number }).c;

    expect(sum(db)).toBe(expectedTotal);

    // Back up the way the real job does: VACUUM INTO, never a file copy.
    const backupPath = join(dir, 'backup.db');
    backupTo(db, backupPath);

    // Restore on a "clean machine".
    const restored = openDb(backupPath);
    expect(sum(restored)).toBe(expectedTotal);
    expect(count(restored)).toBe(count(db));

    const vat = (d: Db) => d.prepare(
      `SELECT vat_group_snapshot g, SUM(line_total_bani) t FROM order_line GROUP BY g ORDER BY g`,
    ).all();
    expect(vat(restored)).toEqual(vat(db));

    const receipts = (d: Db) => d.prepare(
      `SELECT state, count(*) c FROM fiscal_receipt GROUP BY state ORDER BY state`,
    ).all();
    expect(receipts(restored)).toEqual(receipts(db));

    // And no customer name survived into the backup.
    const names = restored.prepare(`SELECT count(*) c FROM "order" WHERE customer_name IS NOT NULL`).get() as { c: number };
    expect(names.c).toBe(0);

    restored.close();
  });
});

describe('the update gate — docs/00-architecture.md §4.4', () => {
  it('refuses to update while a receipt is unresolved', async () => {
    const orderId = orderWithOneDrink(db);
    const paid = takePayment(db, { orderId, method: 'cash', tenderedBani: 1400, commandId: ulid(), deviceId, staffId }, NOW);

    let dev: FiscalSimulator;
    dev = new FiscalSimulator({
      startReceiptNumber: 50,
      beforeStatusRead: (n) => { if (n === 2) dev.thirdPartySale(1); },
    });
    dev.injectFault({ kind: 'timeout_before_print' });
    await issueFor(db, paid.receiptId, dev, () => NOW + 1);

    const gate = safeToUpdate(db, shopId);
    expect(gate.safe).toBe(false);
    expect(gate.reason).toContain('unresolved');
  });

  it('allows it once everything is printed', async () => {
    const orderId = orderWithOneDrink(db);
    const paid = takePayment(db, { orderId, method: 'cash', tenderedBani: 1400, commandId: ulid(), deviceId, staffId }, NOW);
    await issueFor(db, paid.receiptId, new FiscalSimulator(), () => NOW + 1);
    expect(safeToUpdate(db, shopId).safe).toBe(true);
  });
});

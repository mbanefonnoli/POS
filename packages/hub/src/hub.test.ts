import { describe, it, expect, beforeEach } from 'vitest';
import { ulid } from 'ulid';
import { openDb, type Db } from './db/index.js';
import {
  runOnce, nextOrderNumber, addLine, orderTotal, removeLine, undo,
  checkAvailable, vatRateOn, NotAvailable, UndoRefused, CommandConflict,
  OrderNotDraft, NoVatRate,
} from './orders.js';
import { signIn, setPin, hashPin, authorise, may, Forbidden, assertPinShape, lockoutMs } from './auth.js';

const NOW = 1_700_000_000_000;
const TODAY = '2026-12-17';

let db: Db;
let shopId: string, ownerId: string, staffId: string, deviceId: string, dayId: string;
let vatCoffee: string, cappuccino: string, croissant: string;

async function seed() {
  db = openDb(':memory:');
  shopId = ulid(); ownerId = ulid(); staffId = ulid(); deviceId = ulid(); dayId = ulid();
  vatCoffee = ulid(); cappuccino = ulid(); croissant = ulid();

  db.prepare(`INSERT INTO shop VALUES (?,?,?,?)`).run(shopId, 'Test Shop', 'Cluj-Napoca', NOW);

  const ownerPin = await hashPin('8371');
  const staffPin = await hashPin('5092');
  db.prepare(`INSERT INTO staff (id,shop_id,name,role,pin_hash,created_at) VALUES (?,?,?,?,?,?)`)
    .run(ownerId, shopId, 'Owner', 'owner', ownerPin, NOW);
  db.prepare(`INSERT INTO staff (id,shop_id,name,role,pin_hash,created_at) VALUES (?,?,?,?,?,?)`)
    .run(staffId, shopId, 'Barista', 'staff', staffPin, NOW);

  db.prepare(`INSERT INTO device (id,shop_id,label,token_hash,paired_by,paired_at) VALUES (?,?,?,?,?,?)`)
    .run(deviceId, shopId, 'Counter', 'x', ownerId, NOW);

  db.prepare(`INSERT INTO business_day (id,shop_id,business_date,opened_at) VALUES (?,?,?,?)`)
    .run(dayId, shopId, TODAY, NOW);

  // VAT rates here are ARBITRARY TEST VALUES. Real ones are owner settings
  // confirmed by the accountant; none is hard-coded in the product code.
  db.prepare(`INSERT INTO vat_group (id,shop_id,code,name,device_group,confirmed_by,confirmed_at)
              VALUES (?,?,?,?,?,'accountant',?)`)
    .run(vatCoffee, shopId, 'B', 'Drinks', 'B', NOW);
  db.prepare(`INSERT INTO vat_rate (id,vat_group_id,rate_bp,starts_on,created_at,created_by) VALUES (?,?,?,?,?,?)`)
    .run(ulid(), vatCoffee, 1100, '2020-01-01', NOW, ownerId);

  addProduct(cappuccino, 'Cappuccino', 1400);
  addProduct(croissant, 'Croissant', 1050);
}

function addProduct(id: string, name: string, price: number) {
  db.prepare(`INSERT INTO product (id,shop_id,name,category,vat_group_id,drawing,tile_colour,options)
              VALUES (?,?,?,?,?,?,?,?)`)
    .run(id, shopId, name, 'Coffee', vatCoffee, 'cup-latte', '#ffcf8a', 'smx');
  db.prepare(`INSERT INTO product_price (id,product_id,price_bani,starts_at,created_by) VALUES (?,?,?,?,?)`)
    .run(ulid(), id, price, NOW - 1000, ownerId);
}

/**
 * Create a real command_log row and return its id.
 *
 * Every state change goes through runOnce in production, so undoable_action
 * has a foreign key to command_log. Fabricating an id in a test would be
 * testing a path that cannot happen.
 */
function cmd(kind = 'order.remove_line'): string {
  const id = ulid();
  db.prepare(`INSERT INTO command_log (id,shop_id,device_id,staff_id,kind,request_hash,status,received_at)
              VALUES (?,?,?,?,?,'h','complete',?)`).run(id, shopId, deviceId, staffId, kind, NOW);
  return id;
}

function newOrder(state = 'draft'): string {
  const id = ulid();
  const n = nextOrderNumber(db, shopId, dayId);
  db.prepare(`INSERT INTO "order" (id,shop_id,business_day_id,order_number,service,state,opened_by,opened_at,device_id)
              VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, shopId, dayId, n, 'takeaway', state, staffId, NOW, deviceId);
  return id;
}

beforeEach(seed);

/* ================================================================== */

describe('REQUIRED TEST 1 — change a price while it is in an open order', () => {
  it('the order total does not change', () => {
    const o = newOrder();
    addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    expect(orderTotal(db, o)).toBe(1400);

    // Owner raises the menu price.
    db.prepare(`INSERT INTO product_price (id,product_id,price_bani,starts_at,created_by) VALUES (?,?,?,?,?)`)
      .run(ulid(), cappuccino, 1600, NOW, ownerId);

    expect(orderTotal(db, o)).toBe(1400);
    const line = db.prepare(`SELECT unit_price_bani, line_total_bani, name_snapshot FROM order_line WHERE order_id = ?`)
      .get(o) as { unit_price_bani: number; line_total_bani: number; name_snapshot: string };
    expect(line.unit_price_bani).toBe(1400);
    expect(line.line_total_bani).toBe(1400);

    // A NEW line added now gets the new price — both coexist in one order,
    // which is correct per rule 3 and worth asserting so nobody "fixes" it.
    addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW + 1);
    expect(orderTotal(db, o)).toBe(3000);
  });

  it('a VAT rate change does not re-rate an existing line', () => {
    const o = newOrder();
    addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    const before = db.prepare(`SELECT vat_rate_bp_snapshot FROM order_line WHERE order_id = ?`).get(o) as { vat_rate_bp_snapshot: number };
    expect(before.vat_rate_bp_snapshot).toBe(1100);

    db.prepare(`INSERT INTO vat_rate (id,vat_group_id,rate_bp,starts_on,created_at,created_by) VALUES (?,?,?,?,?,?)`)
      .run(ulid(), vatCoffee, 2100, '2020-01-02', NOW, ownerId);

    const after = db.prepare(`SELECT vat_rate_bp_snapshot FROM order_line WHERE order_id = ?`).get(o) as { vat_rate_bp_snapshot: number };
    expect(after.vat_rate_bp_snapshot).toBe(1100);
  });
});

describe('REQUIRED TEST 2 — remove a product from the menu while it is in an open order', () => {
  it('the line stays, priced and payable', () => {
    const o = newOrder();
    addLine(db, { orderId: o, productId: croissant, quantity: 2, options: [] }, NOW);
    expect(orderTotal(db, o)).toBe(2100);

    db.prepare(`UPDATE product SET removed_at = ? WHERE id = ?`).run(NOW, croissant);

    expect(orderTotal(db, o)).toBe(2100);
    const line = db.prepare(`SELECT name_snapshot FROM order_line WHERE order_id = ?`).get(o) as { name_snapshot: string };
    expect(line.name_snapshot).toBe('Croissant');
  });

  it('but it can no longer be added', () => {
    db.prepare(`UPDATE product SET removed_at = ? WHERE id = ?`).run(NOW, croissant);
    const o = newOrder();
    expect(() => addLine(db, { orderId: o, productId: croissant, quantity: 1, options: [] }, NOW))
      .toThrow(NotAvailable);
  });
});

describe('REQUIRED TEST 3 — undo reverses only its own action', () => {
  it('3a: remove A, add B, undo the removal -> both present', () => {
    const o = newOrder();
    const a = addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    const undoId = removeLine(db, o, a.lineId, cmd(), NOW + 1).undoId;
    const b = addLine(db, { orderId: o, productId: croissant, quantity: 1, options: [] }, NOW + 2);

    undo(db, undoId, NOW + 3);

    const live = db.prepare(`SELECT id FROM order_line WHERE order_id = ? AND voided_at IS NULL`).all(o) as Array<{ id: string }>;
    expect(live.map((r) => r.id).sort()).toEqual([a.lineId, b.lineId].sort());
    expect(orderTotal(db, o)).toBe(2450);
  });

  it('3b: remove A, remove B, undo the FIRST -> A returns, B stays removed', () => {
    // The prototype fails this: one toast slot, and clearTimeout() silently
    // discards the earlier undo.
    const o = newOrder();
    const a = addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    const b = addLine(db, { orderId: o, productId: croissant, quantity: 1, options: [] }, NOW + 1);

    const undoA = removeLine(db, o, a.lineId, cmd(), NOW + 2).undoId;
    removeLine(db, o, b.lineId, cmd(), NOW + 3);

    undo(db, undoA, NOW + 4);

    const live = db.prepare(`SELECT id FROM order_line WHERE order_id = ? AND voided_at IS NULL`).all(o) as Array<{ id: string }>;
    expect(live.map((r) => r.id)).toEqual([a.lineId]);
    expect(orderTotal(db, o)).toBe(1400);
  });

  it('3c: remove A, re-add A, undo -> the original line comes back, not a clone', () => {
    const o = newOrder();
    const a = addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    const undoId = removeLine(db, o, a.lineId, cmd(), NOW + 1).undoId;
    addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW + 2);

    undo(db, undoId, NOW + 3);

    const live = db.prepare(`SELECT id, quantity FROM order_line WHERE order_id = ? AND voided_at IS NULL`).all(o) as Array<{ id: string; quantity: number }>;
    // Two lines of one each — the restore is by identity, so the original row
    // returns rather than a duplicate being invented.
    expect(live).toHaveLength(2);
    expect(live.some((l) => l.id === a.lineId)).toBe(true);
    expect(orderTotal(db, o)).toBe(2800);
  });

  it('3d: remove A, pay, then undo -> REFUSED (rule 4)', () => {
    const o = newOrder();
    const a = addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    const undoId = removeLine(db, o, a.lineId, cmd(), NOW + 1).undoId;

    db.prepare(`UPDATE "order" SET state = 'paid' WHERE id = ?`).run(o);

    expect(() => undo(db, undoId, NOW + 2)).toThrow(UndoRefused);
    try { undo(db, undoId, NOW + 2); } catch (e) {
      expect((e as UndoRefused).refusal.reason).toBe('order_not_draft');
    }
  });

  it('refuses a second undo of the same action', () => {
    const o = newOrder();
    const a = addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    const undoId = removeLine(db, o, a.lineId, cmd(), NOW + 1).undoId;
    undo(db, undoId, NOW + 2);
    expect(() => undo(db, undoId, NOW + 3)).toThrow(UndoRefused);
  });

  it('refuses an expired undo', () => {
    const o = newOrder();
    const a = addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    const undoId = removeLine(db, o, a.lineId, cmd(), NOW + 1).undoId;
    expect(() => undo(db, undoId, NOW + 120_000)).toThrow(UndoRefused);
  });
});

describe('REQUIRED TEST 4 — repeat an order containing a sold-out item', () => {
  it('skips it and names it, and the check happens on the hub', () => {
    db.prepare(`UPDATE product SET sold_out = 1 WHERE id = ?`).run(croissant);

    const wanted = [cappuccino, croissant];
    const added: string[] = [];
    const skipped: string[] = [];
    const o = newOrder();

    for (const p of wanted) {
      const a = checkAvailable(db, p, NOW);
      if (a.ok) { addLine(db, { orderId: o, productId: p, quantity: 1, options: [] }, NOW); added.push(a.product.name); }
      else skipped.push(a.problem.name);
    }

    expect(added).toEqual(['Cappuccino']);
    expect(skipped).toEqual(['Croissant']);
    expect(orderTotal(db, o)).toBe(1400);
  });

  it('a device that asks for a sold-out product anyway is refused', () => {
    db.prepare(`UPDATE product SET sold_out = 1 WHERE id = ?`).run(croissant);
    const o = newOrder();
    expect(() => addLine(db, { orderId: o, productId: croissant, quantity: 1, options: [] }, NOW))
      .toThrow(NotAvailable);
  });
});

describe('REQUIRED TEST 8 — two counters sell at the same moment', () => {
  it('the order numbers differ, with no gap', () => {
    const numbers = new Set<number>();
    for (let i = 0; i < 50; i++) {
      const id = ulid();
      db.transaction(() => {
        const n = nextOrderNumber(db, shopId, dayId);
        db.prepare(`INSERT INTO "order" (id,shop_id,business_day_id,order_number,service,state,opened_by,opened_at,device_id)
                    VALUES (?,?,?,?,?,?,?,?,?)`)
          .run(id, shopId, dayId, n, 'takeaway', 'draft', staffId, NOW, deviceId);
        numbers.add(n);
      })();
    }
    expect(numbers.size).toBe(50);
    expect(Math.min(...numbers)).toBe(1);
    expect(Math.max(...numbers)).toBe(50);
  });

  it('the database refuses a duplicate number even if the allocator were wrong', () => {
    newOrder();
    expect(() =>
      db.prepare(`INSERT INTO "order" (id,shop_id,business_day_id,order_number,service,state,opened_by,opened_at,device_id)
                  VALUES (?,?,?,1,'takeaway','draft',?,?,?)`)
        .run(ulid(), shopId, dayId, staffId, NOW, deviceId),
    ).toThrow(/UNIQUE/);
  });
});

describe('REQUIRED TEST 11 — press Pay twice quickly', () => {
  const cmdArgs = (commandId: string, body: unknown) => ({
    commandId, shopId, deviceId, staffId, kind: 'payment.take', body, now: NOW,
  });

  it('the same command id twice does the work once and replays the answer', () => {
    const id = ulid();
    const body = { orderId: 'o1', method: 'cash', tendered: 5000 };
    let ran = 0;

    const first = runOnce(db, cmdArgs(id, body), () => { ran++; return { paymentId: 'p1' }; });
    const second = runOnce(db, cmdArgs(id, body), () => { ran++; return { paymentId: 'p2' }; });

    expect(ran).toBe(1);
    expect(first).toEqual({ paymentId: 'p1' });
    expect(second).toEqual({ paymentId: 'p1' });
  });

  it('the same id with a DIFFERENT body is rejected, not quietly replayed', () => {
    const id = ulid();
    runOnce(db, cmdArgs(id, { amount: 1000 }), () => ({ ok: true }));
    expect(() => runOnce(db, cmdArgs(id, { amount: 9999 }), () => ({ ok: true })))
      .toThrow(CommandConflict);
  });

  it('11c: a reload then Pay again with a FRESH id is stopped by the database', () => {
    // command_id UNIQUE does nothing here — the id is different. Only
    // UNIQUE(order_id) on payment prevents the second charge.
    const o = newOrder();
    const mk = (cmd: string) => {
      db.prepare(`INSERT INTO command_log (id,shop_id,device_id,staff_id,kind,request_hash,status,received_at)
                  VALUES (?,?,?,?,'payment.take','h','complete',?)`).run(cmd, shopId, deviceId, staffId, NOW);
      db.prepare(`INSERT INTO payment (id,order_id,method,total_bani,taken_by,taken_at,command_id)
                  VALUES (?,?,'cash',1400,?,?,?)`).run(ulid(), o, staffId, NOW, cmd);
    };
    mk(ulid());
    expect(() => mk(ulid())).toThrow(/UNIQUE/);
    const n = db.prepare(`SELECT count(*) c FROM payment WHERE order_id = ?`).get(o) as { c: number };
    expect(n.c).toBe(1);
  });
});

describe('REQUIRED TEST 12 — a staff PIN cannot change a price', () => {
  it('the hub refuses, not the screen', () => {
    expect(may('staff', 'price.change')).toBe(false);
    expect(() => authorise('staff', 'price.change')).toThrow(Forbidden);
    expect(may('owner', 'price.change')).toBe(true);
  });

  it('every owner-only action is refused for staff', () => {
    for (const action of [
      'product.create', 'product.update', 'product.remove', 'price.change',
      'vat.create', 'vat.update', 'staff.create', 'staff.set_pin',
      'device.pair', 'device.revoke', 'refund.create',
      'report.read', 'report.export', 'day.close', 'backup.restore',
    ]) {
      expect(() => authorise('staff', action)).toThrow(Forbidden);
      expect(() => authorise('owner', action)).not.toThrow();
    }
  });

  it('unknown actions are denied by default, for both roles', () => {
    expect(may('staff', 'something.invented')).toBe(false);
    expect(may('owner', 'something.invented')).toBe(false);
  });

  it('staff CAN do the things a barista needs', () => {
    for (const a of ['order.open', 'payment.take', 'ticket.advance', 'product.set_sold_out']) {
      expect(() => authorise('staff', a)).not.toThrow();
    }
  });
});

describe('rule 14 — PINs', () => {
  it('signs in with the right PIN and reports the role', async () => {
    const r = await signIn(db, shopId, '8371', NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.staff.role).toBe('owner');
  });

  it('rejects a wrong PIN', async () => {
    const r = await signIn(db, shopId, '1111', NOW);
    expect(r.ok).toBe(false);
  });

  it('never stores the PIN', () => {
    const rows = db.prepare(`SELECT pin_hash FROM staff`).all() as Array<{ pin_hash: string }>;
    for (const r of rows) {
      expect(r.pin_hash).not.toContain('8371');
      expect(r.pin_hash).not.toContain('5092');
      expect(r.pin_hash.startsWith('$argon2')).toBe(true);
    }
  });

  it('refuses guessable PINs, including the prototype demo PIN', () => {
    for (const bad of ['1234', '0000', '1111', '9999']) {
      expect(() => assertPinShape(bad)).toThrow();
    }
    expect(() => assertPinShape('abc')).toThrow();
    expect(() => assertPinShape('123')).toThrow();
    expect(() => assertPinShape('8371')).not.toThrow();
  });

  it('backs off after repeated wrong attempts but never locks the shop out for long', () => {
    expect(lockoutMs(1)).toBe(0);
    expect(lockoutMs(4)).toBe(0);
    expect(lockoutMs(5)).toBe(30_000);
    expect(lockoutMs(6)).toBe(60_000);
    expect(lockoutMs(50)).toBe(10 * 60_000); // capped — a rush must not be blocked
  });

  it('refuses a duplicate PIN within a shop, since the PIN identifies the person', async () => {
    await expect(setPin(db, shopId, staffId, '8371', NOW)).rejects.toThrow(/already uses that PIN/);
  });

  it('records a PIN change in the audit log, without the PIN', async () => {
    await setPin(db, shopId, staffId, '7246', NOW);
    const rows = db.prepare(`SELECT * FROM audit_log WHERE kind = 'pin_change'`).all() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain('7246');
  });
});

describe('rule 2 — VAT is a dated setting', () => {
  it('a future-dated rate does not affect today', () => {
    db.prepare(`INSERT INTO vat_rate (id,vat_group_id,rate_bp,starts_on,created_at,created_by) VALUES (?,?,?,?,?,?)`)
      .run(ulid(), vatCoffee, 2100, '2027-01-01', NOW, ownerId);
    expect(vatRateOn(db, vatCoffee, TODAY)).toBe(1100);
    expect(vatRateOn(db, vatCoffee, '2027-01-01')).toBe(2100);
    expect(vatRateOn(db, vatCoffee, '2026-12-31')).toBe(1100);
  });

  it('a product whose VAT group the accountant has not confirmed cannot be sold', () => {
    const g = ulid();
    db.prepare(`INSERT INTO vat_group (id,shop_id,code,name) VALUES (?,?,?,?)`).run(g, shopId, 'Y', 'Not signed off');
    db.prepare(`INSERT INTO vat_rate (id,vat_group_id,rate_bp,starts_on,created_at,created_by) VALUES (?,?,?,?,?,?)`)
      .run(ulid(), g, 1100, '2020-01-01', NOW, ownerId);
    const p = ulid();
    db.prepare(`INSERT INTO product (id,shop_id,name,category,vat_group_id,drawing,tile_colour) VALUES (?,?,?,?,?,?,?)`)
      .run(p, shopId, 'Unsigned', 'Coffee', g, 'cup-latte', '#fff');
    db.prepare(`INSERT INTO product_price (id,product_id,price_bani,starts_at,created_by) VALUES (?,?,?,?,?)`)
      .run(ulid(), p, 1000, NOW - 1, ownerId);

    const a = checkAvailable(db, p, NOW);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.problem.reason).toBe('vat_unconfirmed');

    const o = newOrder();
    expect(() => addLine(db, { orderId: o, productId: p, quantity: 1, options: [] }, NOW)).toThrow(NotAvailable);

    // Once the accountant signs it off, it sells.
    db.prepare(`UPDATE vat_group SET confirmed_by = 'accountant', confirmed_at = ? WHERE id = ?`).run(NOW, g);
    expect(checkAvailable(db, p, NOW).ok).toBe(true);
  });

  it('a product cannot be sold with no rate in force', () => {
    const g = ulid();
    db.prepare(`INSERT INTO vat_group (id,shop_id,code,name,confirmed_by,confirmed_at) VALUES (?,?,?,?,'accountant',?)`)
      .run(g, shopId, 'Z', 'No rate yet', NOW);
    const p = ulid();
    db.prepare(`INSERT INTO product (id,shop_id,name,category,vat_group_id,drawing,tile_colour) VALUES (?,?,?,?,?,?,?)`)
      .run(p, shopId, 'Mystery', 'Coffee', g, 'cup-latte', '#fff');
    db.prepare(`INSERT INTO product_price (id,product_id,price_bani,starts_at,created_by) VALUES (?,?,?,?,?)`)
      .run(ulid(), p, 1000, NOW - 1, ownerId);

    const o = newOrder();
    expect(() => addLine(db, { orderId: o, productId: p, quantity: 1, options: [] }, NOW)).toThrow(NoVatRate);
  });

  it('a product with no VAT group cannot even be created', () => {
    expect(() =>
      db.prepare(`INSERT INTO product (id,shop_id,name,category,drawing,tile_colour) VALUES (?,?,?,?,?,?)`)
        .run(ulid(), shopId, 'No VAT', 'Coffee', 'cup-latte', '#fff'),
    ).toThrow();
  });
});

describe('rule 4 — finished sales are never edited or deleted', () => {
  it('a payment row cannot be updated or deleted, even by direct SQL', () => {
    const o = newOrder();
    const cmd = ulid();
    db.prepare(`INSERT INTO command_log (id,shop_id,device_id,staff_id,kind,request_hash,status,received_at)
                VALUES (?,?,?,?,'payment.take','h','complete',?)`).run(cmd, shopId, deviceId, staffId, NOW);
    const pid = ulid();
    db.prepare(`INSERT INTO payment (id,order_id,method,total_bani,taken_by,taken_at,command_id)
                VALUES (?,?,'cash',1400,?,?,?)`).run(pid, o, staffId, NOW, cmd);

    expect(() => db.prepare(`UPDATE payment SET total_bani = 1 WHERE id = ?`).run(pid)).toThrow(/immutable/);
    expect(() => db.prepare(`DELETE FROM payment WHERE id = ?`).run(pid)).toThrow(/cannot be deleted/);
  });

  it('lines of a paid order are frozen', () => {
    const o = newOrder();
    const a = addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    db.prepare(`UPDATE "order" SET state = 'paid' WHERE id = ?`).run(o);
    expect(() => db.prepare(`UPDATE order_line SET quantity = 99 WHERE id = ?`).run(a.lineId))
      .toThrow(/immutable/);
  });

  it('order lines are voided, never deleted', () => {
    const o = newOrder();
    const a = addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW);
    expect(() => db.prepare(`DELETE FROM order_line WHERE id = ?`).run(a.lineId)).toThrow(/voided, never deleted/);
  });

  it('the audit log is append-only', () => {
    db.prepare(`INSERT INTO audit_log (id,shop_id,at,kind,subject_type,subject_id) VALUES (?,?,?,?,?,?)`)
      .run('a1', shopId, NOW, 'price_change', 'product', cappuccino);
    expect(() => db.prepare(`UPDATE audit_log SET reason = 'x' WHERE id = 'a1'`).run()).toThrow(/append-only/);
    expect(() => db.prepare(`DELETE FROM audit_log WHERE id = 'a1'`).run()).toThrow(/append-only/);
  });

  it('a printed receipt cannot change state', () => {
    const o = newOrder();
    const cmd = ulid();
    db.prepare(`INSERT INTO command_log (id,shop_id,device_id,staff_id,kind,request_hash,status,received_at)
                VALUES (?,?,?,?,'payment.take','h','complete',?)`).run(cmd, shopId, deviceId, staffId, NOW);
    const pid = ulid();
    db.prepare(`INSERT INTO payment (id,order_id,method,total_bani,taken_by,taken_at,command_id)
                VALUES (?,?,'cash',1400,?,?,?)`).run(pid, o, staffId, NOW, cmd);
    const rid = ulid();
    db.prepare(`INSERT INTO fiscal_receipt (id,order_id,payment_id,state,created_at,updated_at)
                VALUES (?,?,?,'printed',?,?)`).run(rid, o, pid, NOW, NOW);

    expect(() => db.prepare(`UPDATE fiscal_receipt SET state = 'pending' WHERE id = ?`).run(rid))
      .toThrow(/printed receipt cannot change state/);
  });

  it('a line cannot be added to a paid order', () => {
    const o = newOrder();
    db.prepare(`UPDATE "order" SET state = 'paid' WHERE id = ?`).run(o);
    expect(() => addLine(db, { orderId: o, productId: cappuccino, quantity: 1, options: [] }, NOW))
      .toThrow(OrderNotDraft);
  });
});

describe('rule 3 — options are snapshotted too', () => {
  it('a surcharge change does not reprice an existing line', () => {
    const o = newOrder();
    addLine(db, {
      orderId: o, productId: cappuccino, quantity: 1,
      options: [
        { kind: 'size', id: 's3', name: 'Large', surchargeBani: 300 },
        { kind: 'milk', id: 'm2', name: 'Oat', surchargeBani: 300 },
      ],
    }, NOW);

    expect(orderTotal(db, o)).toBe(2000);

    const snap = db.prepare(`SELECT options_snapshot FROM order_line WHERE order_id = ?`).get(o) as { options_snapshot: string };
    const parsed = JSON.parse(snap.options_snapshot) as Array<{ name: string; surchargeBani: number }>;
    expect(parsed.map((p) => p.name)).toEqual(['Large', 'Oat']);
    expect(parsed[0]!.surchargeBani).toBe(300);
  });
});

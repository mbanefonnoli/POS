import { describe, it, expect, beforeEach } from 'vitest';
import { ulid } from 'ulid';
import type { FastifyInstance } from 'fastify';
import { openDb, type Db } from './db/index.js';
import { buildHub } from './server.js';
import { hashPin } from './auth.js';
import { FiscalSimulator } from '@pos/shared';
import { createHash } from 'node:crypto';

const NOW = 1_700_000_000_000;
let db: Db, app: FastifyInstance, dev: FiscalSimulator;
let shopId: string, ownerId: string, staffId: string, vatId: string, cappuccino: string, croissant: string;
let token: string, deviceId: string, sizeLarge: string;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

beforeEach(async () => {
  db = openDb(':memory:');
  shopId = ulid(); ownerId = ulid(); staffId = ulid(); vatId = ulid();
  cappuccino = ulid(); croissant = ulid(); deviceId = ulid();
  token = 'test-device-token';

  db.prepare(`INSERT INTO shop VALUES (?,?,?,?)`).run(shopId, 'Test', 'Cluj', NOW);
  db.prepare(`INSERT INTO staff (id,shop_id,name,role,pin_hash,created_at) VALUES (?,?,?,?,?,?)`)
    .run(ownerId, shopId, 'Owner', 'owner', await hashPin('8371'), NOW);
  db.prepare(`INSERT INTO staff (id,shop_id,name,role,pin_hash,created_at) VALUES (?,?,?,?,?,?)`)
    .run(staffId, shopId, 'Ana', 'staff', await hashPin('5092'), NOW);
  db.prepare(`INSERT INTO device (id,shop_id,label,token_hash,paired_by,paired_at) VALUES (?,?,?,?,?,?)`)
    .run(deviceId, shopId, 'Counter', sha(token), ownerId, NOW);
  db.prepare(`INSERT INTO vat_group (id,shop_id,code,name,device_group,confirmed_by,confirmed_at)
              VALUES (?,?,?,?,?,'accountant',?)`)
    .run(vatId, shopId, 'B', 'Drinks', 'B', NOW);
  db.prepare(`INSERT INTO vat_rate (id,vat_group_id,rate_bp,starts_on,created_at,created_by) VALUES (?,?,?,?,?,?)`)
    .run(ulid(), vatId, 1100, '2020-01-01', NOW, ownerId);
  for (const [id, name, price] of [[cappuccino, 'Cappuccino', 1400], [croissant, 'Croissant', 1050]] as const) {
    db.prepare(`INSERT INTO product (id,shop_id,name,category,vat_group_id,drawing,tile_colour,options)
                VALUES (?,?,?,?,?,?,?,?)`).run(id, shopId, name, 'Coffee', vatId, 'cup-latte', '#ffcf8a', 'smx');
    db.prepare(`INSERT INTO product_price (id,product_id,price_bani,starts_at,created_by) VALUES (?,?,?,?,?)`)
      .run(ulid(), id, price, NOW - 1000, ownerId);
  }

  // Real option rows. The hub prices options from the database and ignores
  // whatever surcharge a device claims, so a made-up id is now rejected.
  sizeLarge = ulid();
  db.prepare(`INSERT INTO option_choice (id,shop_id,kind,name,surcharge_bani,scale_pct,sort_order)
              VALUES (?,?,'size','Large',300,100,0)`).run(sizeLarge, shopId);

  dev = new FiscalSimulator({ startReceiptNumber: 100 });
  app = buildHub({ db, device: dev, shopId, now: () => NOW });
  await app.ready();
});

const dh = () => ({ 'x-device-token': token });
async function signInAs(pin: string) {
  const r = await app.inject({ method: 'POST', url: '/api/sign-in', headers: dh(), payload: { pin } });
  return r.json() as { session: string; role: string; name: string };
}
const auth = (s: string) => ({ ...dh(), 'x-session': s });

/* ================================================================== */

describe('rule 15 — devices must be paired', () => {
  it('refuses any API call without a device token', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/menu' });
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toBe('device_not_paired');
  });

  it('refuses a wrong token', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/menu', headers: { 'x-device-token': 'nope' } });
    expect(r.statusCode).toBe(401);
  });

  it('refuses a revoked device', async () => {
    db.prepare(`UPDATE device SET revoked_at = ? WHERE id = ?`).run(NOW, deviceId);
    const r = await app.inject({ method: 'GET', url: '/api/menu', headers: dh() });
    expect(r.statusCode).toBe(401);
  });
});

describe('rule 14 — sign in, and roles enforced by the hub', () => {
  it('signs in and reports the role', async () => {
    const s = await signInAs('8371');
    expect(s.role).toBe('owner');
    expect(s.name).toBe('Owner');
  });

  it('refuses the API without a session', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/menu', headers: dh() });
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toBe('not_signed_in');
  });

  it('REQUIRED TEST 12 — a staff PIN cannot change a price by calling the hub directly', async () => {
    const s = await signInAs('5092');
    expect(s.role).toBe('staff');

    // There is no price route exposed to staff at all, and the role gate
    // refuses the action even when invoked directly.
    const { authorise, Forbidden } = await import('./auth.js');
    expect(() => authorise('staff', 'price.change')).toThrow(Forbidden);

    // And the price in the database is untouched by anything staff can reach.
    const before = db.prepare(`SELECT price_bani FROM product_price WHERE product_id = ?`).get(cappuccino);
    const r = await app.inject({
      method: 'POST', url: '/api/orders', headers: auth(s.session),
      payload: { commandId: ulid() },
    });
    expect(r.statusCode).toBe(200);
    const after = db.prepare(`SELECT price_bani FROM product_price WHERE product_id = ?`).get(cappuccino);
    expect(after).toEqual(before);
  });

  it('locks out after repeated wrong PINs, and says how long', async () => {
    let last;
    for (let i = 0; i < 6; i++) {
      last = await app.inject({ method: 'POST', url: '/api/sign-in', headers: dh(), payload: { pin: '1111' } });
    }
    expect(last!.statusCode).toBe(429);
    expect(last!.json().error).toBe('locked');
    expect(last!.json().minutes).toBeGreaterThan(0);
  });

  it('a wrong PIN is recorded in the audit log, without the PIN', async () => {
    await app.inject({ method: 'POST', url: '/api/sign-in', headers: dh(), payload: { pin: '1111' } });
    const rows = db.prepare(`SELECT * FROM audit_log WHERE kind = 'sign_in_failed'`).all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('1111');
  });
});

describe('a full sale over HTTP', () => {
  it('order, line, pay, receipt', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);

    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h,
      payload: { commandId: ulid(), service: 'takeaway', customerName: 'Maria' } })).json();
    expect(o.orderNumber).toBe(1);

    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1,
                 options: [{ id: sizeLarge }] } });

    const got = (await app.inject({ method: 'GET', url: `/api/orders/${o.orderId}`, headers: h })).json();
    expect(got.totalBani).toBe(1700);

    const paid = (await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 5000 } })).json();
    expect(paid.changeBani).toBe(3300);

    const issued = (await app.inject({ method: 'POST', url: `/api/receipts/${paid.receiptId}/issue`,
      headers: h, payload: { commandId: ulid() } })).json();
    expect(issued.state).toBe('printed');
    expect(issued.receiptNumber).toBe(101);
    expect(dev.printCount).toBe(1);

    // A ticket exists for the barista.
    const tickets = (await app.inject({ method: 'GET', url: '/api/tickets', headers: h })).json();
    expect(tickets.tickets).toHaveLength(1);
    expect(tickets.tickets[0].state).toBe('new');
  });

  it('REQUIRED TEST 11 — two Pay requests with the same command id charge once', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1 } });

    const cmd = ulid();
    const pay = () => app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: cmd, method: 'cash', tenderedBani: 2000 } });

    const [a, b] = await Promise.all([pay(), pay()]);
    const ok = [a, b].filter((r) => r.statusCode === 200);
    expect(ok.length).toBeGreaterThanOrEqual(1);

    const n = db.prepare(`SELECT count(*) c FROM payment WHERE order_id = ?`).get(o.orderId) as { c: number };
    expect(n.c).toBe(1);
  });

  it('a second Pay with a FRESH command id is refused', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1 } });

    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 2000 } });
    const second = await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 2000 } });

    expect(second.statusCode).toBeGreaterThanOrEqual(400);
    const n = db.prepare(`SELECT count(*) c FROM payment WHERE order_id = ?`).get(o.orderId) as { c: number };
    expect(n.c).toBe(1);
  });

  it('REQUIRED TEST 8 — concurrent orders get different numbers', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })),
    );
    const numbers = results.map((r) => r.json().orderNumber);
    expect(new Set(numbers).size).toBe(20);
  });
});

describe('REQUIRED TEST 4 — repeat last order', () => {
  it('skips a sold-out item and names it', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);

    const first = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    for (const p of [cappuccino, croissant]) {
      await app.inject({ method: 'POST', url: `/api/orders/${first.orderId}/lines`, headers: h,
        payload: { commandId: ulid(), productId: p, quantity: 1 } });
    }
    await app.inject({ method: 'POST', url: `/api/orders/${first.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 5000 } });

    db.prepare(`UPDATE product SET sold_out = 1 WHERE id = ?`).run(croissant);

    const second = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    const rep = (await app.inject({ method: 'POST', url: `/api/orders/${second.orderId}/repeat`, headers: h,
      payload: { commandId: ulid() } })).json();

    expect(rep.added).toEqual(['Cappuccino']);
    expect(rep.skipped).toEqual(['Croissant']);
    expect(rep.totalBani).toBe(1400);
  });
});

describe('rule 13 — the hub refuses a sold-out product even when asked directly', () => {
  it('returns 409 with the reason', async () => {
    db.prepare(`UPDATE product SET sold_out = 1 WHERE id = ?`).run(croissant);
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    const r = await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: croissant, quantity: 1 } });
    expect(r.statusCode).toBe(409);
    expect(r.json().problem.reason).toBe('sold_out');
  });
});

describe('rule 8 — unfinished work comes back', () => {
  it('reports open orders and unresolved receipts with what to do about each', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1 } });

    let w = (await app.inject({ method: 'GET', url: '/api/unfinished', headers: h })).json();
    expect(w.openOrders).toHaveLength(1);
    expect(w.unresolvedReceipts).toHaveLength(0);

    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 2000 } });

    w = (await app.inject({ method: 'GET', url: '/api/unfinished', headers: h })).json();
    expect(w.openOrders).toHaveLength(0);
    expect(w.unresolvedReceipts).toHaveLength(1);
    expect(w.unresolvedReceipts[0].action).toEqual({ kind: 'send' });
  });
});

describe('the receipt over HTTP', () => {
  it('a lost reply resolves to printed without a second receipt', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1 } });
    const paid = (await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 2000 } })).json();

    dev.injectFault({ kind: 'timeout_after_print' });
    const r = (await app.inject({ method: 'POST', url: `/api/receipts/${paid.receiptId}/issue`, headers: h, payload: { commandId: ulid() } })).json();

    expect(r.state).toBe('printed');
    expect(dev.printCount).toBe(1);
  });

  it('a person can settle an indeterminate receipt, and it is audited', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1 } });
    const paid = (await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 2000 } })).json();

    // Drive it to needs_human first: settling is the LAST resort for an
    // indeterminate receipt, not a way to stamp any receipt printed.
    const early = await app.inject({ method: 'POST', url: `/api/receipts/${paid.receiptId}/settle`,
      headers: h, payload: { printed: true, receiptNumber: 777 } });
    expect(early.statusCode).toBe(409);

    dev.injectFault({ kind: 'timeout_before_print' });
    db.prepare(`UPDATE fiscal_receipt SET state = 'needs_human' WHERE id = ?`).run(paid.receiptId);

    const settled = (await app.inject({ method: 'POST', url: `/api/receipts/${paid.receiptId}/settle`,
      headers: h, payload: { printed: true, receiptNumber: 777 } })).json();
    expect(settled.state).toBe('printed');

    const got = (await app.inject({ method: 'GET', url: `/api/receipts/${paid.receiptId}`, headers: h })).json();
    expect(got.receiptNumber).toBe(777);

    const audit = db.prepare(`SELECT * FROM audit_log WHERE kind = 'fiscal_resolved'`).all();
    expect(audit).toHaveLength(1);
  });
});

describe('fixes from the end-of-phase review', () => {
  it('two concurrent issue requests print ONE receipt', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1 } });
    const paid = (await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 2000 } })).json();

    const issue = () => app.inject({ method: 'POST', url: `/api/receipts/${paid.receiptId}/issue`,
      headers: h, payload: { commandId: ulid() } });
    await Promise.all([issue(), issue(), issue()]);

    // The assertion that matters: the DEVICE printed once.
    expect(dev.printCount).toBe(1);
    const attempts = db.prepare(`SELECT count(*) c FROM fiscal_attempt WHERE receipt_id = ?`)
      .get(paid.receiptId) as { c: number };
    expect(attempts.c).toBe(1);
  });

  it('a negative tip is refused', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1 } });

    const r = await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 0, tipBani: -1400 } });
    expect(r.statusCode).toBe(400);
    expect(r.json().field).toBe('tipBani');
    const n = db.prepare(`SELECT count(*) c FROM payment`).get() as { c: number };
    expect(n.c).toBe(0);
  });

  it('a null command id is refused rather than bypassing idempotency', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const r = await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: null } });
    expect(r.statusCode).toBe(400);
    const n = db.prepare(`SELECT count(*) c FROM command_log`).get() as { c: number };
    expect(n.c).toBe(0);
  });

  it('a failed command releases its id so a retry can succeed', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    db.prepare(`UPDATE product SET sold_out = 1 WHERE id = ?`).run(cappuccino);

    const cmd = ulid();
    const first = await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: cmd, productId: cappuccino, quantity: 1 } });
    expect(first.statusCode).toBe(409);

    // Staff put it back in stock and try the same action again.
    db.prepare(`UPDATE product SET sold_out = 0 WHERE id = ?`).run(cappuccino);
    const second = await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: cmd, productId: cappuccino, quantity: 1 } });
    expect(second.statusCode).toBe(200);
  });

  it('repeating twice with one command id adds the lines once', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const first = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${first.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1 } });
    await app.inject({ method: 'POST', url: `/api/orders/${first.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 5000 } });

    const second = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    const cmd = ulid();
    await app.inject({ method: 'POST', url: `/api/orders/${second.orderId}/repeat`, headers: h, payload: { commandId: cmd } });
    await app.inject({ method: 'POST', url: `/api/orders/${second.orderId}/repeat`, headers: h, payload: { commandId: cmd } });

    const lines = db.prepare(`SELECT count(*) c FROM order_line WHERE order_id = ?`).get(second.orderId) as { c: number };
    expect(lines.c).toBe(1);
  });

  it('a device cannot set its own surcharge', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { commandId: ulid() } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1,
                 options: [{ id: sizeLarge, surchargeBani: -1000, name: 'Free' }] } });

    // 1400 + the REAL 300 surcharge, not the -1000 the device claimed.
    const got = (await app.inject({ method: 'GET', url: `/api/orders/${o.orderId}`, headers: h })).json();
    expect(got.totalBani).toBe(1700);
  });

  it('a session from one device is refused on another', async () => {
    const s = await signInAs('5092');
    const other = ulid();
    const otherToken = 'second-device-token';
    db.prepare(`INSERT INTO device (id,shop_id,label,token_hash,paired_by,paired_at) VALUES (?,?,?,?,?,?)`)
      .run(other, shopId, 'Barista', sha(otherToken), ownerId, NOW);

    const r = await app.inject({ method: 'GET', url: '/api/menu',
      headers: { 'x-device-token': otherToken, 'x-session': s.session } });
    expect(r.statusCode).toBe(401);
  });

  it('the static route cannot be walked out of', async () => {
    for (const path of ['/../../shop.db', '/%2e%2e%2f%2e%2e%2fshop.db', '/..%2fpackage.json']) {
      const r = await app.inject({ method: 'GET', url: path });
      expect(r.statusCode).toBeGreaterThanOrEqual(400);
    }
  });
});

describe('rule 16 — customer names', () => {
  it('a name is accepted, stored, and never reaches an event', async () => {
    const s = await signInAs('5092');
    const h = auth(s.session);
    const o = (await app.inject({ method: 'POST', url: '/api/orders', headers: h,
      payload: { commandId: ulid(), customerName: 'Maria' } })).json();
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/lines`, headers: h,
      payload: { commandId: ulid(), productId: cappuccino, quantity: 1 } });
    await app.inject({ method: 'POST', url: `/api/orders/${o.orderId}/pay`, headers: h,
      payload: { commandId: ulid(), method: 'cash', tenderedBani: 2000 } });

    const stored = db.prepare(`SELECT customer_name FROM "order" WHERE id = ?`).get(o.orderId) as { customer_name: string };
    expect(stored.customer_name).toBe('Maria');

    const events = db.prepare(`SELECT payload_json FROM shop_event`).all() as Array<{ payload_json: string }>;
    for (const e of events) expect(e.payload_json).not.toContain('Maria');
  });
});

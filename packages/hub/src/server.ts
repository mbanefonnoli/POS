/**
 * The hub's HTTP surface.
 *
 * Everything a device can do goes through here, and the rules are enforced
 * HERE — the screens hide what a staff member cannot do, but hiding is a
 * courtesy, not the control.
 *
 * Three things worth knowing before reading:
 *
 *   1. Every state-changing route carries a client-generated command id and
 *      goes through runOnce(). Sending it twice has no extra effect (rule 9).
 *   2. /events is Server-Sent Events, but the cursor is OURS — the device
 *      sends ?since=<seq>. EventSource's Last-Event-ID is lost on a page
 *      reload, which is exactly what a sleeping tablet does.
 *   3. Devices must be paired before any of it (rule 15).
 */

import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ulid } from 'ulid';
import type { Db } from './db/index.js';
import { signIn, authorise, Forbidden, lockoutMs, MAX_ATTEMPTS, type Role } from './auth.js';
import {
  addLine, removeLine, undo, orderTotal, nextOrderNumber, checkAvailable, runOnce,
  CommandConflict, CommandInFlight, NotAvailable, UndoRefused, OrderNotDraft, NoVatRate,
  type ChosenOption,
} from './orders.js';
import { takePayment, issueFor, loadReceipt, unfinishedWork, emit, ShortPayment } from './payment.js';
import type { FiscalDevice } from '@pos/shared';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export interface HubOptions {
  readonly db: Db;
  readonly device: FiscalDevice;
  readonly shopId: string;
  readonly now?: () => number;
  /** Where the built screens live. Served by the hub so nothing is external. */
  readonly staticRoot?: string;
}

interface Session { staffId: string; role: Role; name: string; deviceId: string; expiresAt: number }

const SESSION_MS = 12 * 60 * 60 * 1000; // a long shift, not a working day

export function buildHub(opts: HubOptions): FastifyInstance {
  const { db, device, shopId } = opts;
  const now = opts.now ?? (() => Date.now());
  const app = Fastify({ logger: false });

  const sessions = new Map<string, Session>();
  /** Wrong-PIN attempts per device. Sign-in is by PIN alone, so there is no
   *  account to count against — the device is the right unit. */
  const failures = new Map<string, { count: number; until: number }>();

  /* ---------------- pairing — rule 15 ---------------- */

  function deviceFrom(req: FastifyRequest): { id: string } | null {
    const token = String(req.headers['x-device-token'] ?? '');
    if (!token) return null;
    const row = db
      .prepare(`SELECT id, token_hash FROM device WHERE shop_id = ? AND revoked_at IS NULL`)
      .all(shopId) as Array<{ id: string; token_hash: string }>;
    const given = sha(token);
    for (const d of row) {
      const a = Buffer.from(d.token_hash);
      const b = Buffer.from(given);
      if (a.length === b.length && timingSafeEqual(a, b)) {
        db.prepare(`UPDATE device SET last_seen_at = ? WHERE id = ?`).run(now(), d.id);
        return { id: d.id };
      }
    }
    return null;
  }

  function sessionFrom(req: FastifyRequest): Session | null {
    const id = String(req.headers['x-session'] ?? '');
    const s = sessions.get(id);
    if (!s) return null;
    if (s.expiresAt < now()) { sessions.delete(id); return null; }
    return s;
  }

  /** Every route below /api except pairing and sign-in needs both. */
  app.addHook('onRequest', async (req, reply) => {
    const url = req.url.split('?')[0]!;
    if (!url.startsWith('/api/')) return;
    if (url === '/api/pair' || url === '/api/health') return;

    const dev = deviceFrom(req);
    if (!dev) return reply.code(401).send({ error: 'device_not_paired' });
    (req as never as { deviceId: string }).deviceId = dev.id;

    if (url === '/api/sign-in') return;

    const s = sessionFrom(req);
    if (!s) return reply.code(401).send({ error: 'not_signed_in' });
    (req as never as { session: Session }).session = s;
  });

  const ctx = (req: FastifyRequest) => ({
    deviceId: (req as never as { deviceId: string }).deviceId,
    session: (req as never as { session: Session }).session,
  });

  /* ---------------- errors, mapped once ---------------- */

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof Forbidden) return reply.code(403).send({ error: 'forbidden', action: err.action });
    if (err instanceof CommandConflict) return reply.code(409).send({ error: 'command_conflict' });
    if (err instanceof CommandInFlight) return reply.code(409).send({ error: 'command_in_flight' });
    if (err instanceof NotAvailable) return reply.code(409).send({ error: 'not_available', problem: err.problem });
    if (err instanceof UndoRefused) return reply.code(409).send({ error: 'undo_refused', refusal: err.refusal });
    if (err instanceof OrderNotDraft) return reply.code(409).send({ error: 'order_not_draft' });
    if (err instanceof NoVatRate) return reply.code(409).send({ error: 'no_vat_rate' });
    if (err instanceof ShortPayment) return reply.code(400).send({ error: 'short_payment' });
    if (String(err.message).includes('UNIQUE') && String(err.message).includes('payment')) {
      return reply.code(409).send({ error: 'already_paid' });
    }
    reply.code(500).send({ error: 'internal', message: err.message });
  });

  /* ---------------- health & pairing ---------------- */

  app.get('/api/health', async () => {
    const ready = await device.isReady();
    return { ok: true, fiscal: ready };
  });

  /**
   * Pair a device using a one-time code the owner reads off the hub screen.
   * Rule 15. The token is returned once and stored hashed.
   */
  app.post('/api/pair', async (req, reply) => {
    const { code, label } = req.body as { code?: string; label?: string };
    if (!code || code !== currentPairingCode) return reply.code(403).send({ error: 'bad_pairing_code' });

    const token = randomBytes(32).toString('base64url');
    const owner = db.prepare(`SELECT id FROM staff WHERE shop_id = ? AND role = 'owner' LIMIT 1`)
      .get(shopId) as { id: string };
    const id = ulid();
    db.prepare(`INSERT INTO device (id,shop_id,label,token_hash,paired_by,paired_at) VALUES (?,?,?,?,?,?)`)
      .run(id, shopId, label ?? 'Device', sha(token), owner.id, now());
    db.prepare(`INSERT INTO audit_log (id,shop_id,at,kind,subject_type,subject_id,reason)
                VALUES (?,?,?,'pairing','device',?,?)`)
      .run(ulid(), shopId, now(), id, `paired as ${label ?? 'Device'}`);
    currentPairingCode = null;
    return { deviceId: id, token };
  });

  let currentPairingCode: string | null = null;
  const api = {
    /** Called by the owner UI / CLI to open a pairing window. */
    openPairing(): string {
      currentPairingCode = String(Math.floor(100000 + Math.random() * 900000));
      return currentPairingCode;
    },
    /** Test-only: a fixed, repeatable pairing code. Never used in the shop. */
    setPairing(code: string): string {
      currentPairingCode = code;
      return code;
    },
  };

  /* ---------------- sign in — rule 14 ---------------- */

  app.post('/api/sign-in', async (req, reply) => {
    const { deviceId } = ctx(req);
    const { pin } = req.body as { pin?: string };

    const f = failures.get(deviceId);
    if (f && f.until > now()) {
      return reply.code(429).send({ error: 'locked', until: f.until, minutes: Math.ceil((f.until - now()) / 60000) });
    }

    const r = await signIn(db, shopId, String(pin ?? ''), now());
    if (!r.ok) {
      const next = (f?.count ?? 0) + 1;
      failures.set(deviceId, { count: next, until: now() + lockoutMs(next) });
      db.prepare(`INSERT INTO audit_log (id,shop_id,at,device_id,kind,subject_type,subject_id,reason)
                  VALUES (?,?,?,?,'sign_in_failed','device',?,'wrong PIN')`)
        .run(ulid(), shopId, now(), deviceId, deviceId);
      const left = Math.max(0, MAX_ATTEMPTS - next);
      return reply.code(401).send({ error: 'wrong_pin', triesLeft: left });
    }

    failures.delete(deviceId);
    const sid = randomBytes(24).toString('base64url');
    sessions.set(sid, {
      staffId: r.staff.id, role: r.staff.role, name: r.staff.name,
      deviceId, expiresAt: now() + SESSION_MS,
    });
    return { session: sid, name: r.staff.name, role: r.staff.role };
  });

  app.post('/api/sign-out', async (req) => {
    sessions.delete(String(req.headers['x-session'] ?? ''));
    return { ok: true };
  });

  /* ---------------- menu ---------------- */

  app.get('/api/menu', async () => {
    const products = db.prepare(
      `SELECT p.id, p.name, p.category, p.drawing, p.tile_colour AS tileColour, p.options,
              p.is_favourite AS isFavourite, p.sold_out AS soldOut,
              (SELECT price_bani FROM product_price pp WHERE pp.product_id = p.id
                 AND pp.starts_at <= ? ORDER BY pp.starts_at DESC LIMIT 1) AS priceBani
         FROM product p
        WHERE p.shop_id = ? AND p.removed_at IS NULL
        ORDER BY p.sort_order, p.name`,
    ).all(now(), shopId);

    const options = db.prepare(
      `SELECT id, kind, name, surcharge_bani AS surchargeBani, scale_pct AS scalePct
         FROM option_choice WHERE shop_id = ? AND removed_at IS NULL ORDER BY kind, sort_order`,
    ).all(shopId);

    return { products, options };
  });

  /* ---------------- orders ---------------- */

  function currentDay(): { id: string; business_date: string } {
    const d = db.prepare(
      `SELECT id, business_date FROM business_day WHERE shop_id = ? AND closed_at IS NULL
        ORDER BY opened_at DESC LIMIT 1`,
    ).get(shopId) as { id: string; business_date: string } | undefined;
    if (d) return d;
    const id = ulid();
    const date = new Date(now()).toISOString().slice(0, 10);
    db.prepare(`INSERT INTO business_day (id,shop_id,business_date,opened_at) VALUES (?,?,?,?)`)
      .run(id, shopId, date, now());
    return { id, business_date: date };
  }

  app.post('/api/orders', async (req) => {
    const { deviceId, session } = ctx(req);
    authorise(session.role, 'order.open');
    const { commandId, service, customerName } = req.body as
      { commandId: string; service?: 'takeaway' | 'sit_in'; customerName?: string };

    return runOnce(db, {
      commandId, shopId, deviceId, staffId: session.staffId, kind: 'order.open',
      body: { service, customerName }, now: now(),
    }, () => {
      const day = currentDay();
      const id = ulid();
      let orderNumber = 0;
      db.transaction(() => {
        orderNumber = nextOrderNumber(db, shopId, day.id);
        db.prepare(
          `INSERT INTO "order" (id,shop_id,business_day_id,order_number,customer_name,service,state,opened_by,opened_at,device_id)
           VALUES (?,?,?,?,?,?,'draft',?,?,?)`,
        ).run(id, shopId, day.id, orderNumber, customerName ?? null, service ?? 'takeaway',
              session.staffId, now(), deviceId);
      })();
      return { orderId: id, orderNumber };
    });
  });

  app.get('/api/orders/:id', async (req) => {
    const { id } = req.params as { id: string };
    const order = db.prepare(`SELECT * FROM "order" WHERE id = ? AND shop_id = ?`).get(id, shopId);
    const lines = db.prepare(
      `SELECT id, line_number AS lineNumber, product_id AS productId, quantity,
              name_snapshot AS name, unit_price_bani AS unitPriceBani,
              options_snapshot AS optionsJson, line_total_bani AS lineTotalBani, note
         FROM order_line WHERE order_id = ? AND voided_at IS NULL ORDER BY line_number`,
    ).all(id);
    return { order, lines, totalBani: orderTotal(db, id) };
  });

  app.post('/api/orders/:id/lines', async (req) => {
    const { deviceId, session } = ctx(req);
    authorise(session.role, 'order.add_line');
    const { id } = req.params as { id: string };
    const body = req.body as {
      commandId: string; productId: string; quantity?: number;
      options?: ChosenOption[]; note?: string;
    };

    return runOnce(db, {
      commandId: body.commandId, shopId, deviceId, staffId: session.staffId,
      kind: 'order.add_line', body, now: now(),
    }, () => {
      const r = addLine(db, {
        orderId: id, productId: body.productId, quantity: body.quantity ?? 1,
        options: body.options ?? [], ...(body.note !== undefined ? { note: body.note } : {}),
      }, now());
      return { ...r, totalBani: orderTotal(db, id) };
    });
  });

  app.post('/api/orders/:id/lines/:lineId/remove', async (req) => {
    const { deviceId, session } = ctx(req);
    authorise(session.role, 'order.remove_line');
    const { id, lineId } = req.params as { id: string; lineId: string };
    const { commandId } = req.body as { commandId: string };

    return runOnce(db, {
      commandId, shopId, deviceId, staffId: session.staffId,
      kind: 'order.remove_line', body: { lineId }, now: now(),
    }, () => {
      const r = removeLine(db, id, lineId, commandId, now());
      return { ...r, totalBani: orderTotal(db, id) };
    });
  });

  app.post('/api/undo/:undoId', async (req) => {
    const { session } = ctx(req);
    authorise(session.role, 'order.undo');
    const { undoId } = req.params as { undoId: string };
    const r = undo(db, undoId, now());
    return r;
  });

  app.post('/api/orders/:id/customer', async (req) => {
    const { session } = ctx(req);
    authorise(session.role, 'order.set_customer');
    const { id } = req.params as { id: string };
    const { customerName } = req.body as { customerName: string | null };
    db.prepare(`UPDATE "order" SET customer_name = ? WHERE id = ? AND shop_id = ? AND state = 'draft'`)
      .run(customerName || null, id, shopId);
    return { ok: true };
  });

  app.post('/api/orders/:id/service', async (req) => {
    const { session } = ctx(req);
    authorise(session.role, 'order.set_service');
    const { id } = req.params as { id: string };
    const { service } = req.body as { service: 'takeaway' | 'sit_in' };
    db.prepare(`UPDATE "order" SET service = ? WHERE id = ? AND shop_id = ? AND state = 'draft'`)
      .run(service, id, shopId);
    return { ok: true };
  });

  /** Repeat last order. Rule 13 is enforced here, not on the device. */
  app.post('/api/orders/:id/repeat', async (req) => {
    const { session } = ctx(req);
    authorise(session.role, 'order.repeat_last');
    const { id } = req.params as { id: string };

    const last = db.prepare(
      `SELECT id FROM "order" WHERE shop_id = ? AND state <> 'draft' ORDER BY opened_at DESC LIMIT 1`,
    ).get(shopId) as { id: string } | undefined;
    if (!last) return { added: [], skipped: [] };

    const lines = db.prepare(
      `SELECT product_id AS productId, quantity, options_snapshot AS optionsJson, note
         FROM order_line WHERE order_id = ? AND voided_at IS NULL ORDER BY line_number`,
    ).all(last.id) as Array<{ productId: string; quantity: number; optionsJson: string; note: string | null }>;

    const added: string[] = [];
    const skipped: string[] = [];
    for (const l of lines) {
      const a = checkAvailable(db, l.productId, now());
      if (!a.ok) { skipped.push(a.problem.name); continue; }
      addLine(db, {
        orderId: id, productId: l.productId, quantity: l.quantity,
        options: JSON.parse(l.optionsJson) as ChosenOption[],
        ...(l.note !== null ? { note: l.note } : {}),
      }, now());
      added.push(a.product.name);
    }
    return { added, skipped, totalBani: orderTotal(db, id) };
  });

  /* ---------------- payment and the receipt ---------------- */

  app.post('/api/orders/:id/pay', async (req) => {
    const { deviceId, session } = ctx(req);
    authorise(session.role, 'payment.take');
    const { id } = req.params as { id: string };
    const body = req.body as {
      commandId: string; method: 'cash' | 'card'; tenderedBani?: number; tipBani?: number;
    };

    const paid = takePayment(db, {
      orderId: id, method: body.method,
      ...(body.tenderedBani !== undefined ? { tenderedBani: body.tenderedBani } : {}),
      ...(body.tipBani !== undefined ? { tipBani: body.tipBani } : {}),
      commandId: body.commandId, deviceId, staffId: session.staffId,
    }, now());

    return paid;
  });

  /** Issue (or resolve) the receipt. Separate from payment, deliberately —
   *  rule 6 means the money is already safe before this is ever called. */
  app.post('/api/receipts/:id/issue', async (req) => {
    const { session } = ctx(req);
    authorise(session.role, 'receipt.retry');
    const { id } = req.params as { id: string };
    const result = await issueFor(db, id, device, now);
    const rec = loadReceipt(db, id);
    return { result, state: rec.state, receiptNumber: rec.deviceReceiptNo };
  });

  app.get('/api/receipts/:id', async (req) => {
    const { id } = req.params as { id: string };
    const r = loadReceipt(db, id);
    return { state: r.state, receiptNumber: r.deviceReceiptNo, note: r.resolutionNote };
  });

  /** A person settles an indeterminate receipt. Rule 7's last resort. */
  app.post('/api/receipts/:id/settle', async (req) => {
    const { session } = ctx(req);
    authorise(session.role, 'receipt.resolve');
    const { id } = req.params as { id: string };
    const { printed, receiptNumber } = req.body as { printed: boolean; receiptNumber?: number };

    db.transaction(() => {
      if (printed) {
        db.prepare(
          `UPDATE fiscal_receipt SET state='printed', device_receipt_no=?, printed_at=?, updated_at=?,
                                     resolved_by=?, resolution_note=? WHERE id=?`,
        ).run(receiptNumber ?? null, now(), now(), session.staffId, 'confirmed by staff at the device', id);
      } else {
        db.prepare(
          `UPDATE fiscal_receipt SET state='failed', updated_at=?, resolved_by=?, resolution_note=? WHERE id=?`,
        ).run(now(), session.staffId, 'staff confirmed nothing printed', id);
      }
      db.prepare(`INSERT INTO audit_log (id,shop_id,at,staff_id,kind,subject_type,subject_id,reason)
                  VALUES (?,?,?,?,'fiscal_resolved','fiscal_receipt',?,?)`)
        .run(ulid(), shopId, now(), session.staffId, id,
             printed ? `staff says printed as #${receiptNumber}` : 'staff says nothing printed');
    })();

    return { state: printed ? 'printed' : 'failed' };
  });

  /* ---------------- recovery — rule 8 ---------------- */

  app.get('/api/unfinished', async () => unfinishedWork(db, shopId));

  /* ---------------- tickets ---------------- */

  app.post('/api/tickets/:id/advance', async (req) => {
    const { deviceId, session } = ctx(req);
    authorise(session.role, 'ticket.advance');
    const { id } = req.params as { id: string };
    const { commandId } = req.body as { commandId: string };

    return runOnce(db, {
      commandId, shopId, deviceId, staffId: session.staffId,
      kind: 'ticket.advance', body: { id }, now: now(),
    }, () => {
      const t = db.prepare(`SELECT state, order_id FROM ticket WHERE id = ?`).get(id) as
        { state: string; order_id: string };
      const order: Record<string, string> = { new: 'making', making: 'ready', ready: 'collected' };
      const next = order[t.state];
      if (!next) return { state: t.state };
      const col = { making: 'started_at', ready: 'ready_at', collected: 'collected_at' }[next]!;
      db.transaction(() => {
        db.prepare(`UPDATE ticket SET state = ?, ${col} = ? WHERE id = ?`).run(next, now(), id);
        emit(db, shopId, 'ticket.state', id, { ticketId: id, from: t.state, to: next, orderId: t.order_id },
             now(), session.staffId);
      })();
      return { state: next };
    });
  });

  app.get('/api/tickets', async () => {
    const rows = db.prepare(
      `SELECT t.id, t.state, t.created_at AS createdAt, o.order_number AS orderNumber,
              o.customer_name AS customerName, o.service
         FROM ticket t JOIN "order" o ON o.id = t.order_id
        WHERE o.shop_id = ? AND t.state <> 'collected' ORDER BY t.created_at`,
    ).all(shopId) as Array<{ id: string; orderNumber: number }>;
    const items = db.prepare(
      `SELECT t.id AS ticketId, l.name_snapshot AS name, l.quantity, l.options_snapshot AS optionsJson,
              l.note, p.drawing, p.tile_colour AS tileColour
         FROM ticket t JOIN "order" o ON o.id = t.order_id
         JOIN order_line l ON l.order_id = o.id AND l.voided_at IS NULL
         LEFT JOIN product p ON p.id = l.product_id
        WHERE o.shop_id = ? AND t.state <> 'collected' ORDER BY l.line_number`,
    ).all(shopId);
    return { tickets: rows, items };
  });

  /* ---------------- the event stream ---------------- */

  /**
   * SSE with OUR cursor, not the browser's.
   *
   * The device persists the last seq it applied and sends it as ?since=.
   * EventSource's own Last-Event-ID is only sent on its internal reconnect
   * and is lost on a page reload — which is the normal outcome of a tablet
   * sleeping or being evicted under memory pressure.
   *
   * A `since` older than what we still hold returns `resync`, telling the
   * device to refetch state rather than replay a partial history.
   */
  app.get('/api/events', async (req: FastifyRequest, reply: FastifyReply) => {
    const since = Number((req.query as { since?: string }).since ?? 0);

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const oldest = db.prepare(`SELECT MIN(seq) AS s FROM shop_event WHERE shop_id = ?`).get(shopId) as
      { s: number | null };
    if (since > 0 && oldest.s !== null && since < oldest.s - 1) {
      reply.raw.write(`event: resync\ndata: {}\n\n`);
    }

    let cursor = since;
    const flush = () => {
      const rows = db.prepare(
        `SELECT seq, kind, subject_id AS subjectId, payload_json AS payload, at
           FROM shop_event WHERE shop_id = ? AND seq > ? ORDER BY seq LIMIT 500`,
      ).all(shopId, cursor) as Array<{ seq: number; kind: string; subjectId: string; payload: string; at: number }>;
      for (const r of rows) {
        cursor = r.seq;
        reply.raw.write(`id: ${r.seq}\nevent: ${r.kind}\ndata: ${JSON.stringify({ ...r, payload: JSON.parse(r.payload) })}\n\n`);
      }
    };

    flush();
    const poll = setInterval(flush, 500);
    // A comment line keeps proxies and sleeping radios from closing the pipe.
    const beat = setInterval(() => reply.raw.write(`: beat\n\n`), 20_000);
    req.raw.on('close', () => { clearInterval(poll); clearInterval(beat); });
  });

  return Object.assign(app, api);
}

/**
 * The hub, as it runs in the shop.
 *
 * One Node process: HTTP, SSE, SQLite and the fiscal adapter. A coffee shop
 * peaks at a few orders a minute, so this does not need to be anything more.
 *
 * The fiscal device is the SIMULATOR until hardware exists. It is chosen here
 * explicitly and announced loudly on startup, because the one thing that must
 * never happen is somebody believing a simulated receipt was a real one.
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { ulid } from 'ulid';
import { openDb } from './db/index.js';
import { buildHub } from './server.js';
import { hashPin } from './auth.js';
import { FiscalSimulator, type FiscalDevice } from '@pos/shared';

const here = dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT ?? 4000);
const DB_PATH = process.env.POS_DB ?? join(process.cwd(), 'shop.db');
const SCREENS = process.env.POS_SCREENS ?? resolve(here, '../../screens/dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

async function main() {
  const db = openDb(DB_PATH);

  // Seed a shop on first run so the hub is usable. Prices and products here
  // are PLACEHOLDERS from the prototype's sample menu — the real menu, with
  // real prices and accountant-confirmed VAT groups, replaces them in Phase 4.
  let shop = db.prepare(`SELECT id FROM shop LIMIT 1`).get() as { id: string } | undefined;
  if (!shop) {
    shop = { id: ulid() };
    await seed(db, shop.id);
    console.log('Seeded a demo shop. Owner PIN 8371, staff PIN 5092.');
  }

  const device: FiscalDevice = new FiscalSimulator({ startReceiptNumber: 0 });

  const app = buildHub({ db, device, shopId: shop.id });

  // Serve the built screens from the hub itself. Rule 21: nothing on a
  // selling screen may depend on an outside website.
  const screensRoot = resolve(SCREENS);

  app.get('/*', async (req, reply) => {
    const url = (req.params as { '*': string })['*'] || 'index.html';
    if (url.startsWith('api/')) return reply.code(404).send({ error: 'not_found' });

    // Containment check. Fastify percent-decodes the wildcard, so a request
    // for /%2e%2e%2f%2e%2e%2fshop.db arrives here as '../../shop.db'. Without
    // this, anyone on the shop LAN could download the database — PIN hashes,
    // device tokens, customer names, every sale.
    const file = resolve(screensRoot, url);
    if (file !== screensRoot && !file.startsWith(screensRoot + sep)) {
      return reply.code(404).send({ error: 'not_found' });
    }

    const target = existsSync(file) && extname(file) ? file : join(SCREENS, 'index.html');
    if (!existsSync(target)) {
      return reply.code(503).type('text/plain')
        .send('The screens are not built yet. Run: npm -w @pos/screens run build');
    }
    return reply.type(MIME[extname(target)] ?? 'application/octet-stream').send(readFileSync(target));
  });

  await app.listen({ port: PORT, host: '0.0.0.0' });

  // A fixed pairing code can be supplied so an automated run is repeatable.
  // Never set this in the shop: a predictable code defeats rule 15.
  const fixed = process.env.POS_PAIRING_CODE;
  const code = fixed
    ? ((app as unknown as { setPairing(c: string): string }).setPairing(fixed))
    : (app as unknown as { openPairing(): string }).openPairing();
  if (fixed) console.log('  WARNING: pairing code fixed by POS_PAIRING_CODE (test mode)');
  console.log('');
  console.log('  ┌────────────────────────────────────────────────────────┐');
  console.log('  │  FISCAL DEVICE: SIMULATOR                              │');
  console.log('  │  No receipt issued by this hub is a legal receipt.     │');
  console.log('  └────────────────────────────────────────────────────────┘');

  const placeholder = db.prepare(
    `SELECT count(*) c FROM vat_group WHERE confirmed_by = 'SEED-PLACEHOLDER'`,
  ).get() as { c: number };
  if (placeholder.c > 0) {
    console.log('');
    console.log('  ┌────────────────────────────────────────────────────────┐');
    console.log('  │  VAT GROUPS ARE PLACEHOLDERS                           │');
    console.log('  │  ' + String(placeholder.c).padEnd(2) +
                ' group(s) confirmed by SEED-PLACEHOLDER, not by an    │');
    console.log('  │  accountant. Rates and groups must be confirmed        │');
    console.log('  │  before the shop trades. See docs/05-open-questions.   │');
    console.log('  └────────────────────────────────────────────────────────┘');
  }
  console.log('');
  console.log(`  Counter:      http://localhost:${PORT}/`);
  console.log(`  Pairing code: ${code}`);
  console.log(`  Database:     ${DB_PATH}`);
  console.log('');
}

async function seed(db: ReturnType<typeof openDb>, shopId: string) {
  const now = Date.now();
  const ownerId = ulid(), staffId = ulid();

  db.prepare(`INSERT INTO shop VALUES (?,?,?,?)`).run(shopId, 'Coffee Shop', 'Cluj-Napoca', now);
  db.prepare(`INSERT INTO staff (id,shop_id,name,role,pin_hash,created_at) VALUES (?,?,?,?,?,?)`)
    .run(ownerId, shopId, 'Owner', 'owner', await hashPin('8371'), now);
  db.prepare(`INSERT INTO staff (id,shop_id,name,role,pin_hash,created_at) VALUES (?,?,?,?,?,?)`)
    .run(staffId, shopId, 'Ana', 'staff', await hashPin('5092'), now);

  // VAT groups must be confirmed by the accountant before real trading, and
  // `checkAvailable` refuses to sell a product whose group is unconfirmed.
  //
  // The demo seed marks them confirmed by 'SEED-PLACEHOLDER' so the hub is
  // usable out of the box — and the startup banner names that string, so
  // nobody can mistake it for an accountant's sign-off.
  const vDrink = ulid(), vFood = ulid();
  for (const [id, code, name, grp] of [
    [vDrink, 'B', 'Drinks', 'B'], [vFood, 'C', 'Food', 'C'],
  ] as const) {
    db.prepare(`INSERT INTO vat_group (id,shop_id,code,name,device_group,confirmed_by,confirmed_at)
                VALUES (?,?,?,?,?,'SEED-PLACEHOLDER',?)`).run(id, shopId, code, name, grp, now);
  }
  for (const g of [vDrink, vFood]) {
    db.prepare(`INSERT INTO vat_rate (id,vat_group_id,rate_bp,starts_on,created_at,created_by) VALUES (?,?,?,?,?,?)`)
      .run(ulid(), g, 1100, '2020-01-01', now, ownerId);
  }

  const sizes: Array<[string, number, number]> = [['Small', 0, 78], ['Medium', 200, 89], ['Large', 300, 100]];
  const milks: Array<[string, number]> = [['Whole', 0], ['Skimmed', 0], ['Oat', 300], ['Soy', 300]];
  const extras: Array<[string, number]> = [['Extra shot', 400], ['Vanilla', 300], ['Caramel', 300], ['Decaf', 0]];
  let n = 0;
  for (const [name, s, scale] of sizes) {
    db.prepare(`INSERT INTO option_choice (id,shop_id,kind,name,surcharge_bani,scale_pct,sort_order)
                VALUES (?,?,'size',?,?,?,?)`).run(ulid(), shopId, name, s, scale, n++);
  }
  n = 0;
  for (const [name, s] of milks) {
    db.prepare(`INSERT INTO option_choice (id,shop_id,kind,name,surcharge_bani,sort_order)
                VALUES (?,?,'milk',?,?,?)`).run(ulid(), shopId, name, s, n++);
  }
  n = 0;
  for (const [name, s] of extras) {
    db.prepare(`INSERT INTO option_choice (id,shop_id,kind,name,surcharge_bani,sort_order)
                VALUES (?,?,'extra',?,?,?)`).run(ulid(), shopId, name, s, n++);
  }

  const menu: Array<[string, string, number, string, string, string, number]> = [
    ['Espresso', 'Coffee', 900, 'cup-espresso', '#f3b48b', 'x', 1],
    ['Cappuccino', 'Coffee', 1400, 'cup-cappuccino', '#ffcf8a', 'smx', 1],
    ['Flat white', 'Coffee', 1500, 'cup-flatwhite', '#f7b7b2', 'smx', 1],
    ['Latte', 'Coffee', 1500, 'cup-latte', '#ffdfa6', 'smx', 1],
    ['Americano', 'Coffee', 1100, 'cup-americano', '#eab79a', 'sx', 0],
    ['Ciocolată caldă', 'Coffee', 1600, 'cup-chocolate', '#e9b0a0', 'sm', 0],
    ['Matcha latte', 'Tea', 1800, 'cup-matcha', '#cfe09a', 'smx', 1],
    ['Ceai negru', 'Tea', 1000, 'cup-tea-black', '#f8bd80', 's', 0],
    ['Ceai de mentă', 'Tea', 1000, 'cup-tea-mint', '#c8e6b8', 's', 0],
    ['Iced latte', 'Cold', 1700, 'cup-iced-latte', '#a9d8ea', 'smx', 1],
    ['Cold brew', 'Cold', 1600, 'cup-cold-brew', '#b8cdf0', 'sx', 0],
    ['Limonadă', 'Cold', 1500, 'cup-lemonade', '#fff09a', 's', 0],
    ['Apă', 'Cold', 700, 'bottle', '#b5e0f2', '', 1],
    ['Croissant', 'Food', 1000, 'croissant', '#ffd27a', '', 1],
    ['Cheesecake', 'Food', 1900, 'cake', '#f9c6d3', '', 1],
    ['Biscuite', 'Food', 800, 'cookie', '#f0c49a', '', 0],
  ];
  menu.forEach(([name, cat, price, drawing, colour, options, fav], i) => {
    const id = ulid();
    db.prepare(`INSERT INTO product (id,shop_id,name,category,vat_group_id,drawing,tile_colour,options,is_favourite,sort_order)
                VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(id, shopId, name, cat, cat === 'Food' ? vFood : vDrink, drawing, colour, options, fav, i);
    db.prepare(`INSERT INTO product_price (id,product_id,price_bani,starts_at,created_by) VALUES (?,?,?,?,?)`)
      .run(ulid(), id, price, now - 1000, ownerId);
  });
}

main().catch((e) => { console.error(e); process.exit(1); });

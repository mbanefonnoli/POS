/**
 * The counter screen.
 *
 * Screens, flow and wording follow the approved prototype; the look follows
 * DESIGN.md. What is different from the prototype is underneath: the hub is
 * the source of truth, every change carries a command id, and the receipt is
 * a real state machine rather than a timer.
 */

import './styles.css';
import { cup } from './cup.js';
import { api, ApiError, Unreachable, newCommandId } from './api.js';
import { t, loadLang, saveLang, type Lang } from './i18n/index.js';
import { formatLei, parseLei, bani, type Bani } from '@pos/shared';

/* ---------------- types from the hub ---------------- */

interface Product {
  id: string; name: string; category: string; drawing: string; tileColour: string;
  options: string; isFavourite: number; soldOut: number; priceBani: number | null;
}
interface OptionChoice {
  id: string; kind: 'size' | 'milk' | 'extra'; name: string;
  surchargeBani: number; scalePct: number | null;
}
interface Line {
  id: string; lineNumber: number; productId: string; quantity: number;
  name: string; unitPriceBani: number; optionsJson: string; lineTotalBani: number; note: string | null;
}

/* ---------------- state ---------------- */

let lang: Lang = loadLang();
let S = {
  products: [] as Product[],
  options: [] as OptionChoice[],
  category: 'Favourites',
  search: '',
  orderId: null as string | null,
  orderNumber: 0,
  customerName: '',
  service: 'takeaway' as 'takeaway' | 'sit_in',
  lines: [] as Line[],
  totalBani: 0,
  panelOpen: false,
  signedIn: null as { name: string; role: string } | null,
  unsent: 0,
  reachable: true,
};

const root = document.getElementById('app')!;
const esc = (s: string) =>
  String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const L = () => t(lang);
const money = (b: number) => formatLei(bani(b), lang);

/* ---------------- toast, with independent undos ---------------- *
 * The prototype keeps ONE slot, so removing a second item silently discards
 * the first undo. Each toast here owns its own action and its own timer. */

interface Toast { id: string; text: string; undo?: () => void }
let toasts: Toast[] = [];

function toast(text: string, undo?: () => void) {
  const id = newCommandId();
  toasts = [...toasts, { id, text, ...(undo ? { undo } : {}) }];
  render();
  setTimeout(() => { toasts = toasts.filter((x) => x.id !== id); render(); }, 7000);
}

/**
 * Call the hub and SAY SOMETHING if it fails.
 *
 * Replaces a scattering of `.catch(() => {})`, which swallowed exactly the
 * refusals staff most need to see — a product gone sold out (rule 13), a
 * price row expired, an unconfirmed VAT group.
 */
async function tryCall<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Unreachable) { toast(L().link.lost); return null; }
    if (e instanceof ApiError) {
      if (e.body.error === 'not_available') {
        const p = e.body.problem as { name: string };
        toast(L().order.repeatedNothing(p.name));
        await loadMenu();
      } else if (e.body.error === 'undo_refused') {
        toast(L().order.undoSuperseded);
      } else if (e.body.error === 'order_not_draft' || e.body.error === 'already_paid') {
        toast(L().order.undoTooLate);
      } else {
        toast(L().common.tryAgain);
      }
      return null;
    }
    throw e;
  }
}

/* ---------------- loading ---------------- */

async function loadMenu() {
  const m = await api.get<{ products: Product[]; options: OptionChoice[] }>('/api/menu');
  S.products = m.products;
  S.options = m.options;
}

async function ensureOrder(): Promise<string> {
  if (S.orderId) return S.orderId;
  const r = await api.post<{ orderId: string; orderNumber: number }>('/api/orders', {
    service: S.service,
    ...(S.customerName ? { customerName: S.customerName } : {}),
  });
  S.orderId = r.orderId;
  S.orderNumber = r.orderNumber;
  return r.orderId;
}

async function refreshOrder() {
  if (!S.orderId) { S.lines = []; S.totalBani = 0; return; }
  const r = await api.get<{ lines: Line[]; totalBani: number }>(`/api/orders/${S.orderId}`);
  S.lines = r.lines;
  S.totalBani = r.totalBani;
}

/* ---------------- sign in ---------------- */

let pin = '';
let signInError = '';

function renderSignIn(): string {
  const s = L().signIn;
  const dots = Array.from({ length: 8 }, (_, i) =>
    i < pin.length ? '<span class="on"></span>' : i < 4 ? '<span></span>' : '').join('');
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'ok'];
  return `
    <div class="signin">
      <div class="card">
        <h1>${esc(s.title)}</h1>
        <p style="color:var(--mute)">${esc(s.hint)}</p>
        <div class="pindots" role="status" aria-label="${esc(s.hint)}">${dots}</div>
        <p class="err" role="alert">${esc(signInError)}</p>
        <div class="pinrow">
          ${keys.map((k) => `<button data-pin="${k}" type="button">${
            k === 'clear' ? '←' : k === 'ok' ? '✓' : k
          }</button>`).join('')}
        </div>
        <button class="lang" data-act="lang" type="button">${esc(L().common.language)}: ${lang.toUpperCase()}</button>
      </div>
    </div>`;
}

async function submitPin() {
  try {
    const r = await api.post<{ session: string; name: string; role: string }>('/api/sign-in', { pin });
    api.setSession(r.session);
    S.signedIn = { name: r.name, role: r.role };
    pin = ''; signInError = '';
    await loadMenu();
    await resumeUnfinished();
  } catch (e) {
    pin = '';
    if (e instanceof ApiError && e.body.error === 'locked') {
      signInError = L().signIn.lockedFor(Number(e.body.minutes ?? 1));
    } else if (e instanceof Unreachable) {
      signInError = L().link.lost;
    } else {
      signInError = L().signIn.wrong;
    }
  }
  render();
}

/* ---------------- rule 8: unfinished work ---------------- */

async function resumeUnfinished() {
  try {
    const w = await api.get<{
      openOrders: Array<{ id: string; orderNumber: number }>;
      unresolvedReceipts: Array<{ receiptId: string; orderId: string; orderNumber: number; state: string }>;
    }>('/api/unfinished');

    if (w.unresolvedReceipts.length > 0) {
      const r = w.unresolvedReceipts[0]!;
      openReceipt(r.receiptId, r.orderNumber, { resumed: true });
      return;
    }
    if (w.openOrders.length > 0) {
      S.orderId = w.openOrders[0]!.id;
      S.orderNumber = w.openOrders[0]!.orderNumber;
      await refreshOrder();
    }
  } catch { /* offline; the banner covers it */ }
}

/* ---------------- menu rendering ---------------- */

const CATS = ['Favourites', 'Coffee', 'Tea', 'Cold', 'Food'] as const;
const catLabel = (c: string) => {
  const k = c.toLowerCase() as keyof ReturnType<typeof L>['counter']['categories'];
  return L().counter.categories[k] ?? c;
};

function visibleProducts(): Product[] {
  const q = S.search.trim().toLowerCase();
  if (q) return S.products.filter((p) => p.name.toLowerCase().includes(q));
  if (S.category === 'Favourites') return S.products.filter((p) => p.isFavourite);
  return S.products.filter((p) => p.category === S.category);
}

function renderTile(p: Product): string {
  const out = p.soldOut === 1;
  const sized = p.options.includes('s');
  const price = p.priceBani === null ? '' :
    `${sized ? esc(L().counter.priceFrom) + ' ' : ''}${money(p.priceBani)}`;
  return `
    <button class="tile${out ? ' out' : ''}" data-product="${esc(p.id)}"
            style="--tile:${esc(p.tileColour)}" ${out ? 'disabled' : ''} type="button">
      ${cup({ drawing: p.drawing, scale: sized ? 1 : 0.68 })}
      <span class="name">${esc(p.name)}</span>
      <span class="price">${out ? esc(L().counter.soldOut) : price}</span>
    </button>`;
}

function describe(line: Line): string {
  const opts = JSON.parse(line.optionsJson) as Array<{ name: string }>;
  return [...opts.map((o) => o.name), line.note].filter(Boolean).join(', ');
}

function renderCounter(): string {
  const c = L().counter, o = L().order;
  const items = visibleProducts();
  const count = S.lines.reduce((a, l) => a + l.quantity, 0);

  const banner = !S.reachable
    ? `<div class="toast" role="alert" style="position:static;margin:0 20px;background:var(--warn);color:#fff">
         <span>${esc(L().link.lost)}</span></div>`
    : S.unsent > 0
    ? `<div class="toast" role="alert" style="position:static;margin:0 20px">
         <span>${esc(L().link.retrying)} (${S.unsent})</span></div>`
    : '';

  return `
    <div class="counter">
      <header class="head">
        <h1 class="sr">${esc(c.title)}</h1>
        <div class="tabs">
          <button aria-pressed="true" type="button">${esc(c.title)}</button>
          <button aria-pressed="false" data-act="barista" type="button">${esc(L().barista.title)}</button>
        </div>
        <label class="sr" for="q">${esc(c.searchLabel)}</label>
        <input id="q" class="search" type="search" placeholder="${esc(c.searchPlaceholder)}"
               value="${esc(S.search)}" autocomplete="off">
        <span class="spacer"></span>
        <button class="lang" data-act="lang" type="button">${lang.toUpperCase()}</button>
      </header>

      <main class="menu">
        ${banner}
        <nav class="cats" aria-label="${esc(c.searchLabel)}">
          ${CATS.map((k) => `<button data-cat="${k}" type="button"
            aria-pressed="${!S.search && S.category === k}">${esc(catLabel(k))}</button>`).join('')}
        </nav>
        <div class="grid">
          ${items.map(renderTile).join('') ||
            `<p class="empty-menu">${esc(S.search ? c.nothingMatches : c.emptyCategory)}</p>`}
        </div>
      </main>

      <aside class="panel${S.panelOpen ? ' open' : ''}" aria-label="${esc(o.customerName)}">
        <div class="top">
          <label class="sr" for="cust">${esc(o.customerName)}</label>
          <input id="cust" class="customer" placeholder="${esc(o.customerName)}"
                 maxlength="24" autocomplete="off" value="${esc(S.customerName)}">
          <button class="link-btn" data-act="closePanel" type="button"
                  style="display:${S.panelOpen ? 'block' : 'none'}">${esc(o.backToMenu)}</button>
        </div>

        <ul class="lines">
          ${S.lines.map((l) => {
            const d = describe(l);
            return `<li>
              <div class="line-edit"><span class="n">${esc(l.name)}</span><span class="o">${esc(d)}</span></div>
              <span class="line-price">${money(l.lineTotalBani)}</span>
              <div class="step">
                <button data-less="${esc(l.id)}" type="button"
                        aria-label="${esc(o.oneLess(l.name))}">−</button>
                <span class="q">${l.quantity}</span>
                <button data-more="${esc(l.id)}" data-product="${esc(l.productId)}" type="button"
                        aria-label="${esc(o.oneMore(l.name))}">+</button>
              </div>
            </li>`;
          }).join('') || `<li class="empty-order" style="display:block;border:0">${esc(o.empty)}</li>`}
        </ul>

        <div class="seg">
          <button data-service="takeaway" aria-pressed="${S.service === 'takeaway'}" type="button">${esc(o.takeaway)}</button>
          <button data-service="sit_in" aria-pressed="${S.service === 'sit_in'}" type="button">${esc(o.sitIn)}</button>
        </div>

        <div class="row">
          <button class="link-btn" data-act="repeat" type="button">${esc(o.repeatLast)}</button>
          <button class="link-btn" data-act="clear" type="button" ${count ? '' : 'disabled'}>${esc(o.clear)}</button>
        </div>

        <button class="pay" data-act="pay" type="button" ${count && S.reachable ? '' : 'disabled'}>
          ${count ? esc(o.pay(money(S.totalBani))) : esc(o.nothingToPay)}
        </button>
      </aside>

      <div class="bar">
        <button class="pay" data-act="openPanel" type="button" ${count ? '' : 'disabled'}>
          ${count ? esc(o.viewOrder(count, money(S.totalBani))) : esc(o.orderEmpty)}
        </button>
      </div>
    </div>

    ${toasts.map((x) => `
      <div class="toast" role="status">
        <span>${esc(x.text)}</span>
        ${x.undo ? `<button data-undo="${x.id}" type="button">${esc(L().order.undo)}</button>` : ''}
      </div>`).join('')}
  `;
}

/* ---------------- options dialog ---------------- */

let dialogEl: HTMLDialogElement | null = null;

function closeDialog() {
  dialogEl?.close();
  dialogEl?.remove();
  dialogEl = null;
}

function showDialog(html: string): HTMLDialogElement {
  closeDialog();
  const d = document.createElement('dialog');
  d.innerHTML = html;
  document.body.appendChild(d);
  d.showModal();
  dialogEl = d;
  return d;
}

function openOptions(product: Product) {
  const o = L().options;
  const sizes = S.options.filter((x) => x.kind === 'size');
  const milks = S.options.filter((x) => x.kind === 'milk');
  const extras = S.options.filter((x) => x.kind === 'extra');

  let chosen = {
    size: product.options.includes('s') ? sizes[0] ?? null : null,
    milk: product.options.includes('m') ? milks[0] ?? null : null,
    extras: [] as OptionChoice[],
    note: '',
  };

  const total = (): number =>
    (product.priceBani ?? 0) +
    (chosen.size?.surchargeBani ?? 0) +
    (chosen.milk?.surchargeBani ?? 0) +
    chosen.extras.reduce((a, e) => a + e.surchargeBani, 0);

  const group = (legend: string, kind: string, list: OptionChoice[]) => `
    <fieldset><legend>${esc(legend)}</legend><div class="chips">
      ${list.map((x) => `<button data-kind="${kind}" data-id="${esc(x.id)}" type="button">
        ${esc(x.name)}<small>${x.surchargeBani ? '+' + money(x.surchargeBani) : esc(o.included)}</small>
      </button>`).join('')}
    </div></fieldset>`;

  const d = showDialog(`
    <div class="two">
      <div class="pic" style="--tile:${esc(product.tileColour)}">
        <h2 id="ot">${esc(product.name)}</h2>
        <div class="drawing">${cup({ drawing: product.drawing })}</div>
      </div>
      <div class="body">
        ${product.options.includes('s') ? group(o.size, 'size', sizes) : ''}
        ${product.options.includes('m') ? group(o.milk, 'milk', milks) : ''}
        ${product.options.includes('x') ? group(o.extras, 'extra', extras) : ''}
        <div>
          <label for="note" style="font-weight:600;font-size:17px">${esc(o.note)}</label>
          <input id="note" class="text" maxlength="40" placeholder="${esc(o.notePlaceholder)}" autocomplete="off">
        </div>
        <div class="act">
          <button class="link-btn" data-act="cancel" type="button">${esc(o.cancel)}</button>
          <button class="pay" data-act="add" type="button"></button>
        </div>
      </div>
    </div>`);
  d.setAttribute('aria-labelledby', 'ot');

  const sync = () => {
    d.querySelectorAll<HTMLButtonElement>('[data-kind]').forEach((b) => {
      const k = b.dataset.kind!, id = b.dataset.id!;
      const on = k === 'extra'
        ? chosen.extras.some((e) => e.id === id)
        : (k === 'size' ? chosen.size?.id : chosen.milk?.id) === id;
      b.setAttribute('aria-pressed', String(on));
    });
    // The cup is the point: it shows the choice before the words do.
    const g = d.querySelector<SVGGElement>('.cup');
    if (g && chosen.size?.scalePct) g.style.transform = `scale(${chosen.size.scalePct / 100})`;
    d.querySelectorAll<SVGRectElement>('[data-milk]').forEach((r) => {
      const fill = chosen.milk ? (({ Whole: '#f8ead2', Skimmed: '#f4f1ea', Oat: '#dfc59b', Soy: '#ecdcb4' } as Record<string, string>)[chosen.milk.name]) : null;
      if (fill) r.setAttribute('fill', fill);
    });
    d.querySelector<HTMLButtonElement>('[data-act="add"]')!.textContent = o.add(money(total()));
  };

  d.addEventListener('click', async (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-kind],[data-act]');
    if (!el) return;
    if (el.dataset.kind) {
      const k = el.dataset.kind, id = el.dataset.id!;
      if (k === 'extra') {
        chosen.extras = chosen.extras.some((e) => e.id === id)
          ? chosen.extras.filter((e) => e.id !== id)
          : [...chosen.extras, extras.find((e) => e.id === id)!];
      } else if (k === 'size') chosen.size = sizes.find((x) => x.id === id) ?? null;
      else chosen.milk = milks.find((x) => x.id === id) ?? null;
      sync();
      return;
    }
    if (el.dataset.act === 'cancel') { closeDialog(); return; }
    if (el.dataset.act === 'add') {
      chosen.note = (d.querySelector<HTMLInputElement>('#note')?.value ?? '').trim();
      closeDialog();
      await addToOrder(product, chosen);
    }
  });

  sync();
  d.querySelector<HTMLButtonElement>('[data-act="add"]')?.focus();
}

async function addToOrder(
  product: Product,
  chosen: { size: OptionChoice | null; milk: OptionChoice | null; extras: OptionChoice[]; note: string },
) {
  const options = [chosen.size, chosen.milk, ...chosen.extras].filter(Boolean).map((x) => ({
    kind: x!.kind, id: x!.id, name: x!.name, surchargeBani: x!.surchargeBani,
  }));
  try {
    const orderId = await ensureOrder();
    await api.post(`/api/orders/${orderId}/lines`, {
      productId: product.id, quantity: 1, options,
      ...(chosen.note ? { note: chosen.note } : {}),
    }, { queue: true });
    await refreshOrder();
  } catch (e) {
    if (e instanceof ApiError && e.body.error === 'not_available') {
      const p = e.body.problem as { name: string };
      toast(L().order.repeatedNothing(p.name));
      await loadMenu();
    } else if (!(e instanceof Unreachable)) throw e;
  }
  render();
}

/* ---------------- till and receipt ---------------- */

function openTill() {
  const k = L().till;
  let method: 'cash' | 'card' = 'cash';
  let tip = 0;
  let tendered: number | null = null;
  let busy = false;

  const due = () => S.totalBani + tip;

  const d = showDialog('<div></div>');
  d.setAttribute('aria-labelledby', 'tt');

  const paint = () => {
    const amount = due();
    const notes = [...new Set([500, 1000, 5000, 10000].map((n) => Math.ceil(amount / n) * n))]
      .filter((n) => n > amount).slice(0, 3);
    const paid = tendered ?? amount;
    const short = method === 'cash' && paid < amount;

    const chip = (kind: string, value: string, label: string, on: boolean) =>
      `<button data-${kind}="${value}" aria-pressed="${on}" type="button">${esc(label)}</button>`;

    d.innerHTML = `
      <div class="two">
        <div class="side">
          <h2 id="tt">${esc(k.toPay)}</h2>
          <div class="big">${money(amount)}</div>
          <p>${tip ? esc(k.withTip(money(S.totalBani), money(tip))) : esc(k.noTipAdded)}</p>
          <p style="margin-top:auto">${esc(k.orderFor(S.orderNumber, S.customerName,
            S.service === 'takeaway' ? L().order.takeaway.toLowerCase() : L().order.sitIn.toLowerCase()))}</p>
        </div>
        <div class="body">
          <fieldset><legend>${esc(k.how)}</legend><div class="chips">
            ${chip('method', 'cash', k.cash, method === 'cash')}
            ${chip('method', 'card', k.card, method === 'card')}
          </div></fieldset>
          <fieldset><legend>${esc(k.tip)}</legend><div class="chips">
            ${[0, 200, 500, 1000].map((n) => chip('tip', String(n), n ? money(n) : k.noTip, tip === n)).join('')}
          </div></fieldset>
          ${method === 'cash' ? `
            <fieldset><legend>${esc(k.cashReceived)}</legend><div class="chips">
              ${chip('tendered', '', k.exact, tendered === null)}
              ${notes.map((n) => chip('tendered', String(n), money(n), tendered === n)).join('')}
            </div></fieldset>
            <div class="change">
              <span>${esc(short ? k.stillToPay : k.changeToGive)}</span>
              <b>${money(Math.abs(paid - amount))}</b>
            </div>` : `<p>${esc(k.cardInstruction)}</p>`}
          <div class="act">
            <button class="link-btn" data-act="back" type="button">${esc(k.back)}</button>
            <button class="pay" data-act="confirm" type="button" ${short || busy ? 'disabled' : ''}>
              ${esc(method === 'cash' ? k.confirmCash : k.confirmCard)}
            </button>
          </div>
        </div>
      </div>`;
  };

  d.addEventListener('click', async (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-method],[data-tip],[data-tendered],[data-act]');
    if (!el || busy) return;
    if (el.dataset.method) { method = el.dataset.method as 'cash' | 'card'; paint(); return; }
    if (el.dataset.tip !== undefined) { tip = Number(el.dataset.tip); tendered = null; paint(); return; }
    if (el.dataset.tendered !== undefined) {
      tendered = el.dataset.tendered ? Number(el.dataset.tendered) : null; paint(); return;
    }
    if (el.dataset.act === 'back') { closeDialog(); return; }
    if (el.dataset.act === 'confirm') {
      // Guard the double-tap at the UI too. The hub is the real defence
      // (one command id, UNIQUE(order_id)), but there is no reason to send
      // a second request we already know is a duplicate.
      busy = true; paint();
      await confirmPayment(method, tendered, tip);
    }
  });

  paint();
}

async function confirmPayment(method: 'cash' | 'card', tendered: number | null, tip: number) {
  const orderId = S.orderId!;

  // Minted ONCE and reused on every retry of this same payment. A fresh id
  // per attempt would make each retry a new command, and rule 9's protection
  // would never apply to the one action where it matters most.
  const commandId = newCommandId();

  try {
    const paid = await api.post<{ receiptId: string; changeBani: number }>(
      `/api/orders/${orderId}/pay`,
      { commandId, method, ...(tendered !== null ? { tenderedBani: tendered } : {}), tipBani: tip },
    );
    openReceipt(paid.receiptId, S.orderNumber, { change: paid.changeBani });
    return;
  } catch (e) {
    // A lost REPLY is not a failed payment. The request may well have
    // arrived, in which case the money is captured and a receipt is waiting.
    // Ask the hub what it actually has rather than throwing the sale away.
    const recovered = await findReceiptFor(orderId);
    if (recovered) {
      openReceipt(recovered.receiptId, S.orderNumber, { resumed: true });
      return;
    }
    closeDialog();
    toast(e instanceof Unreachable ? L().link.lost : L().common.tryAgain);
  }
}

/** Does the hub already hold a receipt for this order? */
async function findReceiptFor(orderId: string): Promise<{ receiptId: string } | null> {
  try {
    const w = await api.get<{
      unresolvedReceipts: Array<{ receiptId: string; orderId: string }>;
    }>('/api/unfinished');
    return w.unresolvedReceipts.find((r) => r.orderId === orderId) ?? null;
  } catch {
    return null;
  }
}

/**
 * The receipt screen.
 *
 * This is the screen that stops a customer being charged twice, so its job is
 * to be calm and to say what to do. It never looks like an error dialog.
 */
function openReceipt(receiptId: string, orderNumber: number, opts: { change?: number; resumed?: boolean } = {}) {
  const r = L().receipt;
  let state = 'payment_captured';
  let message = opts.resumed ? r.resumed : r.printing;
  let receiptNumber: number | null = null;
  let working = true;

  const d = showDialog('<div></div>');
  d.setAttribute('aria-labelledby', 'rt');
  // Never let Escape close a receipt that is still unresolved.
  d.addEventListener('cancel', (ev) => { if (working || state !== 'printed') ev.preventDefault(); });

  const stepClass = (step: 'paid' | 'sent' | 'printed') => {
    if (step === 'paid') return 'done';
    if (step === 'sent') return state === 'payment_captured' ? '' : 'done';
    if (state === 'printed') return 'done';
    if (state === 'failed' || state === 'needs_human' || state === 'pending_blocked') return 'bad';
    return working ? 'busy' : '';
  };

  const paint = () => {
    const settled = state === 'printed';
    const needsHuman = state === 'needs_human';
    d.innerHTML = `
      <div class="two">
        <div class="side">
          <h2 id="rt">${esc(opts.change ? L().till.changeToGive : L().till.toPay)}</h2>
          <div class="big">${money(opts.change ?? 0)}</div>
          <p style="margin-top:auto">${esc(L().till.orderFor(orderNumber, S.customerName,
            S.service === 'takeaway' ? L().order.takeaway.toLowerCase() : L().order.sitIn.toLowerCase()))}</p>
        </div>
        <div class="body">
          <ul class="steps">
            <li class="${stepClass('paid')}">${esc(r.steps.paid)}</li>
            <li class="${stepClass('sent')}">${esc(r.steps.sent)}</li>
            <li class="${stepClass('printed')}">${esc(r.steps.printed)}${
              receiptNumber !== null ? ` — #${receiptNumber}` : ''}</li>
          </ul>
          <p class="msg" role="status">${esc(message)}</p>
          ${needsHuman ? `
            <fieldset><legend>${esc(r.needsHumanAsk)}</legend><div class="chips">
              <button data-settle="yes" type="button">${esc(r.yesPrinted)}</button>
              <button data-settle="no" type="button">${esc(r.noPrinted)}</button>
            </div></fieldset>
            <div hidden data-number-row>
              <label for="rn" style="font-weight:600">${esc(r.enterNumber)}</label>
              <input id="rn" class="text" inputmode="numeric" autocomplete="off">
            </div>` : ''}
          <button class="pay" data-act="${settled ? 'next' : 'retry'}" type="button" ${working ? 'disabled' : ''}>
            ${esc(settled ? r.nextCustomer : r.retry)}
          </button>
        </div>
      </div>`;
  };

  const run = async () => {
    working = true; paint();
    try {
      const res = await api.post<{ result: { kind: string }; state: string; receiptNumber: number | null }>(
        `/api/receipts/${receiptId}/issue`, {},
      );
      state = res.state;
      receiptNumber = res.receiptNumber;
      message =
        state === 'printed' ? r.printed :
        state === 'needs_human' ? r.needsHuman :
        state === 'pending_blocked' ? r.blocked :
        state === 'unknown' ? r.checking :
        r.failed('');
    } catch (e) {
      message = e instanceof Unreachable ? r.blocked : r.needsHuman;
      state = 'failed';
    }
    working = false;
    paint();
  };

  d.addEventListener('click', async (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-act],[data-settle]');
    if (!el) return;

    if (el.dataset.settle === 'yes') {
      d.querySelector('[data-number-row]')?.removeAttribute('hidden');
      const num = d.querySelector<HTMLInputElement>('#rn');
      if (num && num.value) {
        await api.post(`/api/receipts/${receiptId}/settle`, { printed: true, receiptNumber: Number(num.value) });
        state = 'printed'; receiptNumber = Number(num.value); message = r.printed; paint();
      } else num?.focus();
      return;
    }
    if (el.dataset.settle === 'no') {
      await api.post(`/api/receipts/${receiptId}/settle`, { printed: false });
      state = 'failed'; message = r.failed(''); paint();
      return;
    }
    if (el.dataset.act === 'retry') { await run(); return; }
    if (el.dataset.act === 'next') {
      closeDialog();
      S.orderId = null; S.lines = []; S.totalBani = 0; S.customerName = ''; S.panelOpen = false;
      render();
    }
  });

  paint();
  void run();
}

/* ---------------- events ---------------- */

function wire() {
  root.addEventListener('click', async (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>(
      '[data-pin],[data-cat],[data-product],[data-act],[data-service],[data-less],[data-more],[data-undo]');
    if (!el) return;

    if (el.dataset.pin !== undefined) {
      const k = el.dataset.pin;
      if (k === 'clear') pin = pin.slice(0, -1);
      else if (k === 'ok') { await submitPin(); return; }
      else if (pin.length < 8) pin += k;
      signInError = '';
      render();
      if (pin.length === 4) void submitPin();
      return;
    }

    const act = el.dataset.act;
    if (act === 'lang') { lang = lang === 'ro' ? 'en' : 'ro'; saveLang(lang); render(); return; }
    if (act === 'barista') { location.hash = '#barista'; return; }
    if (act === 'openPanel') { S.panelOpen = true; render(); return; }
    if (act === 'closePanel') { S.panelOpen = false; render(); return; }
    if (act === 'pay') { if (S.lines.length) openTill(); return; }

    if (el.dataset.cat) { S.category = el.dataset.cat; S.search = ''; render(); return; }

    if (el.dataset.product && el.classList.contains('tile')) {
      const p = S.products.find((x) => x.id === el.dataset.product);
      if (!p) return;
      if (p.options) openOptions(p);
      else await addToOrder(p, { size: null, milk: null, extras: [], note: '' });
      return;
    }

    if (el.dataset.service) {
      S.service = el.dataset.service as 'takeaway' | 'sit_in';
      if (S.orderId) await api.post(`/api/orders/${S.orderId}/service`, { service: S.service }).catch(() => {});
      render();
      return;
    }

    if (el.dataset.less) {
      const line = S.lines.find((l) => l.id === el.dataset.less);
      if (!line) return;
      if (line.quantity > 1) {
        // A dedicated quantity route, NOT remove-and-re-add. Re-adding took a
        // fresh snapshot from the live menu, so stepping a line down after a
        // price change silently re-priced it — against rule 3 — and a line
        // could vanish entirely if the re-add were refused.
        await tryCall(() => api.post(`/api/orders/${S.orderId}/lines/${line.id}/quantity`,
          { quantity: line.quantity - 1 }, { queue: true }));
      } else {
        const res = await tryCall(() => api.post<{ undoId: string }>(
          `/api/orders/${S.orderId}/lines/${line.id}/remove`, {}, { queue: true }));
        if (res) {
          toast(L().order.removed(line.name), async () => {
            try { await api.post(`/api/undo/${res.undoId}`); await refreshOrder(); render(); }
            catch { toast(L().order.undoSuperseded); }
          });
        }
      }
      await refreshOrder();
      render();
      return;
    }

    if (el.dataset.more) {
      const line = S.lines.find((l) => l.id === el.dataset.more);
      if (!line) return;
      await tryCall(() => api.post(`/api/orders/${S.orderId}/lines/${line.id}/quantity`,
        { quantity: line.quantity + 1 }, { queue: true }));
      await refreshOrder();
      render();
      return;
    }

    if (el.dataset.undo) {
      const x = toasts.find((tt) => tt.id === el.dataset.undo);
      toasts = toasts.filter((tt) => tt.id !== el.dataset.undo);
      x?.undo?.();
      render();
      return;
    }

    if (act === 'repeat') {
      const orderId = await ensureOrder();
      const res = await tryCall(() => api.post<{ added: string[]; skipped: string[] }>(
        `/api/orders/${orderId}/repeat`, {}));
      if (res) {
        await refreshOrder();
        toast(
          res.added.length === 0 ? L().order.repeatedNothing(res.skipped.join(', ')) :
          res.skipped.length ? L().order.repeatedWithout(res.skipped.join(', ')) :
          L().order.repeated,
        );
      }
      render();
      return;
    }

    if (act === 'clear') {
      for (const l of S.lines) {
        await tryCall(() => api.post(`/api/orders/${S.orderId}/lines/${l.id}/remove`, {}, { queue: true }));
      }
      await refreshOrder();
      toast(L().order.cleared);
      render();
      return;
    }
  });

  root.addEventListener('input', (ev) => {
    const el = ev.target as HTMLInputElement;
    if (el.id === 'q') { S.search = el.value; render(); el.focus(); }
    if (el.id === 'cust') {
      S.customerName = el.value;
      if (S.orderId) void api.post(`/api/orders/${S.orderId}/customer`, { customerName: el.value }).catch(() => {});
    }
  });

  api.onUnsentChange = (n) => { S.unsent = n; render(); };
  api.onReachableChange = (ok) => { S.reachable = ok; render(); if (ok) void api.drain(); };
  setInterval(() => void api.drain(), 10_000);
}

/* ---------------- render ---------------- */

function render() {
  const focused = document.activeElement as HTMLElement | null;
  const focusId = focused?.id;
  const selStart = (focused as HTMLInputElement | null)?.selectionStart ?? null;

  root.innerHTML = S.signedIn ? renderCounter() : renderSignIn();

  if (focusId) {
    const again = document.getElementById(focusId) as HTMLInputElement | null;
    if (again) {
      again.focus();
      if (selStart !== null && 'setSelectionRange' in again) {
        try { again.setSelectionRange(selStart, selStart); } catch { /* not a text input */ }
      }
    }
  }
}

export async function start() {
  document.documentElement.lang = lang;
  wire();
  if (api.session) {
    try {
      await loadMenu();
      S.signedIn = { name: '', role: 'staff' };
      await resumeUnfinished();
    } catch { api.clearSession(); }
  }
  render();
}

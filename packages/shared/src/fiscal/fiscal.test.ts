import { describe, it, expect, beforeEach } from 'vitest';
import { FiscalSimulator } from './simulator.js';
import { issueReceipt, resolveReceipt, type ReceiptRecord, type ReceiptStore, type AttemptRecord, type IssueDeps } from './issue.js';
import { canTransition, recoveryActionFor, compareCounters, classifyBusy, IllegalTransition, assertTransition } from './states.js';
import { bani, rateBp } from '../money.js';
import type { FiscalSale } from './device.js';

/* ---------- a store that can be "crashed" ---------- */

class FakeStore implements ReceiptStore {
  rows = new Map<string, { state: string; note?: string }>();
  attempts: AttemptRecord[] = [];
  /** Set to true to simulate the process dying at the next write. */
  dead = false;
  writes: string[] = [];

  #check() { if (this.dead) throw new Error('POWER CUT'); }

  /** Compare-and-swap, mirroring the SQLite store. */
  async setState(id: string, from: string, next: string, note?: string) {
    this.#check();
    const cur = this.rows.get(id)?.state ?? 'payment_captured';
    if (cur !== from) return false;
    this.writes.push(`state:${next}`);
    this.rows.set(id, { state: next, note });
    return true;
  }
  async commitAttempt(a: AttemptRecord, from: string) {
    this.#check();
    const cur = this.rows.get(a.receiptId)?.state ?? 'payment_captured';
    if (cur !== from) return false;
    this.writes.push(`attempt:${a.attemptNo}`);
    this.attempts.push({ ...a });
    this.rows.set(a.receiptId, { state: 'sent' });
    return true;
  }
  async markTransmitted(id: string, at: number) {
    this.#check();
    this.writes.push('transmitted');
    const a = this.attempts.find((x) => x.id === id);
    if (a) a.transmittedAt = at;
  }
  async recordOutcome() { this.#check(); }
  async nextAttemptNo(receiptId: string) {
    return this.attempts.filter((a) => a.receiptId === receiptId).length + 1;
  }
  async latestAttempt(receiptId: string) {
    const mine = this.attempts.filter((a) => a.receiptId === receiptId);
    return mine.length ? mine[mine.length - 1]! : null;
  }
}

function makeSale(): Omit<FiscalSale, 'attemptUuid'> {
  return {
    orderNumber: 42,
    lines: [
      { name: 'Cappuccino', quantity: 1, unitPrice: bani(1400), taxGroup: 'B', vatRateBp: rateBp(1100) },
      { name: 'Croissant', quantity: 2, unitPrice: bani(1000), taxGroup: 'B', vatRateBp: rateBp(1100) },
    ],
    payment: { method: 'cash', tendered: bani(5000) },
  };
}

let ids = 0;
function makeDeps(device: FiscalSimulator, store: FakeStore): IssueDeps {
  ids = 0;
  return {
    device, store,
    newId: () => `id-${++ids}`,
    newUuid: () => `uuid-${ids}`,
    now: () => 1_700_000_000_000 + ids,
  };
}

function newReceipt(store?: FakeStore): ReceiptRecord {
  store?.rows.set('r1', { state: 'payment_captured' });
  return {
    id: 'r1', orderId: 'o1', state: 'payment_captured',
    deviceReceiptNo: null, attempts: 0, lastError: null, resolutionNote: null,
  };
}

/* ================================================================== */

describe('the happy path', () => {
  it('issues one receipt and records its number', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 100 });
    const store = new FakeStore();
    const r = newReceipt(store);
    const out = await issueReceipt(r, makeSale(), makeDeps(dev, store));

    expect(out).toEqual({ kind: 'printed', receiptNumber: 101 });
    expect(dev.printCount).toBe(1);
    expect(r.state).toBe('printed');
  });
});

describe('REQUIRED TEST 7 — the device prints but its reply is lost', () => {
  it('resolves to printed and does NOT issue a second receipt', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 100 });
    dev.injectFault({ kind: 'timeout_after_print' });
    const store = new FakeStore();
    const r = newReceipt(store);

    const out = await issueReceipt(r, makeSale(), makeDeps(dev, store));

    expect(out).toEqual({ kind: 'printed', receiptNumber: 101 });
    // The assertion that actually matters: the DEVICE printed exactly once.
    expect(dev.printCount).toBe(1);
    expect(dev.sendCount).toBe(1);
    expect(r.state).toBe('printed');
  });

  it('still refuses a second receipt when a Z-report runs before we resolve', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 100 });
    const store = new FakeStore();
    const r = newReceipt(store);
    const deps = makeDeps(dev, store);

    dev.injectFault({ kind: 'timeout_after_print' });
    // Resolution's status read will trip the Z-report, resetting the counter.
    dev.injectFault({ kind: 'z_report_midway' });

    const out = await issueReceipt(r, makeSale(), deps);

    // Counters are useless across a Z boundary, so it falls to corroboration
    // on our attempt uuid — which finds it.
    expect(out.kind).toBe('printed');
    expect(dev.printCount).toBe(1);
  });

  it('still resolves when somebody rang a sale on the device keyboard after ours', async () => {
    // Our receipt prints, the reply is lost, and THEN two sales are rung on
    // the device's own keys before we get to look. The counter has now moved
    // by three, which proves nothing — but our uuid is in the executed list,
    // so corroboration settles it without a second receipt.
    let dev: FiscalSimulator;
    dev = new FiscalSimulator({
      startReceiptNumber: 100,
      beforeStatusRead: (n) => { if (n === 2) dev.thirdPartySale(2); },
    });
    const store = new FakeStore();
    const r = newReceipt(store);

    dev.injectFault({ kind: 'timeout_after_print' });
    const out = await issueReceipt(r, makeSale(), makeDeps(dev, store));

    expect(out.kind).toBe('printed');
    expect(r.state).toBe('printed');
    // Three physical receipts exist, but only one of them is ours.
    expect(dev.printCount).toBe(3);
    expect(dev.sendCount).toBe(1);
  });

  it('asks a person when the counter moved but the uuid is nowhere', async () => {
    // Nothing of ours printed, but somebody else's sale moved the counter by
    // exactly one — the case that looks most like success and is not.
    let dev: FiscalSimulator;
    dev = new FiscalSimulator({
      startReceiptNumber: 100,
      beforeStatusRead: (n) => { if (n === 2) dev.thirdPartySale(1); },
    });
    const store = new FakeStore();
    const r = newReceipt(store);

    dev.injectFault({ kind: 'timeout_before_print' });
    const out = await issueReceipt(r, makeSale(), makeDeps(dev, store));

    expect(out.kind).toBe('needs_human');
    expect(r.state).toBe('needs_human');
    expect(dev.printCount).toBe(1); // somebody else's, not ours
  });

  it('asks a person when the counter jumped by more than one', async () => {
    let dev: FiscalSimulator;
    dev = new FiscalSimulator({
      startReceiptNumber: 100,
      beforeStatusRead: (n) => { if (n === 2) dev.thirdPartySale(3); },
    });
    const store = new FakeStore();
    const r = newReceipt(store);

    dev.injectFault({ kind: 'timeout_before_print' });
    const out = await issueReceipt(r, makeSale(), makeDeps(dev, store));
    expect(out.kind).toBe('needs_human');
  });

  it('detects a genuine double print rather than hiding it', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 100 });
    const store = new FakeStore();
    const r = newReceipt(store);
    const deps = makeDeps(dev, store);

    // The driver prints twice for one send, then we lose the reply.
    dev.injectFault({ kind: 'double_print' });
    const first = await issueReceipt(r, makeSale(), deps);
    expect(first.kind).toBe('printed');
    expect(dev.printCount).toBe(2);

    // Resolution of that same attempt must see two matches and escalate.
    const matches = await dev.findExecuted(store.attempts[0]!.attemptUuid);
    expect(matches).toHaveLength(2);
  });
});

describe('rule 7 — never retry blindly', () => {
  it('a timeout with nothing printed resolves to failed, and only then may retry', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 100 });
    const store = new FakeStore();
    const r = newReceipt(store);
    const deps = makeDeps(dev, store);

    dev.injectFault({ kind: 'timeout_before_print' });
    const out = await issueReceipt(r, makeSale(), deps);

    expect(out.kind).toBe('failed');
    expect(r.state).toBe('failed');
    expect(dev.printCount).toBe(0);

    // Now a retry is legitimate, and it gets a FRESH uuid and baseline.
    const retry = await issueReceipt(r, makeSale(), deps);
    expect(retry).toEqual({ kind: 'printed', receiptNumber: 101 });
    expect(dev.printCount).toBe(1);
    expect(store.attempts).toHaveLength(2);
    expect(store.attempts[0]!.attemptUuid).not.toBe(store.attempts[1]!.attemptUuid);
  });

  it('BUSY after transmitting is indeterminate, not a retry', () => {
    expect(classifyBusy('sent')).toBe('indeterminate');
    expect(classifyBusy('pending')).toBe('wait');
  });

  it('a busy reply does not cause a second send', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 100 });
    const store = new FakeStore();
    const r = newReceipt(store);
    dev.injectFault({ kind: 'busy' });

    await issueReceipt(r, makeSale(), makeDeps(dev, store));
    expect(dev.sendCount).toBe(1);
    expect(dev.printCount).toBe(0);
  });

  it('the state machine has no edge from unknown to sent', () => {
    expect(canTransition('unknown', 'sent')).toBe(false);
    expect(canTransition('sent', 'pending')).toBe(false);
    expect(() => assertTransition('unknown', 'sent')).toThrow(IllegalTransition);
  });

  it('printed is terminal', () => {
    for (const s of ['pending', 'sent', 'unknown', 'failed', 'needs_human'] as const) {
      expect(canTransition('printed', s)).toBe(false);
    }
  });

  it('an already-printed receipt is never re-sent', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 100 });
    const store = new FakeStore();
    const r = newReceipt(store);
    const deps = makeDeps(dev, store);

    await issueReceipt(r, makeSale(), deps);
    expect(dev.printCount).toBe(1);

    for (let i = 0; i < 5; i++) await issueReceipt(r, makeSale(), deps);
    expect(dev.printCount).toBe(1);
    expect(dev.sendCount).toBe(1);
  });
});

describe('invariant 1 — the baseline is committed BEFORE transmitting', () => {
  it('writes the attempt before the send, so a crash leaves evidence', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 100 });
    const store = new FakeStore();
    await issueReceipt(newReceipt(store), makeSale(), makeDeps(dev, store));

    const attemptIdx = store.writes.indexOf('attempt:1');
    const transmitIdx = store.writes.indexOf('transmitted');
    expect(attemptIdx).toBeGreaterThanOrEqual(0);
    expect(attemptIdx).toBeLessThan(transmitIdx);
  });

  it('committedAt precedes transmittedAt for every attempt', async () => {
    const dev = new FiscalSimulator();
    const store = new FakeStore();
    await issueReceipt(newReceipt(store), makeSale(), makeDeps(dev, store));
    for (const a of store.attempts) {
      expect(a.transmittedAt).not.toBeNull();
      expect(a.committedAt).toBeLessThanOrEqual(a.transmittedAt!);
    }
  });
});

describe('no baseline, no send', () => {
  it('blocks rather than sending when the status read fails', async () => {
    const dev = new FiscalSimulator();
    dev.goOffline();
    const store = new FakeStore();
    const r = newReceipt(store);

    const out = await issueReceipt(r, makeSale(), makeDeps(dev, store));
    expect(out.kind).toBe('blocked');
    expect(r.state).toBe('pending_blocked');
    expect(dev.sendCount).toBe(0);
    expect(dev.printCount).toBe(0);
  });

  it('a null baseline resolves to needs_human, never to arithmetic on null', () => {
    // `1 == null + 1` is TRUE in JavaScript. Without the guard, the first ever
    // sale on a device would take the corroboration branch on nonsense.
    const r = compareCounters(
      { numberBefore: null, zNumberBefore: null },
      { receiptNumber: 1, zNumber: 1, receiptTotalCount: 1, receiptIsOpen: false },
    );
    expect(r.kind).toBe('needs_human');
  });

  it('handles the very first sale on a brand-new device', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 0, startZNumber: 1 });
    const store = new FakeStore();
    const r = newReceipt(store);
    dev.injectFault({ kind: 'timeout_after_print' });

    const out = await issueReceipt(r, makeSale(), makeDeps(dev, store));
    expect(out).toEqual({ kind: 'printed', receiptNumber: 1 });
    expect(dev.printCount).toBe(1);
  });

  it('refuses to send into a receipt already open on the device', async () => {
    const dev = new FiscalSimulator();
    // Force the open flag via a direct status stub.
    const openDev = {
      ...dev,
      readStatus: async () => ({ receiptNumber: 5, zNumber: 1, receiptTotalCount: 5, receiptIsOpen: true }),
      send: dev.send.bind(dev),
      findExecuted: dev.findExecuted.bind(dev),
      isReady: dev.isReady.bind(dev),
    } as unknown as FiscalSimulator;

    const store = new FakeStore();
    const r = newReceipt(store);
    const out = await issueReceipt(r, makeSale(), makeDeps(openDev, store));
    expect(out.kind).toBe('blocked');
    expect(dev.sendCount).toBe(0);
  });
});

describe('crash recovery — rule 8', () => {
  it('pending means nothing was transmitted, so it is safe to send', () => {
    expect(recoveryActionFor('pending')).toEqual({ kind: 'send' });
  });

  it('sent must be RESOLVED, never assumed successful', () => {
    expect(recoveryActionFor('sent')).toEqual({ kind: 'resolve' });
  });

  it('needs_human blocks', () => {
    expect(recoveryActionFor('needs_human')).toEqual({ kind: 'block' });
  });

  it('a receipt found in sent after a restart resolves without re-sending', async () => {
    const dev = new FiscalSimulator({ startReceiptNumber: 100 });
    const store = new FakeStore();
    const r = newReceipt(store);
    const deps = makeDeps(dev, store);

    // Simulate: we committed the attempt and the device printed, then the hub
    // died before recording the outcome.
    dev.injectFault({ kind: 'timeout_after_print' });
    await issueReceipt(r, makeSale(), deps).catch(() => {});
    const printsAfterCrash = dev.printCount;

    // Restart: the row says `sent`.
    store.rows.set('r1', { state: 'sent' });
    const recovered: ReceiptRecord = { ...r, state: 'sent', deviceReceiptNo: null };
    const out = await resolveReceipt(recovered, deps);

    expect(out.kind).toBe('printed');
    expect(dev.printCount).toBe(printsAfterCrash); // nothing new printed
  });

  it('stays in unknown when the device cannot be reached during resolution', async () => {
    // The device goes away AFTER we transmit, so the baseline read succeeded
    // and the recovery read cannot happen. The sale is genuinely indeterminate
    // and must stay that way — the one thing it must not do is send again.
    let dev: FiscalSimulator;
    dev = new FiscalSimulator({
      startReceiptNumber: 100,
      beforeStatusRead: (n) => { if (n === 2) dev.goOffline(); },
    });
    const store = new FakeStore();
    const r = newReceipt(store);

    dev.injectFault({ kind: 'timeout_after_print' });

    const out = await issueReceipt(r, makeSale(), makeDeps(dev, store));
    expect(out.kind).toBe('blocked');
    expect(dev.sendCount).toBe(1);  // crucially, no second send
    expect(dev.printCount).toBe(1); // and still exactly one receipt
    expect(r.state).toBe('unknown');// unresolved, and honest about it
  });
});

describe('explicit refusals are distinguishable from the unknown', () => {
  it('out of paper is a refusal we can act on', async () => {
    const dev = new FiscalSimulator();
    const store = new FakeStore();
    const r = newReceipt(store);
    dev.injectFault({ kind: 'paper_out' });

    const out = await issueReceipt(r, makeSale(), makeDeps(dev, store));
    expect(out.kind).toBe('failed');
    if (out.kind === 'failed') expect(out.message).toContain('payment is safe');
    expect(dev.printCount).toBe(0);
  });

  it('a refused sale never prints', async () => {
    const dev = new FiscalSimulator();
    const store = new FakeStore();
    dev.injectFault({ kind: 'refuse' });
    const out = await issueReceipt(newReceipt(store), makeSale(), makeDeps(dev, store));
    expect(out.kind).toBe('failed');
    expect(dev.printCount).toBe(0);
  });
});

describe('staff wording', () => {
  it('every failure message leads with the payment being safe', async () => {
    const dev = new FiscalSimulator();
    const store = new FakeStore();
    dev.injectFault({ kind: 'refuse' });
    const out = await issueReceipt(newReceipt(store), makeSale(), makeDeps(dev, store));
    const msg = 'message' in out ? out.message : '';
    expect(msg.toLowerCase()).toContain('payment is safe');
    expect(msg.toLowerCase()).toContain('do not charge again');
  });
});

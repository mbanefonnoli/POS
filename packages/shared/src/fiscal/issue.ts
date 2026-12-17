/**
 * Issuing a receipt, and recovering when that goes wrong.
 *
 * The persistence layer is injected as a small port so this can be driven in a
 * unit test by a fake that can be "crashed" at any point. The hub supplies a
 * SQLite-backed one.
 *
 * Specification: docs/02-fiscal-receipt-states.md
 */

import type { FiscalDevice, FiscalSale } from './device.js';
import { StatusUnavailable } from './device.js';
import {
  type ReceiptState, type Baseline, type Resolution,
  compareCounters, corroborate, assertTransition, classifyBusy,
} from './states.js';

export interface ReceiptRecord {
  readonly id: string;
  readonly orderId: string;
  state: ReceiptState;
  deviceReceiptNo: number | null;
  attempts: number;
  lastError: string | null;
  resolutionNote: string | null;
}

export interface AttemptRecord {
  readonly id: string;
  readonly receiptId: string;
  readonly attemptNo: number;
  readonly attemptUuid: string;
  readonly numberBefore: number | null;
  readonly zNumberBefore: number | null;
  readonly committedAt: number;
  transmittedAt: number | null;
}

/**
 * The persistence port.
 *
 * `commitAttempt` is the load-bearing one. It must make the attempt and the
 * `sent` state DURABLE before it returns, because `send()` is called straight
 * afterwards and a crash in between must leave evidence that something may
 * have been transmitted.
 */
export interface ReceiptStore {
  /**
   * Compare-and-swap. Returns false if the row is no longer in `from` —
   * meaning another request moved it and this one has lost the race.
   *
   * This is not defensive padding. The first version of this interface took
   * only `next`, so two concurrent issue requests each held their own stale
   * in-memory copy and one could write the state BACKWARDS to `pending`,
   * take a second attempt number, and transmit a second legal receipt.
   */
  setState(receiptId: string, from: ReceiptState, next: ReceiptState, note?: string): Promise<boolean>;
  /**
   * Durably write the baseline AND the `sent` state in one transaction,
   * only if the row is still in `from`. Returns false if it is not.
   */
  commitAttempt(a: AttemptRecord, from: ReceiptState): Promise<boolean>;
  markTransmitted(attemptId: string, at: number): Promise<void>;
  recordOutcome(receiptId: string, r: Resolution): Promise<void>;
  nextAttemptNo(receiptId: string): Promise<number>;
  latestAttempt(receiptId: string): Promise<AttemptRecord | null>;
}

export interface IssueDeps {
  readonly device: FiscalDevice;
  readonly store: ReceiptStore;
  readonly newId: () => string;
  readonly newUuid: () => string;
  readonly now: () => number;
  /** Called whenever staff-visible status changes. */
  readonly onStatus?: (state: ReceiptState, message: string) => void;
}

export type IssueResult =
  | { kind: 'printed'; receiptNumber: number }
  | { kind: 'failed'; message: string; retryable: true }
  | { kind: 'blocked'; message: string }
  | { kind: 'needs_human'; message: string }
  /** Another request is already handling this receipt. Nothing was sent. */
  | { kind: 'busy'; message: string };

/**
 * Issue a receipt for a sale whose payment is ALREADY committed.
 *
 * Rule 6: the caller must have written the payment and the sale id before
 * calling this. Nothing here takes money.
 */
export async function issueReceipt(
  receipt: ReceiptRecord,
  sale: Omit<FiscalSale, 'attemptUuid'>,
  deps: IssueDeps,
): Promise<IssueResult> {
  const { device, store, now } = deps;

  if (receipt.state === 'printed') {
    // Terminal. Never re-send. This is not an error — a duplicate request for
    // an already-printed receipt is exactly what idempotency should absorb.
    return { kind: 'printed', receiptNumber: receipt.deviceReceiptNo! };
  }
  if (receipt.state === 'unknown' || receipt.state === 'sent') {
    // Rule 7: an indeterminate receipt is resolved, never re-sent.
    return resolveReceipt(receipt, deps);
  }
  if (receipt.state === 'needs_human') {
    return { kind: 'needs_human', message: receipt.resolutionNote ?? 'A person must check the device.' };
  }

  // ---- Step 1: read the baseline. No baseline, no send. ----
  let before;
  try {
    before = await device.readStatus();
  } catch (e) {
    if (e instanceof StatusUnavailable) {
      await transition(receipt, 'pending_blocked', deps, e.message);
      return {
        kind: 'blocked',
        message: 'The fiscal device cannot be reached. The payment is safe. Nothing has been sent.',
      };
    }
    throw e;
  }

  if (before.receiptIsOpen === true) {
    // A receipt is already open on the device. Sending into that would append
    // our lines to somebody else's receipt.
    await transition(receipt, 'pending_blocked', deps, 'a receipt is already open on the device');
    return {
      kind: 'blocked',
      message: 'A receipt is already open on the fiscal device. Close it on the device, then try again.',
    };
  }

  // Reach `pending` from wherever we are, so the compare-and-swap below has a
  // known state to swap from. `failed` belongs here too: that is the retry
  // path after staff clear a jam, and leaving it out made every retry lose
  // the swap and report itself busy.
  if (receipt.state !== 'pending') {
    const moved = await transition(receipt, 'pending', deps);
    if (!moved) {
      return { kind: 'busy', message: 'This receipt is already being issued. Wait a moment and look again.' };
    }
  }

  // ---- Step 2: COMMIT the evidence, THEN transmit. ----
  //
  // This ordering is invariant 1 and it is the whole reason a power cut cannot
  // cause a double receipt. If the commit happened after the POST, a crash
  // between them would leave the row in `pending`, recovery would re-send, and
  // the customer would get a second legal receipt.
  const attempt: AttemptRecord = {
    id: deps.newId(),
    receiptId: receipt.id,
    attemptNo: await store.nextAttemptNo(receipt.id),
    attemptUuid: deps.newUuid(),
    numberBefore: before.receiptNumber,
    zNumberBefore: before.zNumber,
    committedAt: now(),
    transmittedAt: null,
  };

  // The compare-and-swap. If another request has moved this receipt while we
  // were reading the device, we lose and send NOTHING. Without this, two
  // concurrent issues print two legal receipts for one sale.
  const won = await store.commitAttempt(attempt, 'pending');
  if (!won) {
    return {
      kind: 'busy',
      message: 'This receipt is already being issued. Wait a moment and look again.',
    };
  }
  receipt.state = 'sent';
  receipt.attempts = attempt.attemptNo;
  deps.onStatus?.('sent', 'Sending the sale to the fiscal device.');

  // ---- Step 3: transmit ----
  const transmittedAt = now();
  await store.markTransmitted(attempt.id, transmittedAt);

  const outcome = await device.send({ ...sale, attemptUuid: attempt.attemptUuid });

  switch (outcome.kind) {
    case 'printed': {
      const r: Resolution = {
        kind: 'printed',
        receiptNumber: outcome.receiptNumber,
        zNumber: outcome.zNumber,
        evidence: 'device confirmed issuance',
      };
      await settle(receipt, r, deps);
      return { kind: 'printed', receiptNumber: outcome.receiptNumber };
    }

    case 'refused': {
      await transition(receipt, 'failed', deps, `${outcome.code}: ${outcome.message}`);
      return {
        kind: 'failed',
        retryable: true,
        message: `The receipt was not issued: ${outcome.message} The payment is safe, so do not charge again.`,
      };
    }

    case 'indeterminate': {
      // Includes BUSY. We have transmitted, so a busy response may be our own
      // attempt still running — classifyBusy() says indeterminate, not wait.
      void classifyBusy('sent');
      await transition(receipt, 'unknown', deps, outcome.reason);
      return resolveReceipt(receipt, deps);
    }
  }
}

/**
 * Resolve an indeterminate receipt. Rule 7.
 *
 * There is no path from here to a send. The only outcomes are a proven result
 * or a person.
 */
export async function resolveReceipt(
  receipt: ReceiptRecord,
  deps: IssueDeps,
): Promise<IssueResult> {
  const { device, store } = deps;
  deps.onStatus?.('unknown', 'Checking whether the receipt was already issued.');

  if (receipt.state === 'sent') await transition(receipt, 'unknown', deps, 'resolving');

  const attempt = await store.latestAttempt(receipt.id);
  const baseline: Baseline = {
    numberBefore: attempt?.numberBefore ?? null,
    zNumberBefore: attempt?.zNumberBefore ?? null,
  };

  let after;
  try {
    after = await device.readStatus();
  } catch {
    // Stay in `unknown`. We do NOT fall through to a send.
    return {
      kind: 'blocked',
      message: 'Cannot reach the fiscal device to check. The payment is safe. Do not charge again.',
    };
  }

  const step = compareCounters(baseline, after);

  let resolution: Resolution;
  if (step.kind === 'corroborate') {
    let matches: readonly import('./device.js').ExecutedReceipt[] = [];
    try {
      matches = attempt ? await device.findExecuted(attempt.attemptUuid) : [];
    } catch {
      resolution = { kind: 'needs_human', evidence: `${step.reason}; could not read the driver's executed receipts` };
      await settle(receipt, resolution, deps);
      return toResult(resolution);
    }
    resolution = corroborate(matches, step.reason);
  } else {
    resolution = step;
  }

  await settle(receipt, resolution, deps);
  return toResult(resolution);
}

function toResult(r: Resolution): IssueResult {
  switch (r.kind) {
    case 'printed':
      return { kind: 'printed', receiptNumber: r.receiptNumber };
    case 'failed':
      return {
        kind: 'failed',
        retryable: true,
        message: 'The receipt was not issued. The payment is safe, so do not charge again.',
      };
    case 'needs_human':
      return {
        kind: 'needs_human',
        message:
          'The payment is safe, so do not charge again. We cannot tell whether the receipt printed. ' +
          'Check the fiscal device and tell us what you see.',
      };
  }
}

async function settle(receipt: ReceiptRecord, r: Resolution, deps: IssueDeps): Promise<void> {
  await transition(receipt, r.kind, deps, r.evidence);
  if (r.kind === 'printed') receipt.deviceReceiptNo = r.receiptNumber;
  await deps.store.recordOutcome(receipt.id, r);
}

async function transition(
  receipt: ReceiptRecord,
  to: ReceiptState,
  deps: IssueDeps,
  note?: string,
): Promise<boolean> {
  if (receipt.state === to) return true;
  assertTransition(receipt.state, to);
  const from = receipt.state;
  const won = await deps.store.setState(receipt.id, from, to, note);
  if (!won) return false;   // somebody else moved it; our copy is stale
  receipt.state = to;
  if (note !== undefined) receipt.lastError = note;
  return true;
}

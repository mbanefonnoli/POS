/**
 * The fiscal receipt state machine, as pure logic.
 *
 * Deliberately free of I/O, database and clock so that every branch — including
 * the ones that only happen during a power cut — is reachable in a unit test.
 * The hub wires it to a real device; the tests drive it directly.
 *
 * Specification: docs/02-fiscal-receipt-states.md
 */

import type { DeviceStatus, ExecutedReceipt } from './device.js';

export type ReceiptState =
  | 'payment_captured'
  | 'pending'
  | 'pending_blocked'
  | 'sent'
  | 'printed'
  | 'failed'
  | 'unknown'
  | 'needs_human';

/** States that still need work. Used by crash recovery and the update gate. */
export const UNRESOLVED: readonly ReceiptState[] = [
  'payment_captured', 'pending', 'pending_blocked', 'sent', 'unknown', 'failed', 'needs_human',
];

/** States that block a hub update outright. docs/00-architecture.md §4.4. */
export const BLOCKS_UPDATE: readonly ReceiptState[] = ['pending', 'sent', 'unknown', 'needs_human'];

/* ------------------------------------------------------------------ *
 * Crash recovery — rule 8
 * ------------------------------------------------------------------ */

export type RecoveryAction =
  | { kind: 'send' }          // safe: nothing was transmitted
  | { kind: 'resolve' }       // must query the device before anything else
  | { kind: 'check_device' }  // no baseline; re-check readiness first
  | { kind: 'offer_retry' }   // staff-visible, awaiting a decision
  | { kind: 'block' }         // needs a person
  | { kind: 'done' };

/**
 * What to do with a receipt found in each state after a restart.
 *
 * The critical row is `sent -> resolve`. A process that died mid-flight does
 * not know the outcome and must not assume the optimistic case.
 *
 * The second critical row is `pending -> send`. That is only safe because of
 * invariant 1: the `sent` state is committed BEFORE transmission, so a row
 * still reading `pending` provably never reached the device. Reverse the write
 * order and this row becomes a double receipt.
 */
export function recoveryActionFor(state: ReceiptState): RecoveryAction {
  switch (state) {
    case 'payment_captured': return { kind: 'send' };
    case 'pending':          return { kind: 'send' };
    case 'pending_blocked':  return { kind: 'check_device' };
    case 'sent':             return { kind: 'resolve' };
    case 'unknown':          return { kind: 'resolve' };
    case 'failed':           return { kind: 'offer_retry' };
    case 'needs_human':      return { kind: 'block' };
    case 'printed':          return { kind: 'done' };
  }
}

/* ------------------------------------------------------------------ *
 * Resolution — rule 7
 * ------------------------------------------------------------------ */

export interface Baseline {
  /** currentReceiptNumber read and COMMITTED before transmitting. */
  readonly numberBefore: number | null;
  readonly zNumberBefore: number | null;
}

export type Resolution =
  | { kind: 'printed'; receiptNumber: number; zNumber: number; evidence: string }
  | { kind: 'failed'; evidence: string }
  | { kind: 'needs_human'; evidence: string };

/**
 * Step 1 of resolution: compare counters.
 *
 * Returns `corroborate` when the counters alone cannot settle it — which is
 * most of the interesting cases, and deliberately so.
 */
export function compareCounters(
  baseline: Baseline,
  after: DeviceStatus,
): Resolution | { kind: 'corroborate'; reason: string } {
  const { numberBefore: B, zNumberBefore: ZB } = baseline;

  // Guard. Without a baseline we cannot reason at all.
  //
  // This is not defensive padding: `numberBefore` is nullable, the first ever
  // sale on a device has no prior receipt, and a pre-send status read can
  // fail. Without this guard `A === B + 1` would be evaluated against null —
  // and in JavaScript `1 == null + 1` is TRUE, so the first sale of a device's
  // life would silently take the corroboration branch on meaningless
  // arithmetic.
  if (B === null || ZB === null) {
    return { kind: 'needs_human', evidence: 'no baseline was recorded before sending' };
  }

  const A = after.receiptNumber;
  const ZA = after.zNumber;

  if (ZA !== ZB) {
    // A Z-report ran between our two reads, so the receipt counter reset and
    // comparing numbers proves nothing either way.
    return { kind: 'corroborate', reason: `Z-report ran between reads (${ZB} -> ${ZA})` };
  }

  if (A === B) {
    return { kind: 'failed', evidence: `receipt counter did not move (still ${A})` };
  }

  if (A > B) {
    // The counter moved. That tells us SOMETHING printed — it does not tell us
    // whose. The device has its own keyboard, so even a move of exactly one
    // may be somebody else's sale.
    //
    // Note this corroborates on any forward move, not only +1. An earlier
    // draft sent A > B+1 straight to needs_human, which was needlessly
    // conservative: we hold positive evidence (our own attempt uuid in the
    // driver's executed list) that can settle it outright. Interrupting staff
    // mid-rush when the answer is knowable is a real cost, and corroboration
    // is positive proof rather than inference — if it cannot find our id, we
    // still end up asking a person.
    const moved = A - B;
    return {
      kind: 'corroborate',
      reason: moved === 1
        ? `counter moved by one (${B} -> ${A})`
        : `counter moved by ${moved} (${B} -> ${A}); other sales were rung on the device`,
    };
  }

  // A < B with no Z-report. The counter cannot run backwards on its own.
  return {
    kind: 'needs_human',
    evidence: `counter went backwards (${B} -> ${A}) with no Z-report`,
  };
}

/**
 * Step 2: settle it against the driver's record of what it actually executed.
 *
 * Two matches is a genuine double print. It goes to a person — never silently
 * deduplicated, because reconciliation has to see it.
 */
export function corroborate(
  matches: readonly ExecutedReceipt[],
  reason: string,
): Resolution {
  if (matches.length === 1) {
    const m = matches[0]!;
    return {
      kind: 'printed',
      receiptNumber: m.receiptNumber,
      zNumber: m.zNumber,
      evidence: `${reason}; our attempt id found in the driver's executed receipts`,
    };
  }
  if (matches.length > 1) {
    return {
      kind: 'needs_human',
      evidence: `${reason}; our attempt id appears ${matches.length} times — a receipt may have printed twice`,
    };
  }
  return {
    kind: 'needs_human',
    evidence: `${reason}; our attempt id was not found in the driver's executed receipts`,
  };
}

/* ------------------------------------------------------------------ *
 * Transition guard
 * ------------------------------------------------------------------ */

const ALLOWED: Record<ReceiptState, readonly ReceiptState[]> = {
  // A device that cannot be reached blocks us before we ever reach `pending`.
  payment_captured: ['pending', 'pending_blocked'],
  pending:          ['sent', 'pending_blocked'],
  pending_blocked:  ['pending', 'needs_human'],
  // NOTE: 'sent' can never go back to 'pending'. Once something may have been
  // transmitted, the only honest moves are a confirmed outcome or 'unknown'.
  sent:             ['printed', 'failed', 'unknown'],
  failed:           ['pending', 'needs_human'],
  // NOTE: 'unknown' cannot reach 'sent'. Rule 7. The only way out is through
  // resolution, which yields one of these three.
  unknown:          ['printed', 'failed', 'needs_human'],
  needs_human:      ['printed', 'failed'],
  printed:          [], // terminal
};

export function canTransition(from: ReceiptState, to: ReceiptState): boolean {
  return ALLOWED[from].includes(to);
}

export class IllegalTransition extends Error {
  constructor(from: ReceiptState, to: ReceiptState) {
    super(`illegal fiscal receipt transition: ${from} -> ${to}`);
    this.name = 'IllegalTransition';
  }
}

export function assertTransition(from: ReceiptState, to: ReceiptState): void {
  if (!canTransition(from, to)) throw new IllegalTransition(from, to);
}

/* ------------------------------------------------------------------ *
 * Driver responses
 * ------------------------------------------------------------------ */

/**
 * How a BUSY response is classified. This is a correctness decision, not a
 * detail.
 *
 * DxPrint returns HTTP 400 "Bonul este in executie. Incercati din nou!" when a
 * receipt is in execution — and that receipt may be OUR OWN earlier attempt
 * whose reply we lost. Reading it as "the device is occupied, nothing of ours
 * was accepted" and re-posting prints twice.
 *
 * So it depends entirely on whether we have transmitted yet:
 *   - busy while `pending`  -> nothing was sent. Wait and try. Safe.
 *   - busy while `sent`     -> indeterminate. Resolve. Never resend.
 */
export function classifyBusy(currentState: ReceiptState): 'wait' | 'indeterminate' {
  return currentState === 'sent' ? 'indeterminate' : 'wait';
}

/**
 * The driver's own timeout message literally ends in "Reincercati" — retry.
 * We deliberately disobey it: a timeout is exactly the case where rule 7
 * forbids a blind retry. Exported so the test can assert the intent explicitly
 * rather than it being an accident of control flow.
 */
export const IGNORE_DRIVER_RETRY_ADVICE = true;

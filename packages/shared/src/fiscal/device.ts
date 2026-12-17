/**
 * The FiscalDevice interface.
 *
 * This is the ONLY coupling point between the system and a fiscal device.
 * There are two implementations: a simulator, and (once hardware exists) a
 * DxPrint adapter. Everything above this interface is device-agnostic.
 *
 * Rule 5: only the approved fiscal device issues the legal receipt. Nothing in
 * this file prints anything itself.
 *
 * The shape is driven by one requirement above all others — rule 7's
 * "find out from the device or driver whether it was issued before any retry".
 * That is why `readStatus()` exists and why it is called BEFORE every send,
 * not only after a failure.
 *
 * Modelled on DxPrint's published OpenAPI:
 *   GET  /receipts/status -> getLastReceiptStatus
 *   POST /receipts        -> printSaleReceipt (accepts a client `uuid`)
 * See docs/00-architecture.md §1 for the sources.
 */

import type { Bani, RateBp } from '../money.js';

/* ------------------------------------------------------------------ *
 * What we ask the device
 * ------------------------------------------------------------------ */

export interface FiscalLine {
  /** The snapshot name from the order line. Rule 3. */
  readonly name: string;
  readonly quantity: number;
  /** Unit price, VAT-inclusive, in bani. */
  readonly unitPrice: Bani;
  /** The device's own tax group letter, from the product's VAT group. */
  readonly taxGroup: string;
  readonly vatRateBp: RateBp;
}

export interface FiscalSale {
  /**
   * Unique per TRANSMISSION ATTEMPT, not per sale. Sent to the driver as
   * `uuid`, which it stores alongside the receipt copy in `executate/`.
   *
   * Per attempt rather than per sale because a sale that is sent twice must
   * leave two distinguishable traces — otherwise a genuine double print is
   * invisible to reconciliation. See docs/02-fiscal-receipt-states.md §3.
   */
  readonly attemptUuid: string;
  readonly lines: readonly FiscalLine[];
  readonly payment: { readonly method: 'cash' | 'card'; readonly tendered: Bani };
  /** Order number, printed on the receipt so staff can match it to a cup. */
  readonly orderNumber: number;
}

/* ------------------------------------------------------------------ *
 * What the device tells us
 * ------------------------------------------------------------------ */

/**
 * The recovery primitive. Everything in rule 7 rests on this.
 *
 * Field names follow DxPrint's `ReceiptStatus` schema so the adapter is a
 * straight mapping with nowhere for a translation bug to hide.
 */
export interface DeviceStatus {
  /** `currentReceiptNumber`. Resets at a Z-report — hence zNumber below. */
  readonly receiptNumber: number;
  /** `currentZNumber`. Without this, comparing receipt numbers is meaningless. */
  readonly zNumber: number;
  readonly receiptTotalCount: number;
  /**
   * Whether a receipt is currently OPEN on the device.
   *
   * Native Datecs command 4Ch returns this as `IsOpen`. DxPrint's documented
   * ReceiptStatus schema does NOT appear to expose it — an open question for
   * the technician (docs/05-open-questions.md §2.4). `undefined` means the
   * adapter could not determine it, which is itself information: the state
   * machine treats "cannot tell" as a reason to ask a person, never as "no".
   */
  readonly receiptIsOpen: boolean | undefined;
}

export type SendOutcome =
  /** The device confirmed issuance. Terminal success. */
  | { readonly kind: 'printed'; readonly receiptNumber: number; readonly zNumber: number }
  /**
   * The device explicitly refused AND we know nothing was printed.
   * Only return this when the refusal is unambiguous — out of paper before
   * printing, sale rejected, device not ready. When in any doubt, `indeterminate`.
   */
  | { readonly kind: 'refused'; readonly code: string; readonly message: string }
  /**
   * We do not know what happened. Timeout, connection lost, malformed reply,
   * or a BUSY response arriving after we transmitted — which may be our own
   * earlier attempt still running.
   *
   * This is NOT an error type. It is a legitimate, expected outcome, and the
   * state machine has a defined path for it. An adapter that collapses this
   * into `refused` to keep things tidy has broken rule 7.
   */
  | { readonly kind: 'indeterminate'; readonly reason: string };

/** Thrown only when the status read itself fails — never swallowed. */
export class StatusUnavailable extends Error {
  constructor(reason: string) {
    super(`fiscal device status unavailable: ${reason}`);
    this.name = 'StatusUnavailable';
  }
}

export interface FiscalDevice {
  /**
   * Read the device's current counters.
   *
   * Called before EVERY send to establish a baseline, and again during
   * recovery to compare against it. Throws `StatusUnavailable` rather than
   * returning a partial result: a wrong baseline is worse than no baseline,
   * because it produces a confident wrong answer later.
   */
  readStatus(): Promise<DeviceStatus>;

  /**
   * Transmit a sale. The caller must have committed the baseline to disk
   * before calling this — see docs/02-fiscal-receipt-states.md §4 invariant 1.
   */
  send(sale: FiscalSale): Promise<SendOutcome>;

  /**
   * Look for an attempt's uuid in the driver's record of executed receipts.
   *
   * The second, independent recovery channel. DxPrint keeps the client `uuid`
   * in its `executate/` copy, so after a lost reply we can ask "was OUR sale
   * the one that printed?" rather than inferring it from a counter that
   * anyone could have moved.
   *
   * Returns every match. More than one means a genuine double print, which
   * must reach a person rather than be silently deduplicated.
   */
  findExecuted(attemptUuid: string): Promise<readonly ExecutedReceipt[]>;

  /** Health and readiness, for the startup check before the first sale. */
  isReady(): Promise<{ ready: boolean; reason?: string }>;
}

export interface ExecutedReceipt {
  readonly attemptUuid: string;
  readonly receiptNumber: number;
  readonly zNumber: number;
  readonly total: Bani;
  readonly at: number;
}

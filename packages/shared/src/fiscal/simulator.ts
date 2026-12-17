/**
 * The fiscal device simulator.
 *
 * Its job is to be nasty. A simulator that only models the happy path is worse
 * than none, because it manufactures confidence. This one can print and then
 * lose the reply, which is the single failure that the whole receipt design
 * exists to survive.
 *
 * IMPORTANT: results from this are simulated. They are never to be reported as
 * evidence that a real fiscal device works. See docs/02 §9.
 */

import type {
  FiscalDevice, FiscalSale, DeviceStatus, SendOutcome, ExecutedReceipt,
} from './device.js';
import { StatusUnavailable } from './device.js';
import { bani, sum, mul, type Bani } from '../money.js';

export type Fault =
  /** Refuse the next sale outright. Nothing prints. */
  | { kind: 'refuse'; code?: string; message?: string }
  /** Out of paper. Refuses until cleared. */
  | { kind: 'paper_out' }
  /** Time out without printing. */
  | { kind: 'timeout_before_print' }
  /** THE important one: print, increment the counter, then lose the reply. */
  | { kind: 'timeout_after_print' }
  /** Driver reports a receipt already in execution (HTTP 400). */
  | { kind: 'busy' }
  /** The device is unreachable: readStatus throws. */
  | { kind: 'offline' }
  /** A Z-report runs between our two status reads. */
  | { kind: 'z_report_midway' }
  /** Someone rings a sale on the device's own keyboard. */
  | { kind: 'third_party_sale'; count?: number }
  /** Print twice for one send — models a driver-level duplicate. */
  | { kind: 'double_print' };

export interface SimulatorOptions {
  /** Starting receipt number. 0 models a brand-new device with no history. */
  readonly startReceiptNumber?: number;
  readonly startZNumber?: number;
  /**
   * Called before each status read, with the 1-based read count.
   *
   * Exists because the interesting faults happen BETWEEN the baseline read
   * and the recovery read — a Z-report, or somebody ringing a sale on the
   * device's own keyboard. A queued fault cannot express "on the second read
   * only", and without that the tests that claim to cover those cases are
   * quietly testing something easier.
   */
  readonly beforeStatusRead?: (readCount: number) => void;
}

export class FiscalSimulator implements FiscalDevice {
  #receiptNumber: number;
  #zNumber: number;
  #totalCount = 0;
  #receiptIsOpen = false;
  #executed: ExecutedReceipt[] = [];
  #queue: Fault[] = [];
  #paperOut = false;
  #offline = false;
  #now = 1_700_000_000_000;

  /**
   * Every physical print, counted. Tests assert against this rather than
   * against our own state, because the point is to catch the case where the
   * system *believes* it printed once and the device actually printed twice.
   */
  printCount = 0;
  /** Every call to send(), whatever the outcome. */
  sendCount = 0;
  statusReadCount = 0;

  #beforeStatusRead: ((n: number) => void) | undefined;

  constructor(opts: SimulatorOptions = {}) {
    this.#receiptNumber = opts.startReceiptNumber ?? 0;
    this.#zNumber = opts.startZNumber ?? 1;
    this.#beforeStatusRead = opts.beforeStatusRead;
  }

  /** Queue a fault for the next send (or status read, for `offline`). */
  injectFault(f: Fault): this {
    this.#queue.push(f);
    return this;
  }

  clearPaper(): this { this.#paperOut = false; return this; }
  goOnline(): this { this.#offline = false; return this; }
  goOffline(): this { this.#offline = true; return this; }

  /** Run a Z-report: totals are finalised and the receipt counter resets. */
  runZReport(): { zNumber: number } {
    this.#zNumber += 1;
    this.#receiptNumber = 0;
    return { zNumber: this.#zNumber };
  }

  /** Model a sale rung directly on the device's own keyboard. */
  thirdPartySale(count = 1): void {
    for (let i = 0; i < count; i++) {
      this.#receiptNumber += 1;
      this.#totalCount += 1;
      this.printCount += 1; // it is a real receipt, just not ours
    }
  }

  #take(kind: Fault['kind']): Fault | undefined {
    const i = this.#queue.findIndex((f) => f.kind === kind);
    if (i === -1) return undefined;
    return this.#queue.splice(i, 1)[0];
  }

  #takeAny(): Fault | undefined {
    return this.#queue.shift();
  }

  async readStatus(): Promise<DeviceStatus> {
    this.statusReadCount += 1;
    this.#beforeStatusRead?.(this.statusReadCount);
    if (this.#offline || this.#take('offline')) {
      throw new StatusUnavailable('device unreachable');
    }
    if (this.#take('z_report_midway')) this.runZReport();
    const tp = this.#take('third_party_sale');
    if (tp) this.thirdPartySale(tp.kind === 'third_party_sale' ? (tp.count ?? 1) : 1);

    return {
      receiptNumber: this.#receiptNumber,
      zNumber: this.#zNumber,
      receiptTotalCount: this.#totalCount,
      receiptIsOpen: this.#receiptIsOpen,
    };
  }

  async send(sale: FiscalSale): Promise<SendOutcome> {
    this.sendCount += 1;

    if (this.#offline) return { kind: 'indeterminate', reason: 'device unreachable' };
    if (this.#paperOut) {
      return { kind: 'refused', code: 'PAPER_OUT', message: 'Nu mai este hârtie.' };
    }

    const fault = this.#takeAny();

    switch (fault?.kind) {
      case 'refuse':
        return {
          kind: 'refused',
          code: fault.code ?? 'REFUSED',
          message: fault.message ?? 'Vânzare respinsă de aparatul fiscal.',
        };

      case 'paper_out':
        this.#paperOut = true;
        return { kind: 'refused', code: 'PAPER_OUT', message: 'Nu mai este hârtie.' };

      case 'timeout_before_print':
        // Nothing printed, but we are honest that we cannot promise that.
        return { kind: 'indeterminate', reason: 'Timeout: imprimanta nu a răspuns.' };

      case 'timeout_after_print': {
        // The dangerous one. The receipt EXISTS. The caller is told nothing.
        this.#print(sale);
        return { kind: 'indeterminate', reason: 'Timeout: imprimanta este ocupată de prea mult timp. Reîncercați.' };
      }

      case 'busy':
        return { kind: 'indeterminate', reason: 'Bonul este in executie. Incercati din nou!' };

      case 'double_print': {
        this.#print(sale);
        this.#print(sale);
        const n = this.#receiptNumber;
        return { kind: 'printed', receiptNumber: n, zNumber: this.#zNumber };
      }

      case 'z_report_midway':
        this.runZReport();
        break;

      case 'third_party_sale':
        this.thirdPartySale(fault.count ?? 1);
        break;

      case 'offline':
        return { kind: 'indeterminate', reason: 'device unreachable' };

      default:
        break;
    }

    this.#print(sale);
    return { kind: 'printed', receiptNumber: this.#receiptNumber, zNumber: this.#zNumber };
  }

  #print(sale: FiscalSale): void {
    this.#receiptNumber += 1;
    this.#totalCount += 1;
    this.printCount += 1;
    this.#now += 1000;
    this.#executed.push({
      attemptUuid: sale.attemptUuid,
      receiptNumber: this.#receiptNumber,
      zNumber: this.#zNumber,
      total: totalOf(sale),
      at: this.#now,
    });
  }

  async findExecuted(attemptUuid: string): Promise<readonly ExecutedReceipt[]> {
    if (this.#offline) throw new StatusUnavailable('device unreachable');
    return this.#executed.filter((e) => e.attemptUuid === attemptUuid);
  }

  async isReady(): Promise<{ ready: boolean; reason?: string }> {
    if (this.#offline) return { ready: false, reason: 'device unreachable' };
    if (this.#paperOut) return { ready: false, reason: 'out of paper' };
    return { ready: true };
  }

  /* Inspection helpers for tests. */
  get state() {
    return {
      receiptNumber: this.#receiptNumber,
      zNumber: this.#zNumber,
      executed: [...this.#executed],
    };
  }
}

function totalOf(sale: FiscalSale): Bani {
  return sum(sale.lines.map((l) => mul(l.unitPrice, l.quantity)));
}

export const zeroBani = bani(0);

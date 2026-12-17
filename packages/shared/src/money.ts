/**
 * Money. Rule 1: stored as whole bani, never floating point.
 *
 * `Bani` is a branded integer. You cannot make one by accident, and you cannot
 * add a plain number to one without TypeScript objecting. Every arithmetic
 * operation lives in this file so that there is exactly one place to audit.
 *
 * 1 leu = 100 bani. 14,50 lei = 1450 bani.
 */

declare const BaniBrand: unique symbol;
export type Bani = number & { readonly [BaniBrand]: true };

export const ZERO = 0 as Bani;

/** Build a Bani from a known-integer count of bani. Throws on anything else. */
export function bani(n: number): Bani {
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`bani() needs a safe integer, got ${n}`);
  }
  return n as Bani;
}

export function add(a: Bani, b: Bani): Bani {
  return bani(a + b);
}

export function sub(a: Bani, b: Bani): Bani {
  return bani(a - b);
}

/**
 * Multiply by a whole quantity. There is deliberately no multiply-by-fraction:
 * a fractional multiplier is how float creeps back in. Percentages go through
 * `applyRateBp`, which rounds explicitly.
 */
export function mul(a: Bani, quantity: number): Bani {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new RangeError(`mul() quantity must be a non-negative integer, got ${quantity}`);
  }
  return bani(a * quantity);
}

export function sum(values: readonly Bani[]): Bani {
  let total = 0;
  for (const v of values) total += v;
  return bani(total);
}

export const isNegative = (a: Bani): boolean => a < 0;
export const compare = (a: Bani, b: Bani): number => a - b;
export const max = (a: Bani, b: Bani): Bani => (a >= b ? a : b);
export const abs = (a: Bani): Bani => bani(Math.abs(a));

/* ------------------------------------------------------------------ *
 * Parsing
 * ------------------------------------------------------------------ */

export type ParseResult =
  | { ok: true; value: Bani }
  | { ok: false; reason: 'empty' | 'not_a_number' | 'too_many_decimals' | 'out_of_range' };

const AMOUNT = /^(\d{1,7})(?:[.,](\d{1,2}))?$/;

/**
 * Parse a typed amount in lei into bani.
 *
 * Rule 1 requires BOTH `14.50` and `14,50` to be accepted — the comma is the
 * Romanian decimal separator and is what staff will actually type. Thin spaces
 * and a leading currency word are tolerated because people paste things.
 *
 * Note what is NOT done here: the string never becomes a float. `"14,50"`
 * becomes 14 and 50 as separate integers, then 1450. `parseFloat` would
 * introduce the exact representation error rule 1 exists to prevent.
 */
export function parseLei(input: string): ParseResult {
  const cleaned = input
    .trim()
    .replace(/\s| | /g, '')
    .replace(/lei$/i, '')
    .trim();

  if (cleaned === '') return { ok: false, reason: 'empty' };

  const m = AMOUNT.exec(cleaned);
  if (!m) {
    // Distinguish "17.123" from "abc" so the message can be useful.
    if (/^\d+[.,]\d{3,}$/.test(cleaned)) return { ok: false, reason: 'too_many_decimals' };
    return { ok: false, reason: 'not_a_number' };
  }

  const whole = Number(m[1]);
  const frac = m[2] === undefined ? 0 : Number(m[2].padEnd(2, '0'));
  const total = whole * 100 + frac;

  if (!Number.isSafeInteger(total)) return { ok: false, reason: 'out_of_range' };
  return { ok: true, value: total as Bani };
}

/* ------------------------------------------------------------------ *
 * Formatting
 * ------------------------------------------------------------------ */

/**
 * Format for display. Romanian uses the comma as the decimal separator, so the
 * default is `14,50 lei`. English display uses a full stop.
 *
 * Always two decimals: `9 lei` reads as a missing price on a till, and staff
 * comparing a screen with a drawer want the columns to line up.
 */
export function formatLei(value: Bani, locale: 'ro' | 'en' = 'ro'): string {
  const negative = value < 0;
  const n = Math.abs(value);
  const whole = Math.floor(n / 100);
  const frac = String(n % 100).padStart(2, '0');
  const sep = locale === 'ro' ? ',' : '.';
  return `${negative ? '-' : ''}${whole}${sep}${frac} lei`;
}

/** Bare number, no currency — for CSV export and inputs. Always a full stop. */
export function toDecimalString(value: Bani): string {
  const negative = value < 0;
  const n = Math.abs(value);
  return `${negative ? '-' : ''}${Math.floor(n / 100)}.${String(n % 100).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ *
 * VAT
 * ------------------------------------------------------------------ */

/**
 * VAT rates are integers in basis points. 2100 = 21.00%. Rule 2 says the rate
 * itself is a dated setting the owner edits — none is written here.
 */
declare const RateBrand: unique symbol;
export type RateBp = number & { readonly [RateBrand]: true };

export function rateBp(n: number): RateBp {
  if (!Number.isSafeInteger(n) || n < 0 || n > 10_000) {
    throw new RangeError(`rateBp() must be 0..10000 basis points, got ${n}`);
  }
  return n as RateBp;
}

/**
 * Split a VAT-inclusive gross amount into net and VAT.
 *
 * Romanian retail prices are quoted inclusive of VAT, so this is the direction
 * that matters: the customer pays 1450, and we work backwards to what the tax
 * component was.
 *
 *   vat = round(gross * rate / (10000 + rate))
 *
 * Rounding is half-up on a non-negative integer, done with integer arithmetic.
 * `net + vat === gross` always, by construction — net is the remainder, never
 * independently rounded, so the two can never disagree by a ban.
 */
export function splitVatInclusive(gross: Bani, rate: RateBp): { net: Bani; vat: Bani } {
  if (gross < 0) {
    const flipped = splitVatInclusive(bani(-gross), rate);
    return { net: bani(-flipped.net), vat: bani(-flipped.vat) };
  }
  const denominator = 10_000 + rate;
  const numerator = gross * rate;
  // Half-up without touching a float.
  const vat = Math.floor((numerator * 2 + denominator) / (denominator * 2));
  return { net: bani(gross - vat), vat: bani(vat) };
}

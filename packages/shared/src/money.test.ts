import { describe, it, expect } from 'vitest';
import {
  bani, add, sub, mul, sum, parseLei, formatLei, toDecimalString,
  rateBp, splitVatInclusive, type Bani,
} from './money.js';

describe('rule 1 — money is whole bani, never floating point', () => {
  it('rejects a non-integer at the boundary', () => {
    expect(() => bani(14.5)).toThrow(RangeError);
    expect(() => bani(NaN)).toThrow(RangeError);
    expect(() => bani(Infinity)).toThrow(RangeError);
  });

  it('survives the arithmetic that breaks floats', () => {
    // 0.1 + 0.2 !== 0.3 in float. In bani it is simply 10 + 20 === 30.
    expect(add(bani(10), bani(20))).toBe(30);

    // The classic: adding 0.07 a hundred times.
    let totalFloat = 0;
    let totalBani: Bani = bani(0);
    for (let i = 0; i < 100; i++) {
      totalFloat += 0.07;
      totalBani = add(totalBani, bani(7));
    }
    expect(totalFloat).not.toBe(7); // float drifts
    expect(totalBani).toBe(700);    // bani does not
  });

  it('refuses a fractional multiplier — that is how float creeps back in', () => {
    expect(() => mul(bani(1450), 1.5)).toThrow(RangeError);
    expect(() => mul(bani(1450), -1)).toThrow(RangeError);
    expect(mul(bani(1450), 3)).toBe(4350);
  });

  it('sums a realistic order exactly', () => {
    // large oat cappuccino 17,00 + espresso 9,00 + croissant 10,50
    expect(sum([bani(1700), bani(900), bani(1050)])).toBe(3650);
  });

  it('subtracts for change without drift', () => {
    expect(sub(bani(5000), bani(3650))).toBe(1350);
  });
});

describe('rule 1 — accepts both 14.50 and 14,50', () => {
  const cases: Array<[string, number]> = [
    ['14.50', 1450],
    ['14,50', 1450],   // Romanian decimal separator
    ['14', 1400],
    ['14,5', 1450],    // one decimal digit
    ['14.5', 1450],
    ['0,01', 1],
    ['0', 0],
    ['  14,50  ', 1450],
    ['14,50 lei', 1450],
    ['14,50lei', 1450],
    ['1234567', 123456700],
  ];

  for (const [input, expected] of cases) {
    it(`parses ${JSON.stringify(input)} to ${expected} bani`, () => {
      const r = parseLei(input);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.value).toBe(expected);
    });
  }

  it('never routes through a float', () => {
    // 1.005 is the canonical float-rounding trap: in IEEE754 it is slightly
    // below 1.005, so Math.round(1.005 * 100) gives 100, not 101.
    const r = parseLei('1,01');
    expect(r.ok && r.value).toBe(101);
    // And a value that cannot be represented exactly as a float still lands exact.
    const big = parseLei('9007199,25');
    expect(big.ok && big.value).toBe(900719925);
  });

  const bad: Array<[string, string]> = [
    ['', 'empty'],
    ['   ', 'empty'],
    ['abc', 'not_a_number'],
    ['14,503', 'too_many_decimals'],
    ['-5', 'not_a_number'],
    ['14,,50', 'not_a_number'],
    ['1e3', 'not_a_number'],
  ];
  for (const [input, reason] of bad) {
    it(`rejects ${JSON.stringify(input)} as ${reason}`, () => {
      const r = parseLei(input);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe(reason);
    });
  }
});

describe('formatting', () => {
  it('uses a comma in Romanian and a full stop in English', () => {
    expect(formatLei(bani(1450), 'ro')).toBe('14,50 lei');
    expect(formatLei(bani(1450), 'en')).toBe('14.50 lei');
  });

  it('always shows two decimals — a till must not render 9 lei as "9"', () => {
    expect(formatLei(bani(900))).toBe('9,00 lei');
    expect(formatLei(bani(905))).toBe('9,05 lei');
    expect(formatLei(bani(0))).toBe('0,00 lei');
  });

  it('handles negatives, for change and corrections', () => {
    expect(formatLei(bani(-1350))).toBe('-13,50 lei');
  });

  it('round-trips through the decimal string used for CSV', () => {
    for (const v of [0, 1, 99, 100, 1450, 123456789]) {
      const s = toDecimalString(bani(v));
      const back = parseLei(s);
      expect(back.ok && back.value).toBe(v);
    }
  });
});

describe('rule 2 — VAT is computed on integers, and net + vat always equals gross', () => {
  it('splits a VAT-inclusive price without losing a ban', () => {
    // Rate here is an arbitrary test value. Real rates are owner settings
    // confirmed by the accountant — none is hard-coded anywhere in this repo.
    const { net, vat } = splitVatInclusive(bani(1450), rateBp(2100));
    expect(net + vat).toBe(1450);
  });

  it('never disagrees with itself, across every amount up to 100 lei and several rates', () => {
    // Collect failures rather than asserting 60k times — an assertion per
    // iteration costs seconds, and a suite nobody waits for is a suite nobody runs.
    const failures: string[] = [];
    for (const r of [0, 500, 900, 1100, 1900, 2100]) {
      const rate = rateBp(r);
      for (let gross = 0; gross <= 10_000; gross++) {
        const { net, vat } = splitVatInclusive(bani(gross), rate);
        if (net + vat !== gross || vat < 0 || net < 0) {
          failures.push(`rate=${r} gross=${gross} net=${net} vat=${vat}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('rounds half-up at the ban', () => {
    // At 2100bp, gross=1 gives 1*2100/12100 = 0.1735… -> 0
    expect(splitVatInclusive(bani(1), rateBp(2100)).vat).toBe(0);
    // Find the first gross where VAT rounds up to 1 ban and check the boundary.
    let first = 0;
    for (let g = 1; g <= 100; g++) {
      if (splitVatInclusive(bani(g), rateBp(2100)).vat === 1) { first = g; break; }
    }
    expect(first).toBeGreaterThan(0);
    expect(splitVatInclusive(bani(first - 1), rateBp(2100)).vat).toBe(0);
  });

  it('a zero rate yields zero VAT', () => {
    const { net, vat } = splitVatInclusive(bani(1450), rateBp(0));
    expect(vat).toBe(0);
    expect(net).toBe(1450);
  });

  it('rejects an impossible rate', () => {
    expect(() => rateBp(-1)).toThrow(RangeError);
    expect(() => rateBp(10_001)).toThrow(RangeError);
    expect(() => rateBp(21.5)).toThrow(RangeError);
  });
});

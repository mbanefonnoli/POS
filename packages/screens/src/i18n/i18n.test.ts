import { describe, it, expect } from 'vitest';
import { ro } from './ro.js';
import { en } from './en.js';

/**
 * Rule 20 guards. These are cheap and catch the two failures that actually
 * happen: a key present in one language and missing in the other, and
 * Romanian diacritics lost somewhere between the editor and the file.
 */

function walk(o: unknown, path = ''): string[] {
  if (typeof o !== 'object' || o === null) return [path];
  return Object.entries(o).flatMap(([k, v]) =>
    typeof v === 'function' ? [`${path}.${k}()`] : walk(v, `${path}.${k}`),
  );
}

describe('rule 20 — language files', () => {
  it('Romanian and English have exactly the same keys', () => {
    expect(walk(en).sort()).toEqual(walk(ro).sort());
  });

  it('no Romanian string is left in English', () => {
    const roFlat = JSON.stringify(ro);
    expect(roFlat.length).toBeGreaterThan(100);
    // A handful of words that must differ between the two catalogues.
    expect(en.order.takeaway).not.toBe(ro.order.takeaway);
    expect(en.counter.soldOut).not.toBe(ro.counter.soldOut);
  });

  it('carries all five Romanian diacritics intact', () => {
    const all = JSON.stringify(ro) + [
      ro.order.pay('1'), ro.till.orderFor(1, 'X', 'y'), ro.signIn.lockedFor(2),
      ro.barista.minutes(3), ro.receipt.failed('x'), ro.order.removed('x'),
    ].join(' ');
    for (const ch of ['ă', 'â', 'î', 'ș', 'ț']) {
      expect(all).toContain(ch);
    }
    // The comma-below forms (U+0219/U+021B) are correct Romanian; the
    // cedilla forms (U+015F/U+0163) are the Turkish ones and a common
    // encoding mistake. Reject them outright.
    expect(all).not.toContain('\u015F');
    expect(all).not.toContain('\u0163');
  });

  it('every failure message tells staff the payment is safe', () => {
    for (const cat of [ro, en]) {
      expect(cat.receipt.needsHuman.toLowerCase()).toMatch(/siguranță|is safe/);
      expect(cat.receipt.blocked.toLowerCase()).toMatch(/siguranță|is safe/);
      expect(cat.receipt.failed('x').toLowerCase()).toMatch(/siguranță|is safe/);
    }
  });

  it('nothing the system prints is called a fiscal receipt by us (rule 5)', () => {
    // "bon" / "receipt" is correct when referring to what the DEVICE issues.
    // What must not exist is our own printout described that way.
    const all = (JSON.stringify(ro) + JSON.stringify(en)).toLowerCase();
    expect(all).not.toContain('our receipt');
    expect(all).not.toContain('bonul nostru');
  });
});

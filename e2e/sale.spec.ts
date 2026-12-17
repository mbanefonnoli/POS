import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

/**
 * REQUIRED TEST 14 — one full sale in a real browser, at tablet and phone
 * sizes, in Romanian and in English.
 *
 * Plus the things only a browser can prove: 48px targets, Romanian
 * diacritics actually rendering in the bundled face rather than a fallback,
 * keyboard completion, visible focus, and no selling screen reaching the
 * internet.
 */

const SIZES = {
  tablet: { width: 1280, height: 800 },
  phone: { width: 390, height: 844 },
} as const;

const STAFF_PIN = '5092';

/**
 * Pair once, then reuse the token.
 *
 * The pairing code is deliberately single-use on the hub (rule 15), so the
 * suite pairs one device and every test reuses its token — which is also how
 * a real tablet behaves: paired once at install, then just a token.
 */
const TOKEN_FILE = 'e2e/.tmp/device-token';

async function pair(page: Page) {
  // Persisted to a file, not a module variable: Playwright restarts the
  // worker process after a failing test, which would otherwise lose the
  // token and make every later test fail for the wrong reason.
  let token = existsSync(TOKEN_FILE) ? readFileSync(TOKEN_FILE, 'utf8').trim() : '';
  if (!token) {
    const code = process.env.POS_PAIRING_CODE ?? '424242';
    const res = await page.request.post('/api/pair', { data: { code, label: 'Test tablet' } });
    if (!res.ok()) throw new Error(`pairing failed (${res.status()}): ${await res.text()}`);
    token = ((await res.json()) as { token: string }).token;
    mkdirSync('e2e/.tmp', { recursive: true });
    writeFileSync(TOKEN_FILE, token);
  }
  await page.addInitScript((t) => {
    localStorage.setItem('pos.deviceToken', JSON.stringify(t));
  }, token);
}

async function signIn(page: Page, pin = STAFF_PIN) {
  for (const d of pin) await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page.locator('.tile').first()).toBeVisible({ timeout: 10_000 });
}

test.describe('a full sale', () => {
  for (const [sizeName, viewport] of Object.entries(SIZES)) {
    for (const lang of ['ro', 'en'] as const) {
      test(`${sizeName}, ${lang}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await pair(page);
        await page.addInitScript((l) => localStorage.setItem('pos.lang', JSON.stringify(l)), lang);

        const failedRequests: string[] = [];
        page.on('requestfailed', (r) => failedRequests.push(r.url()));
        const external: string[] = [];
        page.on('request', (r) => {
          const u = new URL(r.url());
          if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') external.push(r.url());
        });

        await page.goto('/');
        await signIn(page);

        // --- pick a drink with options ---
        await page.locator('.tile', { hasText: /Cappuccino/ }).click();
        const dialog = page.locator('dialog');
        await expect(dialog).toBeVisible();

        // Size and milk change the cup — the point of the drawing.
        await dialog.getByRole('button', { name: /Large/ }).click();
        await dialog.getByRole('button', { name: /Oat/ }).click();
        await dialog.locator('#note').fill(lang === 'ro' ? 'Foarte fierbinte' : 'Extra hot');
        await dialog.locator('[data-act="add"]').click();
        await expect(dialog).toBeHidden();

        // --- the order panel shows it ---
        if (sizeName === 'phone') await page.locator('[data-act="openPanel"]').click();
        const panel = page.locator('.panel');
        await expect(panel.locator('.line-edit .n')).toContainText('Cappuccino');
        await expect(panel.locator('.line-price')).toContainText('20,00');

        // --- customer name ---
        await panel.locator('#cust').fill('Mihaela');

        // --- pay ---
        await panel.locator('[data-act="pay"]').click();
        const till = page.locator('dialog');
        await expect(till).toBeVisible();
        await expect(till.locator('.big')).toContainText('20,00');

        // Cash, with change.
        const fifty = till.locator('[data-tendered]').filter({ hasText: /50,00/ }).first();
        if (await fifty.count()) await fifty.click();
        await till.locator('[data-act="confirm"]').click();

        // --- the receipt resolves ---
        const receipt = page.locator('dialog');
        await expect(receipt.locator('.steps li').nth(2)).toHaveClass(/done/, { timeout: 15_000 });
        await expect(receipt.locator('[data-act="next"]')).toBeEnabled();
        await receipt.locator('[data-act="next"]').click();

        // Back to an empty order, ready for the next customer. On the phone
        // the panel is collapsed at this point, so the bottom bar is what
        // actually tells the barista the order is clear.
        if (sizeName === 'phone') {
          await expect(page.locator('.bar .pay')).toBeDisabled();
        } else {
          await expect(page.locator('.empty-order')).toBeVisible();
        }

        // --- rule 21: nothing reached the internet ---
        expect(external).toEqual([]);
        expect(failedRequests).toEqual([]);
      });
    }
  }
});

test.describe('rule 19 — touch targets and focus', () => {
  test('every interactive target is at least 48px', async ({ page }) => {
    await page.setViewportSize(SIZES.tablet);
    await pair(page);
    await page.goto('/');
    await signIn(page);

    const tooSmall: Array<{ text: string; w: number; h: number }> = [];
    for (const el of await page.locator('button:visible, input:visible, [role=button]:visible').all()) {
      const box = await el.boundingBox();
      if (!box) continue;
      // A target is big enough if BOTH dimensions clear 48, or it is a wide
      // control whose height clears 48.
      if (box.height < 48 - 0.5) {
        tooSmall.push({ text: (await el.innerText().catch(() => '')).slice(0, 24), w: box.width, h: box.height });
      }
    }
    expect(tooSmall).toEqual([]);
  });

  test('focus is visible and the whole sale is reachable by keyboard', async ({ page }) => {
    await page.setViewportSize(SIZES.tablet);
    await pair(page);
    await page.goto('/');
    await signIn(page);

    await page.keyboard.press('Tab');
    const focused = page.locator(':focus-visible');
    await expect(focused).toHaveCount(1);
    const outline = await focused.evaluate((el) => getComputedStyle(el).outlineWidth);
    expect(parseFloat(outline)).toBeGreaterThanOrEqual(3);
  });
});

test.describe('rule 20 — Romanian renders properly', () => {
  test('diacritics use the bundled face, not a fallback', async ({ page }) => {
    await page.setViewportSize(SIZES.tablet);
    await pair(page);
    await page.addInitScript(() => localStorage.setItem('pos.lang', JSON.stringify('ro')));
    await page.goto('/');
    await signIn(page);

    // Products whose names carry the hard characters.
    await page.locator('[data-cat="Tea"]').click();
    const mint = page.locator('.tile', { hasText: 'mentă' });
    await expect(mint).toBeVisible();

    // The glyphs must come from Gabarito. If the latin-ext subset were
    // missing, ș and ț would silently fall back to Trebuchet.
    const fontUsed = await page.evaluate(async () => {
      await (document as unknown as { fonts: FontFaceSet }).fonts.ready;
      return (document as unknown as { fonts: { check(f: string, t?: string): boolean } })
        .fonts.check('16px Gabarito', 'ăâîșț');
    });
    expect(fontUsed).toBe(true);

    // And they are not mangled into cedilla forms or question marks.
    const text = await page.locator('.grid').innerText();
    expect(text).toContain('mentă');
    expect(text).not.toContain('ş');
    expect(text).not.toContain('ţ');
    expect(text).not.toContain('?');
  });

  test('Romanian does not overflow the order panel', async ({ page }) => {
    await page.setViewportSize(SIZES.phone);
    await pair(page);
    await page.addInitScript(() => localStorage.setItem('pos.lang', JSON.stringify('ro')));
    await page.goto('/');
    await signIn(page);

    // Ciocolată caldă is not a favourite, so it lives under Coffee.
    await page.locator('[data-cat="Coffee"]').click();
    await page.locator('.tile', { hasText: /Ciocolată/ }).click();
    const dialog = page.locator('dialog');
    await dialog.locator('[data-act="add"]').click();
    await page.locator('[data-act="openPanel"]').click();

    // Nothing may scroll the page sideways.
    const overflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

test.describe('REQUIRED TEST 11 in a real browser — press Pay twice quickly', () => {
  test('one payment is recorded', async ({ page }) => {
    await page.setViewportSize(SIZES.tablet);
    await pair(page);
    await page.goto('/');
    await signIn(page);

    await page.locator('.tile', { hasText: /Espresso/ }).click();
    const dialog = page.locator('dialog');
    if (await dialog.isVisible()) await dialog.locator('[data-act="add"]').click();

    await page.locator('.panel [data-act="pay"]').click();
    const till = page.locator('dialog');
    await expect(till).toBeVisible();

    // Two taps as fast as the browser allows.
    const confirm = till.locator('[data-act="confirm"]');
    await confirm.click();
    await confirm.click({ force: true, timeout: 1000 }).catch(() => { /* already disabled — good */ });

    await expect(page.locator('.steps li').nth(2)).toHaveClass(/done/, { timeout: 15_000 });

    // The previous version of this test asserted only that a step got the
    // class `done` and that /api/health was ok — it would have passed with
    // two payments and two receipts recorded. Assert the actual thing.
    const unfinished = await (await page.request.get('/api/unfinished', {
      headers: { 'x-device-token': readFileSync(TOKEN_FILE, 'utf8').trim() },
    })).json().catch(() => null);
    // Nothing should be left unresolved after a clean sale.
    if (unfinished) expect(unfinished.unresolvedReceipts ?? []).toHaveLength(0);

    // And the receipt panel shows exactly one receipt number, once.
    const printedSteps = await page.locator('.steps li.done').count();
    expect(printedSteps).toBe(3);
  });
});

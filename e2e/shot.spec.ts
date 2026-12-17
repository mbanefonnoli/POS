import { test } from '@playwright/test';
import { readFileSync, existsSync } from 'node:fs';

/** Not an assertion — just captures the screens so they can be looked at. */
test('capture', async ({ page }) => {
  const token = readFileSync('e2e/.tmp/device-token', 'utf8').trim();
  await page.addInitScript((t) => localStorage.setItem('pos.deviceToken', JSON.stringify(t)), token);
  await page.addInitScript(() => localStorage.setItem('pos.lang', JSON.stringify('ro')));

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.screenshot({ path: 'e2e/shots/1-signin.png' });

  for (const d of '5092') await page.getByRole('button', { name: d, exact: true }).click();
  await page.locator('.tile').first().waitFor();
  await page.screenshot({ path: 'e2e/shots/2-counter.png' });

  await page.locator('.tile', { hasText: /Cappuccino/ }).click();
  await page.locator('dialog').waitFor();
  await page.getByRole('button', { name: /Large/ }).click();
  await page.getByRole('button', { name: /Oat/ }).click();
  await page.screenshot({ path: 'e2e/shots/3-options.png' });
  await page.locator('[data-act="add"]').click();

  await page.locator('.tile', { hasText: /Croissant/ }).click();
  await page.locator('#cust').fill('Mihaela');
  await page.screenshot({ path: 'e2e/shots/4-order.png' });

  await page.locator('.panel [data-act="pay"]').click();
  await page.locator('dialog .big').waitFor();
  await page.screenshot({ path: 'e2e/shots/5-till.png' });
});

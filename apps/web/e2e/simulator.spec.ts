import { expect, test, type Page } from '@playwright/test';

async function connect(page: Page) {
  await page.goto('/simulator');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('connection')).toHaveText('connected');
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
  await expect(page.getByText('MOCK režim')).toBeVisible();
}

test('test tone runs a full mock exchange', async ({ page }) => {
  await connect(page);
  await page.getByTestId('test-tone').click();
  const exchange = page.locator('.exchange').first();
  await expect(exchange).toHaveClass(/result-completed/);
  await expect(exchange).toContainText('Ty:');
  await expect(exchange).toContainText('zkušební odpověď');
  await expect(exchange).toContainText(/celkem \d+ ms/);
});

test('push-to-talk with the fake microphone, then stop the answer', async ({ page }) => {
  await connect(page);
  await page.getByTestId('ptt').click();
  await expect(page.getByTestId('pig-state')).toHaveText('Poslouchá');
  await expect(page.getByText('Mikrofon je aktivní')).toBeVisible();
  await page.waitForTimeout(800);
  await page.getByTestId('ptt').click();
  await expect(page.getByText('Mikrofon je aktivní')).toBeHidden();
  await expect(page.getByTestId('pig-state')).toHaveText('Mluví');
  await page.getByTestId('stop').click();
  await expect(page.getByTestId('pig-state')).toHaveText('Čeká');
  await expect(page.locator('.exchange').first()).toHaveClass(/result-(cancelled|completed)/);
});

test('simulated connection loss reconnects automatically', async ({ page }) => {
  await connect(page);
  await page.getByTestId('simulate-loss').click();
  await expect(page.getByTestId('connection')).toHaveText('connected', { timeout: 10_000 });
  await expect(page.getByTestId('log')).toContainText('SIMULACE: výpadek spojení');
});

test('admin page shows the backend online in mock mode', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByText('online')).toBeVisible();
  await expect(page.getByText('MOCK', { exact: true })).toBeVisible();
});

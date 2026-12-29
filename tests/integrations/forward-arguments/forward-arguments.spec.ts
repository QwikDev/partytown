import { test, expect } from '@playwright/test';

test('preserves queued, live, strict and nested Arguments', async ({ page }) => {
  // The consumer checks the transport contract locally; no Google requests are needed.
  await page.route(/https?:\/\/(?!localhost(?::|\/))/, (route) => route.abort());
  await page.goto('/tests/integrations/forward-arguments/');
  await page.waitForSelector('.completed');
  const result = page.locator('#result');
  const command = (...values: any[]) => ({
    tag: '[object Arguments]',
    length: values.length,
    values,
  });
  const queued = [
    command('consent', 'default', { analytics_storage: 'denied' }),
    command('event', 'queued', { value: 12 }),
  ];
  await expect(result).toHaveText(JSON.stringify(queued));
  await page.locator('#update').click();
  await expect(result).toHaveText(
    JSON.stringify([
      ...queued,
      command('consent', 'update', { analytics_storage: 'granted' }),
      { event: 'plain-object-control' },
      command('nested'),
    ])
  );
});

test('calls a function inside a main thread Arguments object', async ({ page }) => {
  await page.route(/https?:\/\/(?!localhost(?::|\/))/, (route) => route.abort());
  await page.goto('/tests/integrations/forward-arguments/');
  await page.waitForSelector('.completed');
  await expect(page.locator('#callback')).toHaveText('called from worker');
});

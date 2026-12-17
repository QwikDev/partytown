import { test, expect } from '@playwright/test';

test('base location', async ({ page }) => {
  await page.goto('/tests/platform/base/');

  await page.waitForSelector('.completed');

  const testLocation = page.locator('#testLocation');
  await expect(testLocation).toHaveText(new URL('/tests/platform/base/', page.url()).href);
});

test('base history', async ({ page }) => {
  await page.goto('/tests/platform/base/');

  await page.waitForSelector('.completed');

  const buttonPushState = page.locator('#buttonPushState');
  await buttonPushState.click();
  const testPushState = page.locator('#testPushState');
  const expectedPushState = new URL('/tests/platform/base/pushed?a=1', page.url());
  await expect(page).toHaveURL(expectedPushState.href);
  await expect(testPushState).toHaveText(expectedPushState.href);

  const buttonReplaceState = page.locator('#buttonReplaceState');
  await buttonReplaceState.click();
  const testReplaceState = page.locator('#testReplaceState');
  const expectedReplaceState = new URL('/tests/platform/base/replaced', page.url());
  await expect(page).toHaveURL(expectedReplaceState.href);
  await expect(testReplaceState).toHaveText(expectedReplaceState.href);

  const buttonHash = page.locator('#buttonHash');
  await buttonHash.click();
  const testHash = page.locator('#testHash');
  const expectedHash = new URL('/tests/platform/base/replaced#mph88', page.url());
  await expect(page).toHaveURL(expectedHash.href);
  await expect(testHash).toHaveText(expectedHash.href);
});

test('base relative urls', async ({ page }) => {
  await page.goto('/tests/platform/base/');

  await page.waitForSelector('.completed');

  const testBaseURI = page.locator('#testBaseURI');
  await expect(testBaseURI).toHaveText(new URL('/tests/platform/fetch/', page.url()).href);

  const testAnchor = page.locator('#testAnchor');
  await expect(testAnchor).toHaveText(new URL('/tests/platform/fetch/rel', page.url()).href);

  await page.waitForSelector('.testFetch');
  const testFetch = page.locator('#testFetch');
  await expect(testFetch).toHaveText(new URL('/tests/platform/fetch/data.json', page.url()).href);
});

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const { LABEL, OUT, BASE_URL, DATA_DIR, LOCAL_ADMIN_PASSWORD } = process.env;
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const api = page.request;

const post = async (url, data) => {
  const res = await api.post(url, { data });
  const text = await res.text();
  if (!res.ok()) console.log('!!', url, res.status(), text.slice(0, 300));
  return text ? JSON.parse(text) : null;
};
await post('/api/auth/login', { username: 'admin', password: LOCAL_ADMIN_PASSWORD });

await page.goto('/');
await page.getByRole('button', { name: /MCP & API Keys/ }).first().click();
await page.waitForTimeout(800);
const dialog = page.getByRole('dialog').filter({ hasText: 'MCP' }).first();
await page.screenshot({ path: path.join(OUT, 'dialog.png') });
try {
  await dialog.getByRole('tab', { name: /token/i }).first().click();
  await page.getByRole('button', { name: 'New token' }).click({ timeout: 8000 });
} catch (err) {
  console.log('!!', err.message.split('\n')[0], await dialog.innerText().catch(() => ''));
}
await page.waitForTimeout(800);
await page.screenshot({ path: path.join(OUT, 'token-form.png') });
await browser.close();

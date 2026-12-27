import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const ADMIN_USER = process.env.E2E_ADMIN_USERNAME ?? 'admin';
export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

/** From the setup link in the server log; only a server that hasn't been set up yet needs it. */
const SETUP_TOKEN = process.env.E2E_SETUP_TOKEN ?? '';

/** A per-run suffix so reruns against the same server don't collide. */
export const RUN = Date.now().toString(36);

/** The sidebar button that opens Members, Trash, Developer mode and Sign out; only a signed-in person sees it. */
const accountMenu = (page: Page) => page.getByRole('button', { name: /^Account and workspace settings/ }).first();

export async function signInThroughForm(page: Page): Promise<void> {
  if (!ADMIN_PASSWORD) throw new Error('Set E2E_ADMIN_PASSWORD');
  const me = (await (await page.request.get('/api/auth/me')).json()) as { setup_required?: boolean };
  await page.goto(me.setup_required ? `/setup?token=${encodeURIComponent(SETUP_TOKEN)}` : '/');
  if (me.setup_required) {
    if (!SETUP_TOKEN) throw new Error('Set E2E_SETUP_TOKEN from the setup link in the server log');
    await page.locator('#setup-username').fill(ADMIN_USER);
    await page.locator('#setup-password').fill(ADMIN_PASSWORD);
    await page.locator('#setup-confirm-password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await accountMenu(page).click();
    await page.getByRole('button', { name: 'Sign out' }).first().click();
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
  }
  await page.getByLabel('Username').fill(ADMIN_USER);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(accountMenu(page)).toBeVisible();
}

/** Signs the API context in (sharing cookies with the page when it is page.request). */
export async function signInApi(request: APIRequestContext): Promise<void> {
  const me = (await (await request.get('/api/auth/me')).json()) as { setup_required?: boolean };
  if (me.setup_required) {
    const setupRes = await request.post('/api/auth/setup', {
      data: { username: ADMIN_USER, password: ADMIN_PASSWORD, token: SETUP_TOKEN },
    });
    expect(setupRes.ok()).toBeTruthy();
    return;
  }
  const res = await request.post('/api/auth/login', { data: { username: ADMIN_USER, password: ADMIN_PASSWORD } });
  expect(res.ok()).toBeTruthy();
}

export async function createPage(
  request: APIRequestContext,
  pagePath: string,
  title: string,
  content: string,
): Promise<{ revision: string; page_path: string }> {
  const res = await request.post('/api/page', { data: { page_path: pagePath, title, content_markdown: content } });
  expect(res.status(), await res.text()).toBe(201);
  return res.json();
}

/** wiki/e2e/foo.md → /p/e2e/foo */
export const pageUrl = (pagePath: string) => `/p/${pagePath.replace(/^wiki\//, '').replace(/\.md$/, '')}`;

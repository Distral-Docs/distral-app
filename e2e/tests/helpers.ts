import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const ADMIN_USER = process.env.E2E_ADMIN_USERNAME ?? 'admin';
export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

/** A per-run suffix so reruns against the same server don't collide. */
export const RUN = Date.now().toString(36);

export async function signInThroughForm(page: Page): Promise<void> {
  if (!ADMIN_PASSWORD) throw new Error('Set E2E_ADMIN_PASSWORD');
  await page.goto('/');
  await page.getByLabel('Username').fill(ADMIN_USER);
  await page.getByLabel('Password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('button', { name: 'MCP & API Keys' }).first()).toBeVisible();
}

/** Signs the API context in (sharing cookies with the page when it is page.request). */
export async function signInApi(request: APIRequestContext): Promise<void> {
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

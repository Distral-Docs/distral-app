import { expect, test } from '@playwright/test';
import { RUN, createPage, pageUrl, signInApi, signInThroughForm } from './helpers';

test.describe('core flows', () => {
  test('sign in through the login form', async ({ page }) => {
    await signInThroughForm(page);
    await expect(page.getByText('Spaces', { exact: true }).first()).toBeVisible();
    const me = await (await page.request.get('/api/auth/me')).json();
    expect(me.authenticated).toBe(true);
  });

  test('read a page', async ({ page }) => {
    await signInApi(page.request);
    const path = `wiki/e2e/read-${RUN}.md`;
    await createPage(page.request, path, `Reading test ${RUN}`, `# Reading test ${RUN}\n\nThe quick brown fox ${RUN}.`);
    await page.goto(pageUrl(path));
    await expect(page.getByRole('heading', { level: 1, name: `Reading test ${RUN}` })).toBeVisible();
    await expect(page.getByText(`The quick brown fox ${RUN}.`)).toBeVisible();
  });

  test('edit a page in the Markdown editor', async ({ page }) => {
    await signInApi(page.request);
    const path = `wiki/e2e/edit-${RUN}.md`;
    await createPage(page.request, path, `Editing test ${RUN}`, 'Original body.');
    await page.goto(pageUrl(path));
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Markdown' }).click();
    const body = page.locator('#editor-body');
    await body.fill(`Edited body ${RUN}.`);
    // With live editing on, Save writes the shared draft through /api/live/pages/:id/save;
    // without it, the editor saves with PUT /api/page.
    const saving = page.waitForResponse(
      (r) =>
        (r.url().endsWith('/api/page') && r.request().method() === 'PUT') ||
        (/\/api\/live\/pages\/[^/]+\/save$/.test(r.url()) && r.request().method() === 'POST'),
    );
    await page.getByRole('button', { name: /Save changes/ }).click();
    expect((await saving).status()).toBe(200);
    // Back in the reader, showing the new text.
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    await expect(page.locator('main').getByText(`Edited body ${RUN}.`)).toBeVisible();

    const saved = await (await page.request.get(`/api/page?path=${encodeURIComponent(path)}`)).json();
    expect(saved.content_markdown).toContain(`Edited body ${RUN}.`);
  });

  test('search finds a page and opens it', async ({ page }) => {
    await signInApi(page.request);
    const word = `zephyrine${RUN}`;
    const path = `wiki/e2e/search-${RUN}.md`;
    await createPage(page.request, path, `Search test ${RUN}`, `This page mentions ${word}.`);
    await page.goto('/');
    await page.getByRole('button', { name: /Search docs/ }).first().click();
    await page.getByPlaceholder(/Search docs/).fill(word);
    await page.getByRole('option', { name: new RegExp(`Search test ${RUN}`) }).first().click();
    await expect(page).toHaveURL(new RegExp(pageUrl(path)));
    await expect(page.getByRole('heading', { level: 1, name: `Search test ${RUN}` })).toBeVisible();
  });

  test('approve an agent proposal from Review & Activity', async ({ page }) => {
    await signInApi(page.request);
    const path = `wiki/e2e/proposal-${RUN}.md`;
    const created = await createPage(page.request, path, `Proposal test ${RUN}`, 'Before the proposal.');
    const proposed = await page.request.post('/api/proposals', {
      data: {
        operation: 'update',
        page_path: path,
        expected_revision: created.revision,
        content_markdown: `After the proposal ${RUN}.`,
        change_summary: `E2E proposal ${RUN}`,
      },
    });
    expect(proposed.ok(), await proposed.text()).toBeTruthy();

    await page.goto('/activity');
    const resolving = page.waitForResponse((r) => /\/api\/proposals\/[^/]+\/resolve$/.test(r.url()));
    await page.getByRole('button', { name: `Approve and merge the proposal for ${path}` }).click();
    expect((await resolving).status()).toBe(200);
    await expect(page.getByRole('button', { name: `Approve and merge the proposal for ${path}` })).toHaveCount(0);

    const after = await (await page.request.get(`/api/page?path=${encodeURIComponent(path)}`)).json();
    expect(after.content_markdown).toContain(`After the proposal ${RUN}.`);
  });
});

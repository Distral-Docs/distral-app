import { expect, test, type Page } from '@playwright/test';
import { RUN, createPage, pageUrl, signInApi } from './helpers';

/** The editor's Markdown as this browser has it. */
async function markdownOf(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Markdown' }).click();
  const text = await page.locator('#editor-body').inputValue();
  await page.getByRole('button', { name: 'Visual' }).click();
  return text;
}

async function typeAtEndOf(page: Page, blockText: string, text: string) {
  const block = page.locator('[data-block-id]', { hasText: blockText }).first();
  // A paragraph is a rich-text field once its editor has loaded, or a plain text field.
  const field = block.locator('[contenteditable="true"], textarea').first();
  await field.click();
  await field.press('End');
  await field.pressSequentially(text, { delay: 20 });
}

test.describe('live editing', () => {
  test('two browsers edit one page together and one saves both', async ({ browser, baseURL }) => {
    const path = `wiki/e2e/live-${RUN}.md`;
    const one = await browser.newContext({ baseURL });
    const two = await browser.newContext({ baseURL });
    await signInApi(one.request);
    await signInApi(two.request);
    await createPage(
      one.request,
      path,
      `Live ${RUN}`,
      `# Live ${RUN}\n\nFirst paragraph.\n\n## Second\n\nSecond paragraph.\n`,
    );
    const a = await one.newPage();
    const b = await two.newPage();
    for (const page of [a, b]) {
      await page.goto(pageUrl(path));
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(page.locator('[data-block-id]').first()).toBeVisible();
    }

    await typeAtEndOf(a, 'First paragraph.', ` From A ${RUN}.`);
    await typeAtEndOf(b, 'Second paragraph.', ` From B ${RUN}.`);

    // Each browser shows the other's words without anyone saving.
    await expect.poll(() => markdownOf(a), { timeout: 10_000 }).toContain(`From B ${RUN}.`);
    await expect.poll(() => markdownOf(b), { timeout: 10_000 }).toContain(`From A ${RUN}.`);
    expect(await markdownOf(a)).toBe(await markdownOf(b));

    // Nothing is in Git until someone saves.
    const before = await (await one.request.get(`/api/page?path=${encodeURIComponent(path)}`)).json();
    expect(before.content_markdown).not.toContain('From A');

    const saving = a.waitForResponse((r) => /\/api\/live\/pages\/[^/]+\/save$/.test(r.url()));
    await a.getByRole('button', { name: /Save changes/ }).click();
    expect((await saving).status()).toBe(200);
    const after = await (await one.request.get(`/api/page?path=${encodeURIComponent(path)}`)).json();
    expect(after.content_markdown).toContain(`From A ${RUN}.`);
    expect(after.content_markdown).toContain(`From B ${RUN}.`);

    await one.close();
    await two.close();
  });

  test('typing on without a pause after Enter lands in the new block', async ({ page }) => {
    await signInApi(page.request);
    await page.goto('/new');
    await page.getByLabel('Page title').fill(`Fast ${RUN}`);
    await page.getByLabel('Page title').press('Enter');
    // Everything below arrives as fast as the browser takes it: quicker than people, but a slow
    // computer or a long page makes the same gap.
    const lines = ['Hello there.', '## This week', '- first', 'second', '', '[] a to-do', 'another', '', 'Last line'];
    for (const [i, line] of lines.entries()) {
      if (i > 0) await page.keyboard.press('Enter');
      await page.keyboard.type(line);
    }
    expect((await markdownOf(page)).trim()).toBe(
      ['Hello there.', '## This week', '- first\n- second', '- [ ] a to-do\n- [ ] another', 'Last line'].join('\n\n'),
    );
  });
});

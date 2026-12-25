import { chromium, expect as baseExpect, type BrowserContext, type Page } from '@playwright/test';
import { eventually } from '../lib/hook-receiver.js';
import type { Person } from '../lib/person.js';
import type { Scenario } from '../lib/world.js';

const expect = baseExpect.configure({ timeout: 10_000 });

const address = (path: string) => `/p/${path.replace(/^wiki\//, '').replace(/\.md$/, '')}`;

export const webApp: Scenario = {
  id: 'web',
  title: 'A day in the web app',
  browser: true,
  async run({ server, maya, priya, ken, claude, chatgpt }, check) {
    const browser = await chromium.launch();
    /** What the browser complained about: script errors, blocked content, failed requests. */
    const complaints: string[] = [];
    const contexts: BrowserContext[] = [];
    const open = async (options = {}): Promise<Page> => {
      const context = await browser.newContext({ baseURL: server.url, ...options });
      contexts.push(context);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on('pageerror', (err) => complaints.push(`${page.url()}: ${err.message}`));
      page.on('console', (message) => {
        // Being signed out is reported by the browser as a failed request.
        if (message.type() === 'error' && !/status of 401/.test(message.text())) complaints.push(`${page.url()}: ${message.text()}`);
      });
      return page;
    };
    const signIn = async (page: Page, who: Person) => {
      await page.goto('/');
      await page.getByRole('link', { name: /Continue with Harborlight/ }).or(page.getByRole('button', { name: /Continue with Harborlight/ })).click();
      await page.getByRole('link', { name: who.name }).click();
      await expect(page.locator('main').first()).toBeVisible();
    };
    /** Something a person does and what they should then see. The day goes on if it fails. */
    const step = async (claim: string, act: () => Promise<unknown>) => {
      try {
        await act();
        check.that(claim, true);
      } catch (err) {
        check.that(claim, false, (err as Error).message.replace(/\u001b\[[0-9;]*m/g, ''));
      }
    };

    try {
      const harbour = 'wiki/desk/harbour-guide.md';
      const berths = 'wiki/desk/berths.md';
      const write = (page_path: string, title: string, content_markdown: string) =>
        claude.must('create_page', { page_path, title, content_markdown, ...claude.because('Write the harbour guide') });
      await write(berths, 'Berths', 'Berth 4 is ours.');
      await write(
        harbour,
        'Harbour guide',
        '# Harbour guide\n\nWhere boats moor. See [[desk/berths]].\n\n## Arrivals\n\n- Radio channel 12\n- Slow down\n  - to three knots\n\n## Plan\n\n```mermaid\nflowchart LR\n  Sea --> Pier\n```\n\n| Berth | Boat |\n| --- | --- |\n| 4 | Lotte |\n',
      );

      const desk = await open();
      await step('Priya signs in with the company account', () => signIn(desk, priya));
      await step('She reads a page: headings, a table, a list and a link to another page', async () => {
        await desk.goto(address(harbour));
        const main = desk.locator('main');
        await expect(main.getByRole('heading', { level: 1, name: 'Harbour guide' })).toBeVisible();
        await expect(main.getByRole('cell', { name: 'Lotte' })).toBeVisible();
        await expect(main.getByText('to three knots')).toBeVisible();
      });
      await step('The diagram is drawn', () => expect(desk.locator('main svg').filter({ hasText: 'Pier' }).first()).toBeVisible());
      await step('Following a link opens the page, and Back returns', async () => {
        await desk.locator('main').getByRole('link', { name: 'Berths' }).first().click();
        await expect(desk.getByRole('heading', { level: 1, name: 'Berths' })).toBeVisible();
        await desk.goBack();
        await expect(desk.getByRole('heading', { level: 1, name: 'Harbour guide' })).toBeVisible();
      });
      await step('Search finds a page by a word in it', async () => {
        await desk.keyboard.press('ControlOrMeta+k');
        await desk.getByPlaceholder(/Search docs/).fill('three knots');
        await desk.getByRole('option', { name: /Harbour guide/ }).first().click();
        await expect(desk).toHaveURL(new RegExp(`${address(harbour)}`));
      });
      await step('She edits it in Markdown and saves', async () => {
        await desk.goto(address(harbour));
        await desk.getByRole('button', { name: 'Edit', exact: true }).click();
        await desk.getByRole('button', { name: 'Markdown' }).click();
        const editor = desk.locator('#editor-body');
        await editor.fill((await editor.inputValue()).replace('Radio channel 12', 'Radio channel 14'));
        await desk.getByRole('button', { name: /Save changes/ }).click();
        await expect(desk.locator('main').getByText('Radio channel 14')).toBeVisible();
        const saved = (await priya.page(harbour)).content_markdown;
        expect(saved).toContain('Radio channel 14');
        expect(saved).toContain('  - to three knots');
      });
      await step('She writes a new page in the visual editor', async () => {
        await desk.goto('/new?in=wiki/desk/');
        await desk.getByPlaceholder('Untitled document').fill('Tide log');
        const paragraph = desk.getByLabel('Paragraph', { exact: true }).first();
        await paragraph.click();
        await desk.keyboard.type('High water at noon.');
        await desk.getByRole('button', { name: 'Create page' }).click();
        await expect(desk.getByRole('heading', { level: 1, name: 'Tide log' })).toBeVisible();
        const made = await priya.must('GET', '/api/tree?workspace=desk');
        expect(JSON.stringify(made)).toContain('Tide log');
      });
      await step('A title in Japanese is enough to save a page', async () => {
        await desk.goto('/new?in=wiki/desk/');
        await desk.getByPlaceholder('Untitled document').fill('船の予定');
        await desk.getByLabel('Paragraph', { exact: true }).first().fill('九時に出航。');
        await desk.getByRole('button', { name: 'Create page' }).click();
        await expect(desk.getByRole('heading', { level: 1, name: '船の予定' })).toBeVisible();
        expect((await priya.page('wiki/desk/船の予定.md')).content_markdown).toContain('九時に出航。');
      });
      await step('An assistant saves the page she is reading; she is told, and one click shows the new text', async () => {
        await desk.goto(address(berths));
        await expect(desk.getByText('Berth 4 is ours.')).toBeVisible();
        const now = await claude.must('read_page', { page_path: berths });
        await claude.must('update_page', { page_path: berths, expected_revision: now.revision, content_markdown: 'Berths 4 and 5 are ours.', ...claude.because('We got berth 5') });
        await expect(desk.getByTestId('live-change-toast')).toContainText('saved a newer version of this page');
        await desk.getByRole('button', { name: 'Show latest' }).click();
        await expect(desk.locator('main').getByText('Berths 4 and 5 are ours.')).toBeVisible();
      });

      await step('Maya comments on a page, and the comment is there for Priya', async () => {
        const office = await open();
        await signIn(office, maya);
        await office.goto(address(berths));
        await expect(office.getByRole('heading', { level: 1, name: 'Berths' })).toBeVisible();
        const comments = office.getByRole('tab', { name: /^Comments/ });
        if (!(await comments.isVisible())) await office.getByRole('button', { name: 'Toggle document margin' }).click();
        await comments.click();
        await office.getByLabel('New comment').fill('Who booked berth 5?');
        await office.getByRole('button', { name: /^(Comment|Post|Send|Add comment)/ }).last().click();
        await expect(office.getByLabel(/^Comment thread by/).getByText('Who booked berth 5?')).toBeVisible();
        expect(JSON.stringify(await priya.must('GET', `/api/comments?path=${berths}`))).toContain('Who booked berth 5?');
      });
      await step('She approves a suggestion from ChatGPT with one click', async () => {
        await chatgpt.must('propose_change', { operation: 'update', page_path: berths, content_markdown: 'Berths 4, 5 and 6 are ours.', ...chatgpt.because('Add berth 6') });
        await desk.goto('/activity');
        await desk.getByRole('button', { name: `Approve and merge the proposal for ${berths}` }).click();
        await expect(desk.getByRole('button', { name: `Approve and merge the proposal for ${berths}` })).toHaveCount(0);
        const text = await eventually(async () => ((await priya.page(berths)).content_markdown.includes('4, 5 and 6') ? true : null), 5_000);
        expect(text).toBe(true);
      });
      await step('The graph shows the pages and finds one by name', async () => {
        await desk.goto('/graph');
        await expect(desk.getByLabel(/^Knowledge graph with \d+ pages/)).toBeVisible();
        await desk.getByPlaceholder('Find a page').fill('Harbour');
        await expect(desk.getByText('Harbour guide').first()).toBeVisible();
      });
      for (const [name, url] of [['facts', '/reconciliation'], ['import', '/import'], ['activity', '/activity'], ['home', '/']] as const) {
        await step(`The ${name} view opens`, async () => {
          await desk.goto(url);
          await expect(desk.locator('main').first()).toBeVisible();
          await expect(desk.getByText(/Something went wrong/i)).toHaveCount(0);
        });
      }

      await step('Ken, who may only read, is offered no Edit button', async () => {
        const ro = await open();
        await signIn(ro, ken);
        await ro.goto(address(harbour));
        await expect(ro.getByRole('heading', { level: 1, name: 'Harbour guide' })).toBeVisible();
        await expect(ro.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
      });
      await step('A share link opens the page for someone without an account', async () => {
        const share = await priya.must('POST', '/api/shares', { page_path: harbour });
        const visitor = await open();
        await visitor.goto(share.url);
        await expect(visitor.getByRole('heading', { level: 1, name: 'Harbour guide' })).toBeVisible();
        await expect(visitor.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
      });
      await step('On a phone the page fits the screen and the menu opens', async () => {
        const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        await signIn(phone, priya);
        await phone.goto(address(harbour));
        await expect(phone.getByRole('heading', { level: 1, name: 'Harbour guide' })).toBeVisible();
        expect(await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
        for (const name of ['Edit', 'More page actions', 'Toggle document margin']) {
          await expect(phone.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
        }
        await phone.getByRole('button', { name: 'Open navigation' }).click();
        await expect(phone.getByRole('dialog', { name: 'Navigation' }).getByLabel('Workspace navigation')).toBeInViewport();
      });
      check.same('The browser had nothing to complain about', [...new Set(complaints)], []);
    } finally {
      await Promise.allSettled(contexts.map((c) => c.close()));
      await browser.close();
    }
  },
};

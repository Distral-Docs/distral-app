import { expect, test, type Page } from '@playwright/test';

// Use the real UI with controlled timing and errors, independent of server fixtures.
const files = ['Design brief', 'Release checklist'].map((title, i) => ({
  type: 'file', name: `note-${i}.md`, path: `wiki/design/note-${i}.md`, title,
}));

async function reader(page: Page) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const doc = files.find((file) => file.path === url.searchParams.get('path')) ?? files[0];
    const data: Record<string, unknown> = {
      '/api/auth/me': {
        authenticated: true, auth_mode: 'local', llm_assist: { enabled: false },
        principal: { subject: 'Reader', role: 'owner', scopes: ['knowledge:read', 'knowledge:write'], workspaces: ['*'] },
      },
      '/api/tree': { pages: [{ name: 'design', type: 'dir', path: 'wiki/design', children: files }] },
      '/api/proposals': { proposals: [] }, '/api/activity': { entries: [] },
      '/api/reconciliation/conflicts': { conflicts: [] }, '/api/comments': { comments: [] },
      '/api/notifications/unread-count': { unread_count: 0 }, '/api/page/validate': { issues: [] },
      '/api/page': {
        page_id: doc.name, page_path: doc.path, revision: 'a'.repeat(40), content_hash: 'b'.repeat(64),
        content_markdown: '## Rationale\n\n' + 'A paragraph of context.\n\n'.repeat(60) + '## Next steps',
        backlinks: [], outgoing_links: [], recent_revisions: [],
        frontmatter: {
          id: doc.name, title: doc.title, workspace: 'design', page_type: 'guide', status: 'active',
          tags: [], sources: [], related: [], supersedes: [], superseded_decisions: [], superseded_by: null,
          created_at: '2026-01-01', updated_at: '2026-01-01',
        },
      },
      '/api/watch': { watching: false, reason: null },
    };
    if (url.pathname === '/api/watch' && route.request().method() !== 'GET') {
      return route.fulfill({ status: 500, json: { error: 'Watch failed' } });
    }
    return route.fulfill({ status: data[url.pathname] ? 200 : 404, json: data[url.pathname] ?? {} });
  });
  await page.goto('/p/design/note-0');
  await expect(page.locator('#doc-heading')).toHaveText(files[0].title);
}

test('the last route wins even if an earlier page read finishes afterwards', async ({ page }) => {
  await reader(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/page?*', async (route) => { await gate; await route.fallback(); });
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  const target = nav.getByRole('button', { name: files[1].title });
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/page');
  await target.click();
  try {
    await expect(target).toHaveAttribute('aria-busy', 'true');
    await expect(nav.getByRole('button', { name: files[0].title })).toHaveAttribute('aria-current', 'page');
    await nav.getByRole('button', { name: /Review & Activity/ }).click();
    await expect(page.locator('#activity-heading')).toBeVisible();
  } finally {
    release();
  }
  await (await response).finished();
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveURL(/\/activity$/);
  await expect(page.locator('#activity-heading')).toBeFocused();
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false');
});

test('a failed Watch action gives a dismissible error, never a success check', async ({ page }) => {
  await reader(page);
  await page.getByRole('button', { name: 'Watch', exact: true }).click();
  const alert = page.getByRole('alert').filter({ hasText: /watch|failed/i });
  await expect(alert).toBeVisible();
  await expect(alert.locator('.lucide-check')).toHaveCount(0);
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(alert).not.toBeVisible();
});

test('section navigation stays in the document and unavailable clipboard is not success', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await reader(page);
  const margin = page.getByLabel('Document outline, provenance & comments');
  await margin.getByRole('link', { name: 'Next steps' }).click();
  await expect(page).toHaveURL(/\/p\/design\/note-0#next-steps$/);
  await expect(page.locator('h2#next-steps')).toBeInViewport();
  await margin.getByText('Document details', { exact: true }).click();
  await margin.getByRole('button', { name: /Copy (raw )?Markdown/i }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not copy' })).toBeVisible();
});

test.describe('compact workspaces', () => {
  test.use({ hasTouch: true, reducedMotion: 'reduce' });
  for (const width of [320, 390, 1024]) {
    test(`panels, toolbar and actions at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 780 });
      await reader(page);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      if (width < 1024) {
        await button('Open navigation').click();
        const create = button('New document in Design');
        await expect(create).toHaveCSS('opacity', '1');
        expect((await create.boundingBox())!.height).toBeGreaterThanOrEqual(40);
        await button('Close navigation').click();
      }
      const margin = button('Toggle document margin');
      await margin.click();
      const dialog = page.getByRole('dialog', { name: 'Document margin' });
      await expect(dialog).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(margin).toBeFocused();
      await margin.click();
      await dialog.getByRole('link', { name: 'Next steps' }).click();
      await expect(dialog).not.toBeVisible();
      await expect(page.locator('h2#next-steps')).toBeInViewport();
      await expect(page).toHaveURL(/\/p\/design\/note-0#next-steps$/);
      await button('Edit').click();
      const cancel = button('Cancel');
      await expect(cancel).toBeInViewport();
      const toolbar = page.locator('form > header');
      const boxes = await toolbar.locator('button:visible').evaluateAll((buttons) => buttons.map((b) => {
        const { left, right, top, bottom } = b.getBoundingClientRect();
        return { left, right, top, bottom };
      }));
      for (const [i, a] of boxes.entries()) {
        expect(a.left).toBeGreaterThanOrEqual(0);
        expect(a.right).toBeLessThanOrEqual(width);
        for (const b of boxes.slice(i + 1)) {
          expect(a.right <= b.left || b.right <= a.left || a.top >= b.bottom || a.bottom <= b.top).toBe(true);
        }
      }
      await button('Toggle document details').click();
      await expect(page.getByRole('dialog', { name: 'Document details' })).toBeInViewport();
      await button('Close document details').click();
      await cancel.click();
      await expect(page.locator('#doc-heading')).toBeFocused();
    });
  }
});

test('Escape closes the account menu but not the phone drawer it is in', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await reader(page);
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const drawer = page.locator('dialog[open]');
  const account = drawer.getByRole('button', { name: /^Account and workspace settings/ });
  await account.click();
  await expect(account).toHaveAttribute('aria-expanded', 'true');
  for (const name of ['Trash', 'Sign out']) await expect(drawer.getByRole('button', { name })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(account).toHaveAttribute('aria-expanded', 'false');
  await expect(account).toBeFocused();
  await expect(drawer).toBeVisible();
});

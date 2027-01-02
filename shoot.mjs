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

const SPEC = `openapi: 3.0.3
info: { title: Orders, version: 2.1.0 }
servers: [{ url: https://api.example.com/v2 }]
paths:
  /orders:
    post:
      operationId: createOrder
      summary: Create an order
      description: Places an order for one customer.
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required: [customer]
              properties:
                customer: { type: string, description: Customer id, example: cus_184 }
                note: { type: string, example: Leave at the door }
      responses: { '201': { description: The order that was made } }
`;
const spec = path.join(DATA_DIR, 'repo/docs/specs/orders.yaml');
fs.mkdirSync(path.dirname(spec), { recursive: true });
fs.writeFileSync(spec, SPEC);

const page_ = (page_path, title, page_type, content_markdown, extra = {}) =>
  post('/api/page', { page_path, title, page_type, content_markdown, ...extra });
const docs = LABEL === 'public-docs';
const text = (body) => `${body}\n`;
await page_('wiki/eng/queue-choice.md', 'Queue for background jobs', 'decision', text('## Context\n\nJobs were lost on restart.\n\n## Decision\n\nKeep them in Postgres.\n\n## Consequences\n\nOne system to run.'), {
  properties: { decision_status: 'accepted', decided_on: '2026-11-18', owner: 'Maya' },
});
await page_('wiki/eng/token-lifetime.md', 'Sign-in token lifetime', 'decision', text('## Context\n\nTokens lasted a week.\n\n## Decision\n\nAn hour, with refresh.\n\n## Consequences\n\nFewer stale sessions.'), {
  properties: { decision_status: 'proposed', owner: 'Sam' },
});
await page_('wiki/eng/search-index.md', 'Search index', 'decision', text('## Context\n\nSearch was slow.\n\n## Decision\n\nSQLite full text.\n\n## Consequences\n\nNothing else to host.'), {
  properties: { decision_status: 'accepted', decided_on: '2026-12-02', owner: 'Maya' },
});
await page_('wiki/eng/worker.md', 'Worker', 'architecture', text('Runs the jobs in [[wiki/eng/queue-choice]].'), { relations: [{ rel: 'decided_in', to: 'wiki/eng/queue-choice.md' }] });

const shot = async (name) => {
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
};
const attempt = async (name, fn) => {
  try {
    await fn();
  } catch (err) {
    console.log(`!! ${name}: ${err.message.split('\n')[0]}`);
    await shot(`${name}-failed`);
  }
};

if (LABEL !== 'imports') {
  const fence = '```openapi\nspec_source: docs/specs/orders.yaml\noperation_id: createOrder\n```';
  const body = `Send one request for each order. You get the order back with its id.\n\n${fence}\n\n## When it fails\n\nA 422 names the field to fix.\n`;
  const where = docs ? 'docs/eng/create-an-order.md' : 'wiki/eng/create-an-order.md';
  await page_(where, 'Create an order', 'reference', body, docs ? { visibility: 'public', dev_docs: { section: 'Orders' } } : {});
  if (docs) {
    await page_('docs/eng/quickstart.md', 'Quickstart', 'guide', 'Get a key, then send your first order.\n\n## 1. Get a key\n\nKeys are under **Settings**.\n\n## 2. Send an order\n\nSee [[docs/eng/create-an-order]].\n', { visibility: 'public', dev_docs: { section: 'Getting started' } });
  }
  await attempt('page', async () => {
    await page.goto(docs ? `/?page=${encodeURIComponent(where)}` : '/p/eng/create-an-order');
    await page.getByRole('heading', { level: 1, name: 'Create an order' }).waitFor();
    await shot('page');
    await page.getByRole('button', { name: /^Edit/ }).first().click();
    const panel = page.getByLabel('Document details');
    await page.waitForTimeout(1500);
    if (!(await panel.isVisible())) await page.getByRole('button', { name: /details/i }).first().click();
    await panel.waitFor();
    await shot('editor');
  });
  if (docs) {
    await attempt('public', async () => {
      const visitor = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 800 } });
      const p = await visitor.newPage();
      await p.goto('/public');
      await p.waitForTimeout(1500);
      await p.screenshot({ path: path.join(OUT, 'public-home.png') });
      await p.getByRole('link', { name: 'Create an order' }).or(p.getByRole('button', { name: 'Create an order' })).first().click();
      await p.waitForTimeout(1500);
      await p.screenshot({ path: path.join(OUT, 'public-page.png') });
    });
  }
}

if (LABEL !== 'public-docs') {
  await attempt('graph', async () => {
    await page.goto('/graph');
    await page.getByRole('heading', { name: 'Knowledge graph' }).waitFor();
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await shot('graph-list');
    if (LABEL === 'imports') {
      await page.getByRole('button', { name: 'Properties', exact: true }).click();
      await page.getByLabel('Page type', { exact: true }).selectOption('decision');
      await page.waitForTimeout(600);
      await page.getByLabel('Count by').selectOption('property:decision_status');
      await shot('graph-properties');
    }
  });
  await attempt('proposal', async () => {
    const current = await (await api.get('/api/page?path=wiki/eng/token-lifetime.md')).json();
    await post('/api/proposals', {
      operation: 'update',
      page_path: 'wiki/eng/token-lifetime.md',
      expected_revision: current.revision,
      content_markdown: current.content_markdown.replace('An hour, with refresh.', 'Thirty minutes, with refresh.'),
      change_summary: 'Agreed in the security review',
      properties: { decision_status: 'accepted', decided_on: '2027-01-01', owner: 'Sam' },
      relations: [{ rel: 'depends_on', to: 'wiki/eng/worker.md' }],
    });
    await page.goto('/activity');
    await page.getByText('Sign-in token lifetime').first().waitFor();
    await page.waitForTimeout(800);
    const review = page.getByRole('button', { name: /review|sign-in token lifetime/i }).first();
    if (!(await page.getByText('Reviewers').first().isVisible().catch(() => false))) await review.click();
    await page.getByText('Reviewers').first().scrollIntoViewIfNeeded();
    await shot('proposal');
  });
}
await browser.close();

import { describe, expect, it } from 'vitest';
import { buildZipArchive, importers } from '@distral/core';

const { planImport, readExport, sourceTreeFromZip, detectImportSource, rewriteMdxComponents, rewriteColonAdmonitions, rewriteIndentedAdmonitions, rewriteGitbookBlocks } =
  importers;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const zipOf = (root: string, files: Record<string, string | Buffer>) =>
  buildZipArchive(Object.entries(files).map(([name, data]) => ({ name: `${root}/${name}`, data: typeof data === 'string' ? Buffer.from(data) : data })));

async function planOf(zip: Buffer) {
  const { tree } = sourceTreeFromZip(zip);
  const source = detectImportSource(tree)?.id;
  const plan = planImport(await readExport(tree), { workspace: 'docs' });
  return { source, plan, page: (title: string) => plan.pages.find((p) => p.title === title)! };
}

describe('Mintlify', () => {
  it('reads a docs repo: navigation order, MDX components, root links and images', async () => {
    const zip = await zipOf('acme-docs-main', {
      'docs.json': JSON.stringify({
        $schema: 'https://mintlify.com/docs.json',
        name: 'Acme',
        navigation: {
          tabs: [
            { tab: 'Guides', groups: [{ group: 'Get started', pages: ['introduction', 'quickstart'] }] },
            { tab: 'API', groups: [{ group: 'Endpoints', pages: ['api-reference/create-user', { group: 'Nested', pages: ['api-reference/delete-user'] }] }] },
          ],
        },
      }),
      'README.md': '# Acme docs repo\n\nRun mint dev.',
      'introduction.mdx': '---\ntitle: Introduction\ndescription: What Acme is\nicon: rocket\n---\n\nimport Shared from "/snippets/shared.mdx";\n\nWelcome. Start with the [quickstart](/quickstart).\n\n<Note>\n  Acme is in beta.\n</Note>\n\n<CardGroup cols={2}>\n  <Card title="Quickstart" icon="bolt" href="/quickstart">\n    Up in five minutes.\n  </Card>\n  <Card title="API" href="/api-reference/create-user" />\n</CardGroup>\n\n<Frame>\n  <img src="/images/hero.png" alt="Dashboard" />\n</Frame>\n\n<Shared />',
      'quickstart.mdx': '---\ntitle: Quickstart\n---\n\n<Steps>\n  <Step title="Install">\n    Run this:\n\n    ```bash\n    npm i acme\n    ```\n  </Step>\n  <Step title="Call the API">\n    See [Create user](/api-reference/create-user).\n  </Step>\n</Steps>\n\n<Tabs>\n  <Tab title="Node">\n    ```js\n    acme.init()\n    ```\n  </Tab>\n  <Tab title="Python">\n    ```py\n    acme.init()\n    ```\n  </Tab>\n</Tabs>\n\n<Warning>Keep your key secret.</Warning>\n\n<Mermaid chart="graph" />',
      'api-reference/create-user.mdx': '---\ntitle: Create user\nopenapi: POST /users\n---\n\n<ParamField body="email" type="string" required>\n  The email.\n</ParamField>',
      'api-reference/delete-user.mdx': '---\ntitle: Delete user\n---\n\nDeletes a user.',
      'snippets/shared.mdx': 'Shared text.',
      'images/hero.png': PNG,
    });
    const { source, plan, page } = await planOf(zip);
    expect(source).toBe('mintlify');
    expect(plan.pages.map((p) => p.path)).toEqual([
      'wiki/docs/api-reference/create-user.md',
      'wiki/docs/api-reference/delete-user.md',
      'wiki/docs/introduction.md',
      'wiki/docs/quickstart.md',
    ]);
    const intro = page('Introduction').body;
    expect(intro).not.toContain('import Shared');
    expect(intro).toContain('Start with the [[wiki/docs/quickstart.md|quickstart]].');
    expect(intro).toContain('> **Note**\n>\n> Acme is in beta.');
    expect(intro).toContain('- [[wiki/docs/quickstart.md|Quickstart]]: Up in five minutes.');
    expect(intro).toContain('- [[wiki/docs/api-reference/create-user.md|API]]');
    expect(intro).toContain('![Dashboard](distral-import:asset:images%2Fhero.png)');
    expect(page('Introduction').properties).toEqual({ description: 'What Acme is' });

    const quick = page('Quickstart').body;
    expect(quick).toContain('### Install\n\nRun this:\n\n```bash\nnpm i acme\n```');
    expect(quick).toContain('**Node**\n\n```js\nacme.init()\n```');
    expect(quick).toContain('**Warning** Keep your key secret.');
    expect(page('Create user').body).toBe('**email**\n\nThe email.');
    expect(plan.report.issues.map((i) => `${i.sourcePath}: ${i.message}`)).toEqual([
      'introduction.mdx: Site components without a Distral equivalent (Shared) were removed; their text was kept.',
      'quickstart.mdx: Site components without a Distral equivalent (Mermaid) were removed; their text was kept.',
    ]);
    // Repository files at the root are not pages.
    expect(plan.pages.some((p) => p.title === 'Acme docs repo')).toBe(false);
  });
});

describe('GitBook', () => {
  it('follows SUMMARY.md for order and parents and rewrites GitBook blocks', async () => {
    const zip = await zipOf('handbook', {
      '.gitbook.yaml': 'root: ./\nstructure:\n  readme: README.md\n  summary: SUMMARY.md\n',
      'SUMMARY.md': '# Table of contents\n\n* [Welcome](README.md)\n\n## Teams\n\n* [Engineering](teams/engineering.md)\n  * [On-call](teams/on-call.md)\n* [Benefits](benefits.md)\n',
      'README.md': '# Welcome\n\n{% hint style="info" %}\nThis handbook is public.\n{% endhint %}\n\n{% content-ref url="teams/engineering.md" %}\n[engineering.md](teams/engineering.md)\n{% endcontent-ref %}',
      'teams/engineering.md': '# Engineering\n\n<figure><img src="../.gitbook/assets/org chart.png" alt="Org chart"><figcaption><p>Our org</p></figcaption></figure>\n\n{% tabs %}\n{% tab title="Backend" %}\nGo and Postgres.\n{% endtab %}\n{% endtabs %}\n\n{% embed url="https://www.youtube.com/watch?v=x" %}\n\n{% swagger src="api.yaml" %}',
      'teams/on-call.md': '# On-call\n\nPage the lead.',
      'benefits.md': '# Benefits\n\nHealth and dental.',
      '.gitbook/assets/org chart.png': PNG,
    });
    const { source, plan, page } = await planOf(zip);
    expect(source).toBe('gitbook');
    expect(plan.pages.map((p) => [p.path, p.title])).toEqual([
      ['wiki/docs/benefits.md', 'Benefits'],
      ['wiki/docs/teams/engineering.md', 'Engineering'],
      ['wiki/docs/teams/engineering/on-call.md', 'On-call'],
      ['wiki/docs/welcome.md', 'Welcome'],
    ]);
    expect(page('Welcome').body).toContain('> **Info**\n>\n> This handbook is public.');
    expect(page('Welcome').body).toContain('[[wiki/docs/teams/engineering.md|engineering.md]]');
    const eng = page('Engineering').body;
    expect(eng).toContain('![Org chart](distral-import:asset:.gitbook%2Fassets%2Forg%20chart.png)\n\n*Our org*');
    expect(eng).toContain('**Backend**\n\nGo and Postgres.');
    expect(eng).toContain('[https://www.youtube.com/watch?v=x](https://www.youtube.com/watch?v=x)');
    expect(plan.report.issues.map((i) => i.message)).toContain('GitBook blocks without a Distral equivalent (swagger) were removed; their text was kept.');
  });
});

describe('Docusaurus', () => {
  it('imports docs/ with admonitions, tabs, sidebar positions and static images', async () => {
    const zip = await zipOf('site', {
      'docusaurus.config.ts': 'export default { title: "Acme" };',
      'package.json': '{"name":"site"}',
      'blog/2024-01-01-hello.md': '# Hello blog',
      'docs/intro.md': '---\nsidebar_position: 1\nslug: /\n---\n\n# Intro\n\n:::tip[Quick start]\nRun `npx create`.\n:::\n\n![Logo](/img/logo.png)\n\nNext: [Install](./guides/install.md).',
      'docs/guides/_category_.json': '{"label":"Guides","position":2}',
      'docs/guides/install.mdx': "---\ntitle: Install\nsidebar_position: 2\n---\n\nimport Tabs from '@theme/Tabs';\nimport TabItem from '@theme/TabItem';\n\n<Tabs>\n  <TabItem value=\"npm\" label=\"npm\">\n\n```bash\nnpm i acme\n```\n\n  </TabItem>\n</Tabs>\n\n:::warning\nNode 22 or newer.\n:::",
      'docs/guides/configure.md': '---\nsidebar_position: 1\n---\n\n# Configure\n\nSet the key.',
      'static/img/logo.png': PNG,
    });
    const { source, plan, page } = await planOf(zip);
    expect(source).toBe('docusaurus');
    expect(plan.pages.map((p) => p.path)).toEqual(['wiki/docs/guides/configure.md', 'wiki/docs/guides/install.md', 'wiki/docs/intro.md']);
    const intro = page('Intro').body;
    expect(intro).toContain('> **Tip: Quick start**\n>\n> Run `npx create`.');
    expect(intro).toContain('![Logo](distral-import:asset:static%2Fimg%2Flogo.png)');
    expect(intro).toContain('[[wiki/docs/guides/install.md|Install]]');
    const install = page('Install').body;
    expect(install).toContain('**npm**\n\n```bash\nnpm i acme\n```');
    expect(install).toContain('> **Warning**\n>\n> Node 22 or newer.');
    expect(install).not.toContain('import Tabs');
    expect(page('Intro').properties).toEqual({});
    // The build setup, the blog and category files are not reported as left out.
    expect(plan.report.issues).toEqual([]);
  });
});

describe('MkDocs', () => {
  it('reads docs_dir and nav titles, and turns admonitions and tabs into Markdown', async () => {
    const zip = await zipOf('proj', {
      'mkdocs.yml': 'site_name: Proj\ndocs_dir: documentation\nnav:\n  - Home: index.md\n  - Guide:\n      - Setting up: setup.md\nmarkdown_extensions:\n  - pymdownx.superfences:\n      custom_fences:\n        - name: mermaid\n          format: !!python/name:pymdownx.superfences.fence_code_format\n',
      'documentation/index.md': 'Welcome to Proj.\n\n!!! note "Heads up"\n    Read the [setup](setup.md) first.\n\n    ```bash\n    pip install proj\n    ```\n',
      'documentation/setup.md': '# Setup\n\n=== "macOS"\n\n    brew install proj\n\n=== "Linux"\n\n    apt install proj\n\n??? tip\n    Collapsed tip.\n',
    });
    const { source, plan, page } = await planOf(zip);
    expect(source).toBe('mkdocs');
    expect(plan.pages.map((p) => [p.path, p.title])).toEqual([
      ['wiki/docs/home.md', 'Home'],
      ['wiki/docs/setup.md', 'Setup'],
    ]);
    expect(page('Home').body).toContain('> **Note: Heads up**\n>\n> Read the [[wiki/docs/setup.md|setup]] first.\n>\n> ```bash\n> pip install proj\n> ```');
    const setup = page('Setup').body;
    expect(setup).toContain('**macOS**\n\nbrew install proj');
    expect(setup).toContain('> **Tip**\n>\n> Collapsed tip.');
  });
});

describe('rewriters on their own', () => {
  it('leave code blocks alone', () => {
    const issues: Parameters<typeof rewriteMdxComponents>[2] = [];
    expect(rewriteMdxComponents('```jsx\n<Note>in code</Note>\n```', 'a.mdx', issues)).toBe('```jsx\n<Note>in code</Note>\n```');
    expect(rewriteColonAdmonitions('```\n:::note\nx\n:::\n```')).toBe('```\n:::note\nx\n:::\n```');
    expect(rewriteGitbookBlocks('```\n{% hint style="info" %}\n```', 'a.md', issues)).toBe('```\n{% hint style="info" %}\n```');
    expect(rewriteIndentedAdmonitions('plain text')).toBe('plain text');
    expect(issues).toEqual([]);
  });

  it('leave no tag in a details summary, even one hidden inside another', () => {
    const issues: Parameters<typeof rewriteMdxComponents>[2] = [];
    const out = rewriteMdxComponents('<details>\n<summary>\nHi <scr<script>ipt>x</b>\n</summary>\nBody\n</details>', 'a.mdx', issues);
    expect(out).not.toMatch(/<script|<b>|<\/b>/i);
    expect(out).toContain('Body');
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  EmptyWikiPanel,
  PageProblemPanel,
  ServerUnreachable,
  type PageProblem,
} from '../src/components/StatePanels';
import { Toast } from '../src/components/Toast';

const noop = () => {};

function renderProblem(problem: PageProblem, withCreate = true): string {
  return renderToStaticMarkup(
    createElement(PageProblemPanel, {
      problem,
      onRetry: noop,
      onSearch: noop,
      onGoHome: noop,
      onCreateHere: withCreate ? noop : undefined,
    }),
  );
}

describe('state panels', () => {
  it('explains a missing page and offers to create it', () => {
    const html = renderProblem({ kind: 'not_found', target: 'wiki/product/roadmap.md' });
    expect(html).toContain('This page isn’t in the wiki');
    expect(html).toContain('wiki/product/roadmap.md');
    expect(html).toContain('Create a page here');
    expect(html).toContain('id="problem-heading"');
  });

  it('offers a retry when the connection drops', () => {
    const html = renderProblem({ kind: 'offline', target: 'wiki/a.md' }, false);
    expect(html).toContain('Can’t reach the server');
    expect(html).toContain('Try again');
    expect(html).not.toContain('Create a page here');
  });

  it('covers access and unknown addresses', () => {
    expect(renderProblem({ kind: 'forbidden', target: 'wiki/hr/pay.md' })).toContain('don’t have access');
    expect(renderProblem({ kind: 'bad_url', target: '/settings' })).toContain('Nothing lives at this address');
    expect(renderProblem({ kind: 'failed', target: 'wiki/a.md' })).toContain('didn’t load');
  });

  it('offers a new wiki an import first, then a page, templates and samples', () => {
    const html = renderToStaticMarkup(
      createElement(EmptyWikiPanel, {
        onCreateWithTemplate: noop,
        onLoadSample: async () => {},
        onImport: noop,
        onConnect: noop,
      }),
    );
    expect(html).toContain('Start your workspace');
    expect(html).toContain('Project Overview');
    expect(html).toContain('Blank page');
    expect(html).toContain('From Notion, Confluence');
    expect(html.indexOf('Import your docs')).toBeLessThan(html.indexOf('Blank page'));
    expect(html).toContain('Add sample pages');
    expect(html).toContain('Connect AI');
    expect(html.match(/<li/g)).toHaveLength(7);
  });

  it('renders toast action buttons when provided', () => {
    const html = renderToStaticMarkup(
      createElement(Toast, {
        message: { text: 'Moved to trash', tone: 'info', action: { label: 'Undo', onClick: noop } },
      }),
    );
    expect(html).toContain('Moved to trash');
    expect(html).toContain('Undo');
  });

  it('keeps the toast live region mounted when there is no message', () => {
    const html = renderToStaticMarkup(createElement(Toast, { message: null }));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
  });

  it('shows the knot and says it opens by itself when a Cloud workspace is waking', () => {
    const html = renderToStaticMarkup(
      createElement(ServerUnreachable, { kind: 'waking', retryAfterSeconds: 3, cloudWorkspace: true, onRetry: noop }),
    );
    expect(html).toContain('Opening your workspace');
    expect(html).toContain('Your docs will open here as soon as it’s ready.');
    expect(html).toContain('class="knot ');
    expect(html).toContain('role="status"');
    expect(html).toContain('Try again');
    expect(html).toContain('support@distral.app');
    expect(html).not.toContain('restarting it usually clears this');
  });

  it('sends an account that can’t open a Cloud workspace to its own, instead of offering a retry', () => {
    const html = renderToStaticMarkup(
      createElement(ServerUnreachable, { kind: 'no_access', cloudWorkspace: true, onRetry: noop }),
    );
    expect(html).toContain('Workspace not found');
    expect(html).toContain('href="/"');
    expect(html).toContain('Your workspaces');
    expect(html).not.toContain('Try again');
  });

  it('uses Cloud-aware wording on failed Cloud boot while keeping self-hosted wording', () => {
    const cloudHtml = renderToStaticMarkup(
      createElement(ServerUnreachable, { kind: 'failed', cloudWorkspace: true, onRetry: noop }),
    );
    expect(cloudHtml).toContain('We couldn’t open this workspace');
    expect(cloudHtml).not.toContain('Its logs say why');

    const selfHostedHtml = renderToStaticMarkup(
      createElement(ServerUnreachable, { kind: 'failed', cloudWorkspace: false, onRetry: noop }),
    );
    expect(selfHostedHtml).toContain('Your Distral server returned an error');
    expect(selfHostedHtml).toContain('Its logs say why');
  });
});

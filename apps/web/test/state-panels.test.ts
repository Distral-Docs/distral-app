import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EmptyWikiPanel, PageProblemPanel, type PageProblem } from '../src/components/StatePanels';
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

  it('gives an empty wiki three ways to start', () => {
    const html = renderToStaticMarkup(
      createElement(EmptyWikiPanel, { onCreate: noop, onImport: noop, onConnect: noop }),
    );
    expect(html).toContain('Your wiki is empty');
    expect(html.match(/<li/g)).toHaveLength(3);
  });

  it('keeps the toast live region mounted when there is no message', () => {
    const html = renderToStaticMarkup(createElement(Toast, { message: null }));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
  });
});

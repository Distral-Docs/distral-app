import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WorkspaceGrant } from '../src/api';
import { WorkspaceAccess } from '../src/components/WorkspaceAccess';
import { accessTo, describeAccess, sameGrants, withAccess, workspaceChoices, workspaceSlug } from '../src/ui/workspace-access';

const grants: WorkspaceGrant[] = [
  { workspace: 'engineering', access: 'write' },
  { workspace: 'handbook', access: 'read' },
];

describe('choosing a member’s workspaces', () => {
  it('says in words what they see', () => {
    expect(describeAccess([], 'editor')).toBe('All workspaces');
    expect(describeAccess(grants, 'editor')).toBe('Engineering, Handbook (read only)');
    // A viewer only reads anyway, so it isn't said of one workspace.
    expect(describeAccess(grants, 'viewer')).toBe('Engineering, Handbook');
  });

  it('changes one workspace and keeps the rest', () => {
    const more = withAccess(grants, 'design', 'read');
    expect(more.map((g) => g.workspace)).toEqual(['design', 'engineering', 'handbook']);
    expect(withAccess(more, 'design', 'none')).toEqual(grants);
    expect(accessTo(withAccess(grants, 'handbook', 'write'), 'handbook')).toBe('write');
    expect(accessTo(grants, 'sales')).toBe('none');
    expect(sameGrants(grants, [...grants].reverse())).toBe(true);
    expect(sameGrants(grants, withAccess(grants, 'handbook', 'write'))).toBe(false);
    expect(sameGrants(grants, [])).toBe(false);
  });

  it('lists the wiki’s workspaces and any this person has that hold no pages', () => {
    expect(workspaceChoices(['sales', 'engineering'], grants)).toEqual(['engineering', 'handbook', 'sales']);
    expect(workspaceSlug('  New Team! ')).toBe('new-team');
    expect(workspaceSlug(' ,: ')).toBeNull();
  });

  it('offers no edit access to a viewer', () => {
    const html = (role: 'editor' | 'viewer') =>
      renderToStaticMarkup(createElement(WorkspaceAccess, { spaces: ['sales'], grants, role, onChange: () => {} }));
    expect(html('editor')).toContain('Can edit');
    expect(html('viewer')).not.toContain('Can edit');
    expect(html('viewer')).toContain('Handbook');
  });
});

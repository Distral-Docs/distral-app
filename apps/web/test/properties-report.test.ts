import { describe, expect, it } from 'vitest';
import type { OntologyQueryRow } from '../src/api';
import { fillTemplate } from '../src/ui/page-templates';
import { propertyColumns, toCsv, toMarkdownTable } from '../src/ui/properties-report';

const row = (title: string, properties: OntologyQueryRow['properties']): OntologyQueryRow => ({
  page_path: 'wiki/eng/a.md',
  page_id: 'dst_a',
  title,
  workspace: 'eng',
  page_type: 'decision',
  status: 'active',
  tags: [],
  properties,
  verification_status: 'verified',
  updated_at: '2027-01-01T00:00:00.000Z',
});

describe('properties report', () => {
  it('shows what the type declares first, then what the pages carry', () => {
    const ontology = { version: 1, enforcement: 'warn', relations: {}, types: { decision: { properties: { owner: {} } } } } as never;
    expect(propertyColumns(ontology, 'decision', [row('A', { zeta: 1, owner: 'x', alpha: 2 })])).toEqual(['owner', 'alpha', 'zeta']);
    expect(propertyColumns(ontology, '', [row('A', { zeta: 1 })])).toEqual(['zeta']);
  });

  it('writes a CSV a spreadsheet opens as text, not as a formula', () => {
    const csv = toCsv([row('=HYPERLINK("http://x")', { cost: -5, tags: ['a', 'b'] })], ['cost', 'tags']);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).toContain(',-5,"a, b"');
  });

  it('writes a Markdown table that links each page', () => {
    expect(toMarkdownTable([row('A', { note: 'x | y' })], ['note']).split('\n')[2]).toBe('| [[wiki/eng/a.md]] | eng | decision | active | verified | x \\| y |');
  });
});

describe('templates from extensions', () => {
  it('fill in the date and leave the title to the title field', () => {
    expect(fillTemplate('# {{title}}\n\nOn {{date}}.\n\n## Timeline\n', new Date(2027, 0, 5))).toBe('On 2027-01-05.\n\n## Timeline\n');
  });
});

import { describe, expect, it } from 'vitest';
import type { ExtensionBlockInfo } from '../src/api';
import { findBlock, parseBlockInfo, parseFrameMessage, workspaceOfPath } from '../src/ui/extension-blocks';

const block = (workspaces: string[]): ExtensionBlockInfo => ({
  info: 'ext:acme.chart/bar',
  extension_id: 'acme.chart',
  extension_name: 'Charts',
  name: 'bar',
  title: 'Bar chart',
  url: 'https://chart.example.com/blocks/bar',
  default_height: 240,
  initial_source: '',
  editable: true,
  workspaces,
});

describe('extension blocks in the web app', () => {
  it('reads ext: fence info strings', () => {
    expect(parseBlockInfo('ext:acme.chart/bar')).toEqual({ extensionId: 'acme.chart', blockName: 'bar' });
    expect(parseBlockInfo('ext:acme.chart/bar title="x"')).toEqual({ extensionId: 'acme.chart', blockName: 'bar' });
    expect(parseBlockInfo('ts')).toBeNull();
    expect(parseBlockInfo('ext:nodot/bar')).toBeNull();
  });

  it('finds a block only when its extension is on and allowed in the workspace', () => {
    expect(findBlock(null, 'ext:acme.chart/bar', 'eng')).toBeNull();
    expect(findBlock([block(['*'])], 'ext:acme.chart/bar', 'eng')?.title).toBe('Bar chart');
    expect(findBlock([block(['eng'])], 'ext:acme.chart/bar', 'eng')).not.toBeNull();
    expect(findBlock([block(['handbook'])], 'ext:acme.chart/bar', 'eng')).toBeNull();
    expect(findBlock([block(['*'])], 'ext:acme.chart/pie', 'eng')).toBeNull();
  });

  it('accepts only the three messages a block may send, within limits', () => {
    expect(parseFrameMessage({ type: 'distral:block:ready' })).toEqual({ type: 'distral:block:ready' });
    expect(parseFrameMessage({ type: 'distral:block:resize', height: 99999 })).toEqual({ type: 'distral:block:resize', height: 4000 });
    expect(parseFrameMessage({ type: 'distral:block:resize', height: 1.5 })).toBeNull();
    expect(parseFrameMessage({ type: 'distral:block:update', source: 'x'.repeat(70 * 1024) })).toBeNull();
    expect(parseFrameMessage({ type: 'distral:block:navigate', url: 'https://evil.example' })).toBeNull();
    expect(parseFrameMessage('distral:block:ready')).toBeNull();
  });

  it('reads the workspace from a page path', () => {
    expect(workspaceOfPath('wiki/eng/a/b.md')).toBe('eng');
    expect(workspaceOfPath(undefined)).toBeUndefined();
  });
});

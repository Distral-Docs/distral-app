import { describe, expect, it } from 'vitest';
import { nextMenuItem } from '../src/ui/menu-keys';
import { renderMarkdownHtml } from '../src/ui/markdown-render';
import { describeTaskChange, setTask, taskItems } from '../src/ui/task-items';

const page = [
  '# Opening',
  '',
  '- [ ] Unlock the pier',
  '  - [x] Check the **ropes**',
  '1. [ ] Call [[ops/harbour|the harbour]]',
  '',
  '```md',
  '- [ ] only an example',
  '```',
  '',
  '> - [X] Quoted',
  '- [ ]',
  '- [] not a task',
  '- plain [ ] text',
].join('\n');

describe('ticking a checkbox while reading', () => {
  it('finds the same checkboxes the page shows, in order', () => {
    expect(taskItems(page).map((t) => [t.checked, t.text])).toEqual([
      [false, 'Unlock the pier'],
      [true, 'Check the **ropes**'],
      [false, 'Call [[ops/harbour|the harbour]]'],
      [true, 'Quoted'],
    ]);
    const shown = renderMarkdownHtml(page).match(/type="checkbox"/g) ?? [];
    expect(shown).toHaveLength(4);
  });

  it('changes one character and nothing else', () => {
    for (let i = 0; i < 4; i += 1) {
      const was = taskItems(page)[i]!.checked;
      const next = setTask(page, i, !was)!;
      expect(next).toHaveLength(page.length);
      expect([...next].filter((ch, at) => ch !== page[at])).toHaveLength(1);
      expect(taskItems(next)[i]!.checked).toBe(!was);
    }
    const windows = page.replace(/\n/g, '\r\n');
    expect(setTask(windows, 0, true)).toBe(windows.replace('- [ ] Unlock', '- [x] Unlock'));
    expect(setTask(page, 9, true)).toBeNull();
  });

  it('keeps text that looks like a replacement pattern', () => {
    expect(setTask('- [ ] Pay $& and $1', 0, true)).toBe('- [x] Pay $& and $1');
  });

  it('describes the change in the item’s own words', () => {
    expect(describeTaskChange('Call [[ops/harbour|the harbour]] **today**', true)).toBe('Checked off “Call the harbour today”');
    expect(describeTaskChange('a'.repeat(200), false)).toHaveLength(92);
  });
});

describe('arrow keys in a menu', () => {
  it('wraps around, and jumps with Home and End', () => {
    expect(nextMenuItem('ArrowDown', 2, 3)).toBe(0);
    expect(nextMenuItem('ArrowUp', 0, 3)).toBe(2);
    expect(nextMenuItem('ArrowUp', -1, 3)).toBe(2);
    expect(nextMenuItem('Home', 2, 3)).toBe(0);
    expect(nextMenuItem('End', 0, 3)).toBe(2);
    expect(nextMenuItem('a', 0, 3)).toBeNull();
    expect(nextMenuItem('ArrowDown', -1, 0)).toBeNull();
  });
});

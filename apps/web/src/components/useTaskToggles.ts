import { useCallback, useRef } from 'react';
import { api, type PageReadResponse } from '../api';
import { describeTaskChange, setTask, taskItems } from '../ui/task-items';

/**
 * Ticking checkboxes while reading. Each tick is one saved change to the page.
 * Ticks made quickly go one after the other, each on top of the last, so none
 * is lost and none collides with the one before it.
 */
export function useTaskToggles({
  page,
  onSaved,
  onFailed,
}: {
  page: PageReadResponse | null;
  /** `markdown` comes with the last tick waiting; showing it earlier would undo the ticks still to save. */
  onSaved: (path: string, revision: string, markdown: string | null) => void;
  onFailed: (path: string, err: unknown) => void;
}): (index: number, checked: boolean) => Promise<boolean> {
  const latest = useRef({ page, onSaved, onFailed });
  latest.current = { page, onSaved, onFailed };
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);
  /** The page as the last tick left it, while there are ticks still to save. */
  const base = useRef<{ path: string; revision: string; markdown: string } | null>(null);

  return useCallback((index, checked) => {
    const opened = latest.current.page;
    if (!opened) return Promise.resolve(false);
    if (waiting.current === 0) {
      base.current = { path: opened.page_path, revision: opened.revision, markdown: opened.content_markdown };
    }
    waiting.current += 1;
    const save = async () => {
      const from = base.current;
      const markdown = from && from.path === opened.page_path ? setTask(from.markdown, index, checked) : null;
      if (!from || markdown === null) return false;
      try {
        const res = await api.updatePage({
          page_path: from.path,
          expected_revision: from.revision,
          content_markdown: markdown,
          change_summary: describeTaskChange(taskItems(from.markdown)[index]!.text, checked),
        });
        base.current = { path: from.path, revision: res.revision, markdown };
        latest.current.onSaved(from.path, res.revision, waiting.current === 1 ? markdown : null);
        return true;
      } catch (err) {
        // The ticks after this one were made on the same page, so they stop here too.
        base.current = null;
        latest.current.onFailed(from.path, err);
        return false;
      }
    };
    const done = queue.current.then(save).finally(() => {
      waiting.current -= 1;
    });
    queue.current = done;
    return done;
  }, []);
}

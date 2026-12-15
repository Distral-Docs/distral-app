/**
 * Client-side refinement for ⌘K search.
 *
 * The server does a broad full-text match (any word, prefix match). The
 * toggles in the palette (Aa, .*, W) then narrow those hits on the client
 * against the title, heading path and matched passage, so the palette
 * behaves like an editor's find box without changing the server API.
 */

export interface SearchToggles {
  caseSensitive: boolean;
  regex: boolean;
  wholeWord: boolean;
}

export interface HitText {
  title: string;
  heading_path: string;
  snippet: string;
}

export type Matcher =
  | { ok: true; active: boolean; test: (text: string) => boolean; pattern: RegExp | null }
  | { ok: false; error: string };

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds the matcher for the current query and toggles.
 * `active` is false when no toggle is on: the server's hits are used as they are.
 */
export function buildMatcher(query: string, toggles: SearchToggles): Matcher {
  const trimmed = query.trim();
  const active = toggles.caseSensitive || toggles.regex || toggles.wholeWord;
  if (!trimmed) {
    return { ok: true, active: false, test: () => true, pattern: null };
  }
  const flags = toggles.caseSensitive ? 'g' : 'gi';

  if (toggles.regex) {
    let source = trimmed;
    if (toggles.wholeWord) source = `\\b(?:${source})\\b`;
    try {
      const pattern = new RegExp(source, flags);
      return {
        ok: true,
        active: true,
        pattern,
        test: (text) => {
          pattern.lastIndex = 0;
          return pattern.test(text);
        },
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid pattern' };
    }
  }

  const terms = trimmed.split(/\s+/).filter(Boolean).map(escapeRegex);
  const wrap = (t: string) => (toggles.wholeWord ? `\\b${t}\\b` : t);
  const termPatterns = terms.map((t) => new RegExp(wrap(t), toggles.caseSensitive ? '' : 'i'));
  const pattern = new RegExp(terms.map(wrap).join('|'), flags);
  return {
    ok: true,
    active,
    pattern,
    // Every word must appear somewhere in the hit.
    test: (text) => termPatterns.every((p) => p.test(text)),
  };
}

export function filterHits<T extends HitText>(hits: T[], matcher: Matcher): T[] {
  if (!matcher.ok) return [];
  if (!matcher.active) return hits;
  return hits.filter((h) => matcher.test(`${h.title}\n${h.heading_path}\n${h.snippet}`));
}

/** Splits text into plain and highlighted parts for the result snippet. */
export function highlightParts(
  text: string,
  query: string,
  toggles: SearchToggles,
): Array<{ text: string; match: boolean }> {
  const trimmed = query.trim();
  if (!trimmed) return [{ text, match: false }];

  let pattern: RegExp;
  if (toggles.regex) {
    const matcher = buildMatcher(trimmed, toggles);
    if (!matcher.ok || !matcher.pattern) return [{ text, match: false }];
    pattern = new RegExp(matcher.pattern.source, matcher.pattern.flags);
  } else {
    const terms = trimmed
      .split(/\s+/)
      .filter((t) => t.length >= 2)
      .map(escapeRegex)
      .map((t) => (toggles.wholeWord ? `\\b${t}\\b` : t));
    if (terms.length === 0) return [{ text, match: false }];
    pattern = new RegExp(terms.join('|'), toggles.caseSensitive ? 'g' : 'gi');
  }

  const parts: Array<{ text: string; match: boolean }> = [];
  let last = 0;
  let guard = 0;
  for (const m of text.matchAll(pattern)) {
    if (guard++ > 200) break;
    const start = m.index ?? 0;
    const value = m[0];
    if (!value) continue; // zero-length regex matches add nothing to highlight
    if (start > last) parts.push({ text: text.slice(last, start), match: false });
    parts.push({ text: value, match: true });
    last = start + value.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), match: false });
  return parts.length > 0 ? parts : [{ text, match: false }];
}

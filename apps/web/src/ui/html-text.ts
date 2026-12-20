/**
 * Small, linear-time helpers for turning already-sanitized HTML back into text, and for the few
 * places the renderer used regular expressions that backtrack on crafted input. They scan the
 * string once, so a page body of any size can't stall the browser.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

/** Reads one `&...;` entity starting at `i`. Returns the text and where it ends, or null. */
function readEntity(html: string, i: number): { text: string; end: number } | null {
  // Look at most 12 characters ahead, so a run of `&` with no `;` stays linear.
  let semi = -1;
  for (let j = i + 1; j < html.length && j <= i + 12; j += 1) {
    if (html[j] === ';') {
      semi = j;
      break;
    }
  }
  if (semi < 0) return null;
  const name = html.slice(i + 1, semi);
  if (name[0] === '#') {
    const hex = name[1] === 'x' || name[1] === 'X';
    const digits = name.slice(hex ? 2 : 1);
    if (!digits || !(hex ? /^[0-9a-f]+$/i : /^[0-9]+$/).test(digits)) return null;
    const code = Number.parseInt(digits, hex ? 16 : 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
    return { text: String.fromCodePoint(code), end: semi + 1 };
  }
  const text = NAMED_ENTITIES[name];
  return text === undefined ? null : { text, end: semi + 1 };
}

/**
 * The text of an HTML fragment: tags dropped, entities decoded once. Everything from a `<` to the
 * next `>` is dropped, and a `<` with no `>` after it drops the rest, so the result never holds a
 * `<` that came from markup. Entities are decoded in the same pass, so `&amp;lt;` becomes `&lt;`
 * and never `<`. Meant for text and attributes the caller escapes again, such as a heading's
 * accessible label.
 */
export function htmlToPlainText(html: string): string {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const ch = html[i]!;
    if (ch === '<') {
      const close = html.indexOf('>', i + 1);
      if (close < 0) break;
      i = close + 1;
      continue;
    }
    if (ch === '&') {
      const entity = readEntity(html, i);
      if (entity) {
        out += entity.text;
        i = entity.end;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Removes every leading and trailing `char`. Same as `s.replace(/^c+|c+$/g, '')`, in one pass. */
export function trimChar(input: string, char: string): string {
  let start = 0;
  let end = input.length;
  while (start < end && input[start] === char) start += 1;
  while (end > start && input[end - 1] === char) end -= 1;
  return input.slice(start, end);
}

/**
 * DOMPurify settings for a Mermaid diagram's SVG before it goes into the page. Mermaid already
 * runs with `securityLevel: 'strict'`; this second pass makes the page safe even if a Mermaid
 * release gets that wrong. It keeps what diagrams use: SVG shapes, filters, `<style>`, markers and
 * HTML labels inside `<foreignObject>`. Scripts, frames, event handlers and `javascript:` links go
 * (DOMPurify drops handlers and unsafe URLs on its own).
 */
export function diagramSvgPurifyConfig(): {
  USE_PROFILES: { svg: boolean; svgFilters: boolean; html: boolean };
  ADD_TAGS: string[];
  HTML_INTEGRATION_POINTS: Record<string, boolean>;
  FORBID_TAGS: string[];
} {
  return {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ADD_TAGS: ['foreignObject'],
    // Keep HTML node/edge labels inside Mermaid's SVG <foreignObject> elements.
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed'],
  };
}

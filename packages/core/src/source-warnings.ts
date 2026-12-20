import type { SourceRef } from '@distral/shared';

const NON_ISSUE_PREFIXES = new Set([
  'UTF',
  'ISO',
  'SHA',
  'AES',
  'RSA',
  'HMAC',
  'TLS',
  'SSL',
  'HTTP',
  'HTTPS',
  'RFC',
  'CVE',
  'CWE',
  'EC',
  'ECDSA',
  'ED',
  'PKCS',
  'BCP',
  'FIPS',
  'SOC',
  'IEEE',
  'ANSI',
  'ASCII',
  'BASE',
  'ES',
  'ECMA',
  'WCAG',
  'HIPAA',
  'GDPR',
  'NIST',
  'OWASP',
  'CORS',
  'OIDC',
  'SAML',
  'JWT',
  'JWK',
  'JWS',
  'JWE',
  'PBKDF',
  'HKDF',
  'DNS',
  'TCP',
  'UDP',
  'IP',
  'IPV',
  'SSH',
  'GPG',
  'PGP',
  'ARM',
  'AMD',
  'SSE',
  'AVX',
  'DDR',
  'USB',
  'PCI',
  'SATA',
  'NVME',
  'RAID',
  'VLAN',
  'CIDR',
  'BGP',
  'OSPF',
  'GRPC',
  'SQL',
  'JSON',
  'YAML',
  'TOML',
  'HTML',
  'CSS',
  'XML',
  'SVG',
  'PNG',
  'JPEG',
  'WEBP',
  'AVIF',
  'MP',
  'VP',
  'AV',
  'GPT',
  'LLM',
  'VRAM',
  'CUDA',
  'ROCM',
  'MD',
]);

const FENCED_CODE_BLOCK_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
const TRACKER_URL_RE =
  /https?:\/\/(?:github\.com|gitlab\.com)\/[\w.-]+\/[\w.-]+\/(?:pull|issues|merge_requests|commit)\/[a-zA-Z0-9]+/g;
const ISSUE_KEY_RE = /\b([A-Z]{2,10}-\d{1,6})\b/g;
const EXPLICIT_HASH_REF_RE = /\b(?:PR|MR|issue)\s*#([1-9]\d{0,5})\b/gi;
const STANDALONE_HASH_REF_RE = /(?:^|[\s([,;:])#([1-9]\d{0,5})(?=$|[\s.,;:)\]])/gm;

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(FENCED_CODE_BLOCK_RE, '');
}

/**
 * Finds inline issue IDs, PR/MR numbers, and tracker URLs cited in Markdown prose.
 * Fenced code blocks, common technical identifiers (UTF-8, SHA-256, RFC-8414, ...),
 * Markdown headings, and HTML numeric entities are ignored.
 */
export function detectInlineCitations(markdown: string): string[] {
  const prose = stripFencedCodeBlocks(markdown);
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (ref: string): void => {
    if (!seen.has(ref)) {
      seen.add(ref);
      found.push(ref);
    }
  };

  for (const m of prose.matchAll(TRACKER_URL_RE)) {
    add(m[0]);
  }
  for (const m of prose.matchAll(ISSUE_KEY_RE)) {
    const ref = m[1]!;
    const prefix = ref.slice(0, ref.indexOf('-'));
    if (!NON_ISSUE_PREFIXES.has(prefix)) {
      add(ref);
    }
  }
  for (const m of prose.matchAll(EXPLICIT_HASH_REF_RE)) {
    add(`#${m[1]!}`);
  }
  for (const m of prose.matchAll(STANDALONE_HASH_REF_RE)) {
    add(`#${m[1]!}`);
  }

  return found;
}

/**
 * Emits a non-blocking warning when `content_markdown` cites issues, PRs, commits,
 * or tracker URLs while the structured `sources` list is empty.
 */
export function checkUncapturedSourcesWarning(
  markdown: string,
  sources: readonly SourceRef[],
): string[] {
  if (sources.length > 0) return [];
  const cited = detectInlineCitations(markdown);
  if (cited.length === 0) return [];

  const sample = cited.slice(0, 5);
  const extra = cited.length > 5 ? ` (and ${cited.length - 5} more)` : '';
  return [
    `content_markdown appears to cite ${sample.join(', ')}${extra} while sources is empty. Pass cited issues, PRs, commits, or URLs in the structured \`sources\` field on create_page/update_page.`,
  ];
}

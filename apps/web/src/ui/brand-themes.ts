import type { ClientId } from './connect-clients';

export type GitProviderId = 'github' | 'gitlab' | 'jenkins';

export interface BrandTheme {
  /** AA-contrast brand hex for light surfaces. */
  color: string;
  /** AA-contrast brand hex for dark surfaces. */
  darkColor: string;
  /** True when the underlying SVG asset is monochrome black and should invert in dark mode. */
  monochrome?: boolean;
}

export const CLIENT_BRAND_THEMES: Record<ClientId, BrandTheme> = {
  'claude-code': { color: '#C45A38', darkColor: '#F09474' },
  claude: { color: '#C45A38', darkColor: '#F09474' },
  cursor: { color: '#18181B', darkColor: '#E4E4E7', monochrome: true },
  vscode: { color: '#0066B8', darkColor: '#38A3F1' },
  chatgpt: { color: '#0D8A6B', darkColor: '#34D399', monochrome: true },
  codex: { color: '#4338CA', darkColor: '#818CF8' },
  antigravity: { color: '#1D6FE2', darkColor: '#60A5FA' },
  'gemini-cli': { color: '#2563EB', darkColor: '#60A5FA' },
  gemini: { color: '#2563EB', darkColor: '#60A5FA' },
  opencode: { color: '#334155', darkColor: '#CBD5E1', monochrome: true },
  jetbrains: { color: '#D91E48', darkColor: '#FF5C7C' },
  windsurf: { color: '#078F80', darkColor: '#2DD4BF' },
  warp: { color: '#0284C7', darkColor: '#38BDF8' },
  'microsoft-copilot': { color: '#1D4ED8', darkColor: '#60A5FA' },
  perplexity: { color: '#176A76', darkColor: '#38BDF8' },
  grok: { color: '#18181B', darkColor: '#E4E4E7', monochrome: true },
  deepseek: { color: '#3B55E6', darkColor: '#7C93FF' },
  'meta-ai': { color: '#0068CC', darkColor: '#38A3FF' },
};

export const GIT_PROVIDER_THEMES: Record<GitProviderId, BrandTheme> = {
  github: { color: '#24292F', darkColor: '#E6EDF3', monochrome: true },
  gitlab: { color: '#D9531E', darkColor: '#FB923C' },
  jenkins: { color: '#B91C1C', darkColor: '#F87171' },
};

export type KnownExtensionBrand =
  | 'linear'
  | 'openapi'
  | 'github'
  | 'gitlab'
  | 'jenkins'
  | 'jira'
  | 'notion'
  | 'confluence'
  | 'datadog'
  | 'pagerduty'
  | 'bitbucket'
  | 'circleci';

export const EXTENSION_BRAND_THEMES: Record<KnownExtensionBrand, BrandTheme> = {
  linear: { color: '#4B55C4', darkColor: '#919BFF' },
  openapi: { color: '#5A8F00', darkColor: '#A3E635' },
  github: { color: '#24292F', darkColor: '#E6EDF3', monochrome: true },
  gitlab: { color: '#D9531E', darkColor: '#FB923C' },
  jenkins: { color: '#B91C1C', darkColor: '#F87171' },
  jira: { color: '#0052CC', darkColor: '#4C9AFF' },
  notion: { color: '#18181B', darkColor: '#E4E4E7', monochrome: true },
  confluence: { color: '#0052CC', darkColor: '#4C9AFF' },
  datadog: { color: '#632CA6', darkColor: '#B589F5' },
  pagerduty: { color: '#047A38', darkColor: '#34D399' },
  bitbucket: { color: '#0052CC', darkColor: '#4C9AFF' },
  circleci: { color: '#222222', darkColor: '#E4E4E7', monochrome: true },
};

const EXTENSION_FALLBACK_PALETTE: readonly BrandTheme[] = [
  { color: '#5B33D1', darkColor: '#A68DFF' }, // violet
  { color: '#1D4ED8', darkColor: '#60A5FA' }, // blue
  { color: '#047857', darkColor: '#34D399' }, // emerald
  { color: '#B45309', darkColor: '#FBBF24' }, // amber
  { color: '#BE123C', darkColor: '#FB7185' }, // rose
  { color: '#0F766E', darkColor: '#2DD4BF' }, // teal
];

const EXTENSION_BRAND_PATTERNS: ReadonlyArray<{ brand: KnownExtensionBrand; pattern: RegExp }> = [
  { brand: 'linear', pattern: /\blinear\b/ },
  { brand: 'openapi', pattern: /\b(openapi|swagger)\b/ },
  { brand: 'github', pattern: /\bgithub\b/ },
  { brand: 'gitlab', pattern: /\bgitlab\b/ },
  { brand: 'jenkins', pattern: /\bjenkins\b/ },
  { brand: 'jira', pattern: /\bjira\b/ },
  { brand: 'notion', pattern: /\bnotion\b/ },
  { brand: 'confluence', pattern: /\bconfluence\b/ },
  { brand: 'datadog', pattern: /\bdatadog\b/ },
  { brand: 'pagerduty', pattern: /\bpagerduty\b/ },
  { brand: 'bitbucket', pattern: /\bbitbucket\b/ },
  { brand: 'circleci', pattern: /\bcircleci\b/ },
];

export function brandStyle(theme: BrandTheme): Record<string, string> {
  return {
    '--brand-color': theme.color,
    '--brand-color-dark': theme.darkColor,
  };
}

export function matchExtensionBrand(input: {
  id: string;
  name: string;
  homepage?: string | null;
}): KnownExtensionBrand | null {
  const haystack = `${input.id} ${input.name} ${input.homepage ?? ''}`
    .toLowerCase()
    .replace(/[._/-]+/g, ' ');
  for (const { brand, pattern } of EXTENSION_BRAND_PATTERNS) {
    if (pattern.test(haystack)) return brand;
  }
  return null;
}

export function extensionInitials(name: string): string {
  const words = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (words.length === 0) return 'EX';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase();
}

export function fallbackExtensionTheme(key: string): BrandTheme {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return EXTENSION_FALLBACK_PALETTE[hash % EXTENSION_FALLBACK_PALETTE.length]!;
}

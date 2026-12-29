import type { CSSProperties } from 'react';
import {
  siBitbucket,
  siCircleci,
  siConfluence,
  siCursor,
  siDatadog,
  siGithub,
  siGitlab,
  siJenkins,
  siJetbrains,
  siJira,
  siLinear,
  siNotion,
  siOpencode,
  siPagerduty,
  siSwagger,
  siWarp,
  siWindsurf,
  type SimpleIcon,
} from 'simple-icons';
import antigravitySvg from '@lobehub/icons-static-svg/icons/antigravity-color.svg';
import claudeSvg from '@lobehub/icons-static-svg/icons/claude-color.svg';
import claudeCodeSvg from '@lobehub/icons-static-svg/icons/claudecode-color.svg';
import codexSvg from '@lobehub/icons-static-svg/icons/codex-color.svg';
import copilotSvg from '@lobehub/icons-static-svg/icons/copilot-color.svg';
import deepseekSvg from '@lobehub/icons-static-svg/icons/deepseek-color.svg';
import geminiSvg from '@lobehub/icons-static-svg/icons/gemini-color.svg';
import geminiCliSvg from '@lobehub/icons-static-svg/icons/geminicli-color.svg';
import grokSvg from '@lobehub/icons-static-svg/icons/grok.svg';
import metaAiSvg from '@lobehub/icons-static-svg/icons/metaai-color.svg';
import openaiSvg from '@lobehub/icons-static-svg/icons/openai.svg';
import perplexitySvg from '@lobehub/icons-static-svg/icons/perplexity-color.svg';
import type { ClientId } from '../ui/connect-clients';
import {
  CLIENT_BRAND_THEMES,
  EXTENSION_BRAND_THEMES,
  GIT_PROVIDER_THEMES,
  brandStyle,
  extensionInitials,
  fallbackExtensionTheme,
  matchExtensionBrand,
  type GitProviderId,
  type KnownExtensionBrand,
} from '../ui/brand-themes';

type BadgeSize = 'sm' | 'md';

const LOBE_CLIENT_SVGS: Partial<Record<ClientId, string>> = {
  'claude-code': claudeCodeSvg,
  claude: claudeSvg,
  codex: codexSvg,
  antigravity: antigravitySvg,
  'gemini-cli': geminiCliSvg,
  gemini: geminiSvg,
  'microsoft-copilot': copilotSvg,
  perplexity: perplexitySvg,
  deepseek: deepseekSvg,
  'meta-ai': metaAiSvg,
  chatgpt: openaiSvg,
  grok: grokSvg,
};

const SIMPLE_CLIENT_ICONS: Partial<Record<ClientId, SimpleIcon>> = {
  cursor: siCursor,
  opencode: siOpencode,
  jetbrains: siJetbrains,
  windsurf: siWindsurf,
  warp: siWarp,
};

const SIMPLE_GIT_ICONS: Record<GitProviderId, SimpleIcon> = {
  github: siGithub,
  gitlab: siGitlab,
  jenkins: siJenkins,
};

const SIMPLE_EXTENSION_ICONS: Record<KnownExtensionBrand, SimpleIcon> = {
  linear: siLinear,
  openapi: siSwagger,
  github: siGithub,
  gitlab: siGitlab,
  jenkins: siJenkins,
  jira: siJira,
  notion: siNotion,
  confluence: siConfluence,
  datadog: siDatadog,
  pagerduty: siPagerduty,
  bitbucket: siBitbucket,
  circleci: siCircleci,
};

function SimpleIconGlyph({ icon, className }: { icon: SimpleIcon; className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d={icon.path} />
    </svg>
  );
}

/** Crisp 3-path VS Code ribbon (not shipped in simple-icons v16 or @lobehub/icons-static-svg). */
function VsCodeGlyph({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M2.3 8.9l1.9-1.5 13.4 9.9-.4 4.3L2.3 8.9z" fill="#0065A9" />
      <path d="M2.3 15.1l1.9 1.5 13.4-9.9-.4-4.3L2.3 15.1z" fill="#007ACC" />
      <path d="M17.2 2.4l4.4 2.1c.3.2.4.5.4.8v13.4c0 .3-.1.6-.4.8l-4.4 2.1V2.4z" fill="#1F9CF0" />
    </svg>
  );
}

const SIZE_CLASSES: Record<BadgeSize, { box: string; icon: string }> = {
  sm: { box: 'w-4 h-4', icon: 'w-4 h-4' },
  md: { box: 'w-6 h-6', icon: 'w-5 h-5' },
};

export function ClientBrandBadge({
  clientId,
  size = 'md',
}: {
  clientId: ClientId;
  size?: BadgeSize;
}) {
  const theme = CLIENT_BRAND_THEMES[clientId];
  const dims = SIZE_CLASSES[size];
  const lobeUrl = LOBE_CLIENT_SVGS[clientId];
  const simpleIcon = SIMPLE_CLIENT_ICONS[clientId];

  return (
    <span
      style={brandStyle(theme) as CSSProperties}
      className={`brand-icon ${dims.box} inline-flex items-center justify-center shrink-0`}
      aria-hidden="true"
    >
      {lobeUrl ? (
        <img
          src={lobeUrl}
          alt=""
          draggable={false}
          className={`${dims.icon} object-contain${theme.monochrome ? ' brand-mono-img' : ''}`}
        />
      ) : clientId === 'vscode' ? (
        <VsCodeGlyph className={dims.icon} />
      ) : simpleIcon ? (
        <SimpleIconGlyph icon={simpleIcon} className={dims.icon} />
      ) : null}
    </span>
  );
}

export function GitProviderBadge({
  provider,
  size = 'md',
}: {
  provider: GitProviderId;
  size?: BadgeSize;
}) {
  const theme = GIT_PROVIDER_THEMES[provider];
  const dims = SIZE_CLASSES[size];

  return (
    <span
      style={brandStyle(theme) as CSSProperties}
      className={`brand-icon ${dims.box} inline-flex items-center justify-center shrink-0`}
      aria-hidden="true"
    >
      <SimpleIconGlyph icon={SIMPLE_GIT_ICONS[provider]} className={dims.icon} />
    </span>
  );
}

export function ExtensionBrandBadge({
  id,
  name,
  homepage,
}: {
  id: string;
  name: string;
  homepage?: string | null;
}) {
  const brand = matchExtensionBrand({ id, name, homepage });
  const theme = brand ? EXTENSION_BRAND_THEMES[brand] : fallbackExtensionTheme(id);

  if (!brand) {
    return (
      <span
        style={brandStyle(theme) as CSSProperties}
        className="brand-monogram w-7 h-7 mt-0.5 rounded-full inline-flex items-center justify-center shrink-0"
        aria-hidden="true"
      >
        <span className="text-2xs font-bold tracking-tight select-none">{extensionInitials(name)}</span>
      </span>
    );
  }

  return (
    <span
      style={brandStyle(theme) as CSSProperties}
      className="brand-icon w-7 h-7 mt-0.5 inline-flex items-center justify-center shrink-0"
      aria-hidden="true"
    >
      <SimpleIconGlyph icon={SIMPLE_EXTENSION_ICONS[brand]} className="w-6 h-6" />
    </span>
  );
}

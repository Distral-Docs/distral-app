import type { ScenarioResult } from './checks.js';

const cell = (text: string) => text.replace(/[\\|]/g, '\\$&');

export interface CompanyResult {
  company: string;
  results: ScenarioResult[];
  /** Markdown the company adds below its table. */
  notes: string;
}

export function renderReport(companies: CompanyResult[], seed: number): string {
  return `## Simulated work\n\nSeed ${seed}.\n\n${companies.map(renderCompany).join('\n')}`;
}

function renderCompany({ company, results, notes }: CompanyResult): string {
  const lines = [`### ${company}`, '', '| Scenario | Held | Time |', '| --- | --- | --- |'];
  for (const r of results) {
    const held = r.checks.filter((c) => c.ok).length;
    lines.push(`| ${r.stopped || held < r.checks.length ? '❌' : '✅'} ${cell(r.title)} | ${held}/${r.checks.length}${r.stopped ? ', stopped early' : ''} | ${(r.ms / 1000).toFixed(1)} s |`);
  }
  for (const r of results) {
    const failed = r.checks.filter((c) => !c.ok);
    if (failed.length === 0 && !r.stopped) continue;
    lines.push('', `#### ${r.title}`, '');
    for (const c of failed) lines.push(`- **${c.claim}**${c.detail ? `\n  \`\`\`text\n  ${c.detail.replace(/\n/g, '\n  ')}\n  \`\`\`` : ''}`);
    if (r.stopped) lines.push(`- **The scenario stopped early**\n  \`\`\`text\n  ${r.stopped.replace(/\n/g, '\n  ')}\n  \`\`\``);
  }
  if (notes) lines.push('', notes);
  return `${lines.join('\n')}\n`;
}

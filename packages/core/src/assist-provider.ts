import { trimCharEnd, validateHumanLocksPreserved, type LlmAssistProviderName, type ProviderMetadata } from '@distral/shared';

export interface LlmAssistConfig {
  enabled: boolean;
  provider: LlmAssistProviderName;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  maxInputChars: number;
}

export interface LlmAssistSuggestion {
  proposed_markdown: string;
  summary: string;
  derived_mermaid_diagram?: string;
  provider_metadata: ProviderMetadata;
}

export interface LlmDocUpdateDraft {
  needs_update: boolean;
  proposed_markdown?: string;
  summary: string;
  lock_violation?: boolean;
  provider_metadata: ProviderMetadata;
}

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const m = trimmed.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i);
  return m ? m[1]!.trim() : trimmed;
}

/**
 * Optional LLM assist. When an operator turns it on (LLM_ASSIST_* settings), the text of the page
 * being drafted is sent to the one provider they configured, and nowhere else: that outbound
 * request carrying page content is the feature, not a leak. It is off by default, the input is
 * cut to `maxInputChars`, and `getDataFlowDisclosure()` tells every client where the text goes.
 */
export class LlmAssistProvider {
  readonly config: LlmAssistConfig;

  constructor(config?: Partial<LlmAssistConfig>) {
    this.config = {
      enabled: config?.enabled ?? false,
      provider: config?.provider ?? 'none',
      model: config?.model,
      baseUrl: config?.baseUrl,
      apiKey: config?.apiKey,
      maxInputChars: config?.maxInputChars ?? 24_000,
    };
  }

  isEnabled(): boolean {
    return this.config.enabled && this.config.provider !== 'none' && Boolean(this.config.model);
  }

  getDataFlowDisclosure(): string {
    if (!this.isEnabled()) {
      return 'local:deterministic_no_llm';
    }
    if (this.config.provider === 'ollama') {
      return `local:ollama@${this.config.baseUrl ?? 'http://127.0.0.1:11434'} (${this.config.model})`;
    }
    return `external:${this.config.provider}:${this.config.model}`;
  }

  getMetadata(): ProviderMetadata {
    if (!this.isEnabled()) {
      return {
        mode: 'deterministic',
        provider: 'none',
        data_flow_disclosure: 'local:deterministic_no_llm',
      };
    }
    return {
      mode: 'llm_assisted',
      provider: this.config.provider,
      model: this.config.model,
      data_flow_disclosure: this.getDataFlowDisclosure(),
    };
  }

  /**
   * Generates a proposed reconciliation (and optional reviewable Mermaid diagram) without touching Git.
   */
  async suggestReconciliation(params: {
    pagePath: string;
    currentMarkdown: string;
    incomingMarkdown: string;
    baseMarkdown?: string;
    includeMermaidSuggestion?: boolean;
  }): Promise<LlmAssistSuggestion> {
    if (!this.isEnabled()) {
      throw new Error(
        'Server-side LLM assistance is disabled. Configure LLM_ASSIST_ENABLED=true, LLM_ASSIST_PROVIDER, and LLM_ASSIST_MODEL.',
      );
    }

    const cap = Math.max(2000, this.config.maxInputChars);
    const clip = (s: string, limit: number) =>
      s.length > limit ? `${s.slice(0, limit)}\n...[truncated to ${limit} chars]` : s;

    const perSectionCap = Math.floor(cap / 3);
    const prompt = [
      `You are assisting with a non-destructive Markdown documentation merge for "${params.pagePath}".`,
      'Rules:',
      '- Preserve all <!-- human:lock --> ... <!-- /human:lock --> blocks verbatim.',
      '- Preserve both current and incoming decisions accurately; never invent facts.',
      '- Return STRICT JSON with keys: "proposed_markdown" (string), "summary" (string), and optionally "derived_mermaid_diagram" (string or null).',
      params.includeMermaidSuggestion
        ? '- If system flows or components are described, include a concise Mermaid flowchart/sequence diagram in "derived_mermaid_diagram" (without surrounding ``` fences).'
        : '- Set "derived_mermaid_diagram" to null.',
      '',
      params.baseMarkdown ? `=== BASE REVISION ===\n${clip(params.baseMarkdown, perSectionCap)}\n` : '',
      `=== CURRENT REVISION ===\n${clip(params.currentMarkdown, perSectionCap)}`,
      '',
      `=== INCOMING CHANGE ===\n${clip(params.incomingMarkdown, perSectionCap)}`,
    ]
      .filter(Boolean)
      .join('\n');

    const rawText = await this.callProvider(prompt);
    let parsed: {
      proposed_markdown?: string;
      summary?: string;
      derived_mermaid_diagram?: string | null;
    } = {};

    try {
      parsed = JSON.parse(stripJsonFences(rawText)) as typeof parsed;
    } catch {
      parsed = {
        proposed_markdown: rawText.trim(),
        summary: 'LLM-assisted merge proposal',
        derived_mermaid_diagram: null,
      };
    }

    return {
      proposed_markdown: parsed.proposed_markdown?.trim() || params.incomingMarkdown,
      summary: parsed.summary?.trim() || 'LLM-assisted merge proposal',
      ...(parsed.derived_mermaid_diagram
        ? { derived_mermaid_diagram: parsed.derived_mermaid_diagram.trim() }
        : {}),
      provider_metadata: this.getMetadata(),
    };
  }

  /**
   * Drafts a reviewable Markdown documentation update from repository/config diffs without
   * touching Git. Preserves locked blocks strictly; if the model alters any locked block, the
   * draft is rejected so callers can fall back cleanly to deterministic notification.
   */
  async draftDocUpdateFromDiff(params: {
    pagePath: string;
    pageTitle: string;
    currentMarkdown: string;
    repo: string;
    refLabel: string;
    commitTitle?: string;
    changedFiles: Array<{ path: string; status?: string; patch?: string }>;
    ontologyContext?: {
      pageType: string;
      properties?: Record<string, unknown>;
      relations?: Array<{ rel: string; to: string }>;
      requiredSections?: string[];
      viaOntologyRelation?: { relation: string; viaPage: string };
      detectedConflicts?: string[];
    };
  }): Promise<LlmDocUpdateDraft> {
    if (!this.isEnabled()) {
      throw new Error(
        'Server-side LLM assistance is disabled. Configure LLM_ASSIST_ENABLED=true, LLM_ASSIST_PROVIDER, and LLM_ASSIST_MODEL.',
      );
    }

    const cap = Math.max(2000, this.config.maxInputChars);
    const clip = (s: string, limit: number) =>
      s.length > limit ? `${s.slice(0, limit)}\n...[truncated to ${limit} chars]` : s;

    const docLimit = Math.floor(cap * 0.55);
    const diffLimit = Math.floor(cap * 0.4);
    const diffText = params.changedFiles
      .map((f) => {
        const header = `File: ${f.path}${f.status ? ` (${f.status})` : ''}`;
        return f.patch ? `${header}\n${f.patch}` : header;
      })
      .join('\n\n');

    const ont = params.ontologyContext;
    const ontologyLines: string[] = [];
    if (ont) {
      ontologyLines.push(`=== ONTOLOGY CONTEXT ===`);
      ontologyLines.push(`Page type: ${ont.pageType}`);
      if (ont.properties && Object.keys(ont.properties).length > 0) {
        ontologyLines.push(`Properties: ${JSON.stringify(ont.properties)}`);
      }
      if (ont.relations && ont.relations.length > 0) {
        ontologyLines.push(`Relations: ${ont.relations.map((r) => `${r.rel} -> ${r.to}`).join(', ')}`);
      }
      if (ont.requiredSections && ont.requiredSections.length > 0) {
        ontologyLines.push(`Required headings (MUST be preserved): ${ont.requiredSections.join(', ')}`);
      }
      if (ont.viaOntologyRelation) {
        ontologyLines.push(
          `Impact source: indirectly affected via "${ont.viaOntologyRelation.relation}" -> "${ont.viaOntologyRelation.viaPage}". Update ONLY references or dependencies impacted by that upstream change.`,
        );
      }
      if (ont.detectedConflicts && ont.detectedConflicts.length > 0) {
        ontologyLines.push(`Detected reconciliation conflicts (reconcile explicitly):`);
        for (const conflict of ont.detectedConflicts) {
          ontologyLines.push(`- ${conflict}`);
        }
      }
    }

    const prompt = [
      `You are updating a Distral Docs Markdown page ("${params.pageTitle}" at "${params.pagePath}") in response to a change (${params.refLabel} in ${params.repo}).`,
      params.commitTitle ? `Change title: ${params.commitTitle}` : '',
      'Rules:',
      '- Update ONLY sections factually affected by the provided repository/config changes. Never invent facts not present in the diff or existing document.',
      '- If the diff does not require any documentation change, set "needs_update" to false.',
      '- Preserve every <!-- distral:lock --> ... <!-- /distral:lock --> and <!-- human:lock --> ... <!-- /human:lock --> block verbatim.',
      '- Return STRICT JSON with keys: "needs_update" (boolean), "proposed_markdown" (string), and "summary" (string).',
      ontologyLines.length > 0 ? `\n${ontologyLines.join('\n')}` : '',
      '',
      `=== CURRENT DOCUMENT ===\n${clip(params.currentMarkdown, docLimit)}`,
      '',
      `=== CHANGED FILES & DIFFS ===\n${clip(diffText, diffLimit)}`,
    ]
      .filter(Boolean)
      .join('\n');

    const rawText = await this.callProvider(prompt);
    const provider_metadata = this.getMetadata();
    let parsed: {
      needs_update?: boolean;
      proposed_markdown?: string;
      summary?: string;
    };
    try {
      parsed = JSON.parse(stripJsonFences(rawText)) as typeof parsed;
    } catch {
      return {
        needs_update: false,
        summary: 'No documentation update required',
        provider_metadata,
      };
    }

    const summary =
      typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : 'No documentation update required';

    if (parsed.needs_update === false || typeof parsed.proposed_markdown !== 'string') {
      return { needs_update: false, summary, provider_metadata };
    }

    const proposedMarkdown = parsed.proposed_markdown.trim();
    if (!proposedMarkdown || proposedMarkdown === params.currentMarkdown.trim()) {
      return { needs_update: false, summary, provider_metadata };
    }

    const lockCheck = validateHumanLocksPreserved(params.currentMarkdown, proposedMarkdown);
    if (!lockCheck.valid) {
      return {
        needs_update: false,
        lock_violation: true,
        summary: 'LLM draft modified a locked block; falling back to deterministic sync',
        provider_metadata,
      };
    }

    return {
      needs_update: true,
      proposed_markdown: proposedMarkdown,
      summary: summary === 'No documentation update required' ? `Updated ${params.pagePath} from ${params.refLabel}` : summary,
      provider_metadata,
    };
  }

  private async callProvider(prompt: string): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);

    try {
      if (this.config.provider === 'ollama') {
        const base = trimCharEnd(this.config.baseUrl ?? 'http://127.0.0.1:11434', '/');
        const res = await fetch(`${base}/api/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            model: this.config.model,
            stream: false,
            format: 'json',
            messages: [{ role: 'user', content: prompt }],
          }),
        });
        if (!res.ok) {
          throw new Error(`Ollama assist request failed (${res.status}): ${await res.text()}`);
        }
        const json = (await res.json()) as { message?: { content?: string } };
        return json.message?.content ?? '';
      }

      if (this.config.provider === 'openai_compatible') {
        const base = trimCharEnd(this.config.baseUrl ?? 'https://api.openai.com/v1', '/');
        const res = await fetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
          },
          signal: controller.signal,
          body: JSON.stringify({
            model: this.config.model,
            temperature: 0.1,
            messages: [{ role: 'user', content: prompt }],
          }),
        });
        if (!res.ok) {
          throw new Error(
            `OpenAI-compatible assist request failed (${res.status}): ${await res.text()}`,
          );
        }
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        return json.choices?.[0]?.message?.content ?? '';
      }

      if (this.config.provider === 'anthropic') {
        const base = trimCharEnd(this.config.baseUrl ?? 'https://api.anthropic.com', '/');
        const res = await fetch(`${base}/v1/messages`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': this.config.apiKey ?? '',
            'anthropic-version': '2023-06-01',
          },
          signal: controller.signal,
          body: JSON.stringify({
            model: this.config.model,
            max_tokens: 4096,
            messages: [{ role: 'user', content: prompt }],
          }),
        });
        if (!res.ok) {
          throw new Error(`Anthropic assist request failed (${res.status}): ${await res.text()}`);
        }
        const json = (await res.json()) as {
          content?: Array<{ type?: string; text?: string }>;
        };
        return json.content?.find((c) => c.type === 'text')?.text ?? '';
      }

      if (this.config.provider === 'gemini') {
        const base = trimCharEnd(this.config.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta', '/');
        const res = await fetch(
          `${base}/models/${encodeURIComponent(this.config.model!)}:generateContent?key=${encodeURIComponent(this.config.apiKey ?? '')}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json' },
            }),
          },
        );
        if (!res.ok) {
          throw new Error(`Gemini assist request failed (${res.status}): ${await res.text()}`);
        }
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        return json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      }

      throw new Error(`Unsupported LLM assist provider: ${this.config.provider}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

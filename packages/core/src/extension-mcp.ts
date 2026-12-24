import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  EXTENSION_API_VERSION,
  ToolCallResponseSchema,
  namespacedToolName,
  type AuthPrincipal,
  type McpToolContribution,
  type PromptContribution,
  type ToolCallRequest,
  type ToolCallResponse,
} from '@distral/shared';
import { ExtensionCallError, type ExtensionCaller } from './extension-caller.js';
import type { ActiveExtension, ExtensionRegistry } from './extension-registry.js';

/**
 * The MCP side of extensions: which extension tools and prompts a caller sees,
 * and how a tool call reaches the extension's service.
 *
 * A caller sees an extension's tools and prompts when the extension is on for
 * a workspace the caller can read (or for every workspace). Tools that aren't
 * read-only also need the caller's write scope, since an assistant can't tell
 * what a remote tool will change.
 */

export interface ExtensionToolEntry {
  extension: ActiveExtension;
  tool: McpToolContribution;
  /** The name MCP clients see: `<extension>__<tool>`. */
  name: string;
}

export interface ExtensionPromptEntry {
  extension: ActiveExtension;
  prompt: PromptContribution;
  name: string;
}

function canSee(principal: AuthPrincipal, ext: ActiveExtension): boolean {
  if (ext.workspaces.includes('*')) return true;
  if (principal.workspaces.includes('*')) return true;
  return ext.workspaces.some((w) => principal.workspaces.includes(w));
}

/** The workspace a call is about: the extension's one workspace, or `*` when it covers several. */
export function callWorkspace(ext: ActiveExtension): string {
  return ext.workspaces.length === 1 ? ext.workspaces[0]! : '*';
}

export function listExtensionTools(registry: ExtensionRegistry, principal: AuthPrincipal): ExtensionToolEntry[] {
  const out: ExtensionToolEntry[] = [];
  const canWrite = principal.scopes.includes('knowledge:write');
  for (const ext of registry.active()) {
    if (!ext.manifest.runtime || !canSee(principal, ext)) continue;
    for (const tool of ext.manifest.contributes.mcp_tools) {
      if (!tool.annotations.read_only && !canWrite) continue;
      out.push({ extension: ext, tool, name: namespacedToolName(ext.id, tool.name) });
    }
  }
  return out;
}

export function listExtensionPrompts(registry: ExtensionRegistry, principal: AuthPrincipal): ExtensionPromptEntry[] {
  const out: ExtensionPromptEntry[] = [];
  for (const ext of registry.active()) {
    if (!canSee(principal, ext)) continue;
    for (const prompt of ext.manifest.contributes.prompts) {
      out.push({ extension: ext, prompt, name: namespacedToolName(ext.id, prompt.name) });
    }
  }
  return out;
}

/** Fills `{{argument}}` in a prompt's text. Unknown names are left as written. */
export function renderExtensionPrompt(prompt: PromptContribution, args: Record<string, string | undefined>): string {
  return prompt.text.replace(/\{\{([a-z][a-z0-9_]{0,39})\}\}/g, (whole, name: string) => {
    const known = prompt.arguments.some((a) => a.name === name);
    const value = args[name];
    return known && typeof value === 'string' ? value : known ? '' : whole;
  });
}

/**
 * A zod schema that lists exactly the extension's JSON Schema in tools/list
 * (the MCP SDK builds the listing from zod) and accepts any object; the call
 * itself checks arguments with `checkToolArguments`.
 */
export function toolListingSchema(inputSchema: Record<string, unknown>): z.ZodType {
  const { $schema: _s, $id: _i, ...rest } = inputSchema;
  return z.looseObject({}).meta(rest);
}

/**
 * Checks arguments against the tool's JSON Schema where zod can read it.
 * Returns problems as text for the assistant, or null when they pass (or the
 * schema uses features zod can't check, in which case the extension checks).
 */
export function checkToolArguments(inputSchema: Record<string, unknown>, args: unknown): string | null {
  let schema: z.ZodType;
  try {
    const { $schema: _s, $id: _i, ...rest } = inputSchema;
    schema = z.fromJSONSchema(rest as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    return null;
  }
  const res = schema.safeParse(args ?? {});
  if (res.success) return null;
  return res.error.issues
    .slice(0, 10)
    .map((i) => `${i.path.length ? i.path.join('.') : '(arguments)'}: ${i.message}`)
    .join('\n');
}

/** Makes the short-lived callback token sent with a call, or null when no page permission was granted. */
export type ExtensionTokenIssuer = (ext: ActiveExtension) => Promise<{ token: string; expires_at: string } | null>;

export interface ExtensionToolOutcome {
  result: ToolCallResponse;
  request_id: string | null;
  duration_ms: number;
}

/** Calls an extension tool and returns what the assistant should see. Never throws. */
export async function callExtensionTool(params: {
  registry: ExtensionRegistry;
  caller: ExtensionCaller;
  entry: ExtensionToolEntry;
  args: Record<string, unknown>;
  principal: AuthPrincipal;
  distralUrl: string;
  issueToken?: ExtensionTokenIssuer;
}): Promise<ExtensionToolOutcome> {
  const { entry, principal } = params;
  const started = Date.now();
  const failed = (text: string, requestId: string | null = null): ExtensionToolOutcome => ({
    result: { content: [{ type: 'text', text }], is_error: true },
    request_id: requestId,
    duration_ms: Date.now() - started,
  });

  const problems = checkToolArguments(entry.tool.input_schema, params.args);
  if (problems) return failed(`Invalid arguments for ${entry.name}:\n${problems}`);

  const secret = params.registry.signingSecret(entry.extension.id);
  const runtime = entry.extension.manifest.runtime;
  if (!secret || !runtime) return failed(`${entry.extension.manifest.name} is switched off.`);

  const payload: ToolCallRequest = {
    api_version: EXTENSION_API_VERSION,
    tool: entry.tool.name,
    arguments: params.args,
    context: {
      request_id: '',
      workspace: callWorkspace(entry.extension),
      actor: {
        subject: principal.subject,
        client: principal.clientId,
        type: principal.actorType === 'human' ? 'human' : 'agent',
      },
      distral_url: params.distralUrl,
    },
  };
  const requestId = `req_${randomUUID()}`;
  payload.context.request_id = requestId;
  const issued = params.issueToken ? await params.issueToken(entry.extension) : null;
  if (issued) {
    payload.context.distral_token = issued.token;
    payload.context.distral_token_expires_at = issued.expires_at;
  }
  try {
    const res = await params.caller.post({
      extensionId: entry.extension.id,
      baseUrl: runtime.base_url,
      endpoint: entry.tool.endpoint,
      secret,
      payload,
      requestId,
    });
    const parsed = ToolCallResponseSchema.safeParse(res.body);
    if (!parsed.success) {
      return failed(
        `${entry.extension.manifest.name} answered in a shape Distral doesn't understand (request ${requestId}).`,
        requestId,
      );
    }
    return { result: parsed.data, request_id: requestId, duration_ms: res.duration_ms };
  } catch (err) {
    const message = err instanceof ExtensionCallError ? err.message : 'The call failed';
    return failed(`${entry.extension.manifest.name}: ${message} (request ${requestId}).`, requestId);
  }
}

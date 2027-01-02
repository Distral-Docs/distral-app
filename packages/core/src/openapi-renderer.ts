import YAML from 'yaml';
import { NotFoundError, ValidationError, trimCharEnd } from '@distral/shared';

export interface RenderedParameter {
  name: string;
  in: string;
  required: boolean;
  description?: string;
  type: string;
  example?: unknown;
}

export interface RenderedSchemaField {
  name: string;
  type: string;
  required: boolean;
  description?: string;
  enum?: unknown[];
  example?: unknown;
}

export interface RenderedResponse {
  status: string;
  description?: string;
  content_type?: string;
  fields: RenderedSchemaField[];
  example?: unknown;
}

export interface RenderedOperation {
  spec_format: 'openapi' | 'asyncapi';
  spec_title: string;
  spec_version: string;
  base_url: string;
  method: string;
  path: string;
  operation_id?: string;
  summary?: string;
  description?: string;
  tags: string[];
  parameters: RenderedParameter[];
  request_body?: {
    required: boolean;
    content_type: string;
    description?: string;
    fields: RenderedSchemaField[];
    example?: unknown;
  };
  responses: RenderedResponse[];
  /** Requests to copy. Not given for AsyncAPI, whose operations aren't HTTP requests. */
  snippets?: {
    curl: string;
    typescript: string;
    python: string;
  };
}

type JsonObj = Record<string, unknown>;

function isObj(v: unknown): v is JsonObj {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function parseSpecDocument(raw: string): JsonObj {
  const trimmed = raw.trim();
  let parsed: unknown;
  try {
    parsed = trimmed.startsWith('{') ? JSON.parse(trimmed) : YAML.parse(trimmed);
  } catch (err) {
    throw new ValidationError(`Invalid OpenAPI/AsyncAPI spec: ${(err as Error).message}`);
  }
  if (!isObj(parsed)) {
    throw new ValidationError('OpenAPI/AsyncAPI spec must be a YAML or JSON object');
  }
  return parsed;
}

/** Cycle-safe local JSON Pointer (`#/...`) resolver. */
function resolveRef(doc: JsonObj, value: unknown, seen = new Set<string>()): unknown {
  if (!isObj(value) || typeof value.$ref !== 'string') return value;
  const ref = value.$ref;
  if (!ref.startsWith('#/') || seen.has(ref)) return value;
  const nextSeen = new Set(seen);
  nextSeen.add(ref);
  const parts = ref
    .slice(2)
    .split('/')
    .map((p) => p.replaceAll('~1', '/').replaceAll('~0', '~'));
  let cur: unknown = doc;
  for (const part of parts) {
    if (!isObj(cur) || !Object.hasOwn(cur, part)) return value;
    cur = cur[part];
  }
  return resolveRef(doc, cur, nextSeen);
}

function schemaTypeLabel(doc: JsonObj, schema: unknown, depth = 0): string {
  if (depth > 6) return 'object';
  const resolved = resolveRef(doc, schema);
  if (!isObj(resolved)) return 'any';
  if (Array.isArray(resolved.type)) return resolved.type.map(String).join(' | ');
  if (resolved.type === 'array') {
    const itemType = schemaTypeLabel(doc, resolved.items, depth + 1);
    return `${itemType}[]`;
  }
  if (typeof resolved.type === 'string') {
    return typeof resolved.format === 'string' ? `${resolved.type} (${resolved.format})` : resolved.type;
  }
  if (isObj(resolved.properties)) return 'object';
  if (Array.isArray(resolved.oneOf)) return 'oneOf';
  if (Array.isArray(resolved.anyOf)) return 'anyOf';
  return 'any';
}

function buildExample(doc: JsonObj, schema: unknown, depth = 0): unknown {
  if (depth > 4) return undefined;
  const resolved = resolveRef(doc, schema);
  if (!isObj(resolved)) return undefined;
  if (resolved.example !== undefined) return resolved.example;
  if (Array.isArray(resolved.examples) && resolved.examples.length > 0) return resolved.examples[0];
  if (Array.isArray(resolved.enum) && resolved.enum.length > 0) return resolved.enum[0];
  if (resolved.default !== undefined) return resolved.default;
  if (resolved.type === 'array') {
    const item = buildExample(doc, resolved.items, depth + 1);
    return item !== undefined ? [item] : [];
  }
  if (isObj(resolved.properties)) {
    const out: Record<string, unknown> = {};
    for (const [k, propSchema] of Object.entries(resolved.properties)) {
      const val = buildExample(doc, propSchema, depth + 1);
      if (val !== undefined) out[k] = val;
    }
    return out;
  }
  switch (resolved.type) {
    case 'string':
      return resolved.format === 'date-time'
        ? '2027-01-01T00:00:00Z'
        : resolved.format === 'uuid'
          ? '00000000-0000-4000-8000-000000000000'
          : 'string';
    case 'integer':
    case 'number':
      return 0;
    case 'boolean':
      return true;
    default:
      return undefined;
  }
}

function schemaFields(doc: JsonObj, schema: unknown): RenderedSchemaField[] {
  const resolved = resolveRef(doc, schema);
  if (!isObj(resolved) || !isObj(resolved.properties)) return [];
  const required = new Set(Array.isArray(resolved.required) ? resolved.required.map(String) : []);
  return Object.entries(resolved.properties).map(([name, rawProp]) => {
    const prop = resolveRef(doc, rawProp);
    const propObj = isObj(prop) ? prop : {};
    return {
      name,
      type: schemaTypeLabel(doc, propObj),
      required: required.has(name),
      ...(typeof propObj.description === 'string' ? { description: propObj.description } : {}),
      ...(Array.isArray(propObj.enum) ? { enum: propObj.enum } : {}),
      ...(propObj.example !== undefined ? { example: propObj.example } : {}),
    };
  });
}

/** One shell argument, whatever the specification put in it. */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

function pythonLiteral(value: unknown, indent = ''): string {
  const inner = `${indent}    `;
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((v) => `${inner}${pythonLiteral(v, inner)},\n`).join('')}${indent}]`;
  }
  if (isObj(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return '{}';
    return `{\n${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${pythonLiteral(v, inner)},\n`).join('')}${indent}}`;
  }
  return JSON.stringify(value);
}

function buildSnippets(params: {
  baseUrl: string;
  method: string;
  path: string;
  contentType: string;
  bodyExample?: unknown;
  queryParams: RenderedParameter[];
}): NonNullable<RenderedOperation['snippets']> {
  const query = params.queryParams
    .map((p) => `${encodeURIComponent(p.name)}=${p.example === undefined ? `{${p.name}}` : encodeURIComponent(String(p.example))}`)
    .join('&');
  const url = `${trimCharEnd(params.baseUrl, '/')}${params.path}${query ? `?${query}` : ''}`;
  const method = params.method.toUpperCase();
  const curl = `curl -X ${method} ${shellQuote(url)}`;
  const js = JSON.stringify;
  // The samples only know how to write a JSON body; for any other kind they show the address alone.
  if (params.bodyExample === undefined || !params.contentType.includes('json') || method === 'GET' || method === 'HEAD') {
    return {
      curl,
      typescript: `const res = await fetch(${js(url)}, { method: ${js(method)} });\nconsole.log(res.status, await res.text());`,
      python: `import httpx\n\nres = httpx.request(${js(method)}, ${js(url)})\nprint(res.status_code, res.text)`,
    };
  }
  return {
    curl: `${curl} \\\n  -H ${shellQuote(`Content-Type: ${params.contentType}`)} \\\n  -d ${shellQuote(js(params.bodyExample))}`,
    typescript: [
      `const res = await fetch(${js(url)}, {`,
      `  method: ${js(method)},`,
      `  headers: { 'Content-Type': ${js(params.contentType)} },`,
      `  body: JSON.stringify(${js(params.bodyExample, null, 2).replaceAll('\n', '\n  ')}),`,
      '});',
      'console.log(res.status, await res.text());',
    ].join('\n'),
    python: `import httpx\n\nres = httpx.request(${js(method)}, ${js(url)}, json=${pythonLiteral(params.bodyExample)})\nprint(res.status_code, res.text)`,
  };
}

/**
 * Renders a single operation from an OpenAPI 3.x or AsyncAPI 2.x specification, matched by
 * `operationId` when given and otherwise by `method` + `path`.
 */
export function renderSpecOperation(
  rawSpec: string,
  selector: { operation_id?: string; method?: string; path?: string },
): RenderedOperation {
  const doc = parseSpecDocument(rawSpec);
  const info = isObj(doc.info) ? doc.info : {};
  const specTitle = typeof info.title === 'string' ? info.title : 'API Reference';
  const specVersion = typeof info.version === 'string' ? info.version : '1.0.0';

  if (typeof doc.asyncapi === 'string') {
    const channels = isObj(doc.channels) ? doc.channels : {};
    const servers = isObj(doc.servers) ? doc.servers : {};
    const firstServer = Object.values(servers).find(isObj);
    const baseUrl =
      typeof firstServer?.host === 'string'
        ? `${typeof firstServer.protocol === 'string' ? firstServer.protocol : 'https'}://${firstServer.host}`
        : typeof firstServer?.url === 'string'
          ? firstServer.url
          : 'https://api.example.com';

    for (const [channelName, rawChannel] of Object.entries(channels)) {
      const channel = resolveRef(doc, rawChannel);
      if (!isObj(channel)) continue;
      for (const opKind of ['publish', 'subscribe'] as const) {
        const op = channel[opKind];
        if (!isObj(op)) continue;
        const opId = typeof op.operationId === 'string' ? op.operationId : undefined;
        const match =
          selector.operation_id !== undefined
            ? opId === selector.operation_id
            : channelName === selector.path && (!selector.method || selector.method.toLowerCase() === opKind);
        if (!match) continue;
        const msg = resolveRef(doc, op.message);
        const payload = isObj(msg) ? msg.payload : undefined;
        const fields = schemaFields(doc, payload);
        const example = buildExample(doc, payload);
        const method = opKind.toUpperCase();
        return {
          spec_format: 'asyncapi',
          spec_title: specTitle,
          spec_version: specVersion,
          base_url: baseUrl,
          method,
          path: channelName,
          operation_id: opId,
          summary: typeof op.summary === 'string' ? op.summary : undefined,
          description: typeof op.description === 'string' ? op.description : undefined,
          tags: Array.isArray(op.tags) ? op.tags.map((t) => (isObj(t) ? String(t.name ?? '') : String(t))).filter(Boolean) : [],
          parameters: [],
          ...(fields.length > 0 || example !== undefined
            ? {
                request_body: {
                  required: true,
                  content_type: 'application/json',
                  fields,
                  ...(example !== undefined ? { example } : {}),
                },
              }
            : {}),
          responses: [],
        };
      }
    }
    throw new NotFoundError('AsyncAPI operation not found in specification');
  }

  // OpenAPI 3.0 / 3.1
  const servers = Array.isArray(doc.servers) ? doc.servers : [];
  const firstServer = servers.find(isObj);
  const baseUrl = typeof firstServer?.url === 'string' ? firstServer.url : 'https://api.example.com';
  const paths = isObj(doc.paths) ? doc.paths : {};
  const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

  for (const [opPath, rawItem] of Object.entries(paths)) {
    const pathItem = resolveRef(doc, rawItem);
    if (!isObj(pathItem)) continue;
    const sharedParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    for (const m of methods) {
      const op = pathItem[m];
      if (!isObj(op)) continue;
      const opId = typeof op.operationId === 'string' ? op.operationId : undefined;
      const match =
        selector.operation_id !== undefined
          ? opId === selector.operation_id
          : opPath === selector.path && m === selector.method?.toLowerCase();
      if (!match) continue;

      const rawParams = [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])];
      const parameters: RenderedParameter[] = rawParams
        .map((p) => resolveRef(doc, p))
        .filter(isObj)
        .map((p) => ({
          name: String(p.name ?? ''),
          in: String(p.in ?? 'query'),
          required: p.required === true || p.in === 'path',
          ...(typeof p.description === 'string' ? { description: p.description } : {}),
          type: schemaTypeLabel(doc, p.schema),
          ...(p.example !== undefined
            ? { example: p.example }
            : isObj(p.schema) && p.schema.example !== undefined
              ? { example: p.schema.example }
              : {}),
        }));

      let request_body: RenderedOperation['request_body'];
      let bodyExample: unknown;
      if (op.requestBody) {
        const rb = resolveRef(doc, op.requestBody);
        if (isObj(rb) && isObj(rb.content)) {
          const contentType = 'application/json' in rb.content ? 'application/json' : Object.keys(rb.content)[0] ?? 'application/json';
          const media = isObj(rb.content[contentType]) ? rb.content[contentType] : {};
          bodyExample = media.example ?? buildExample(doc, media.schema);
          request_body = {
            required: rb.required === true,
            content_type: contentType,
            ...(typeof rb.description === 'string' ? { description: rb.description } : {}),
            fields: schemaFields(doc, media.schema),
            ...(bodyExample !== undefined ? { example: bodyExample } : {}),
          };
        }
      }

      const responses: RenderedResponse[] = [];
      if (isObj(op.responses)) {
        for (const [status, rawResp] of Object.entries(op.responses)) {
          const resp = resolveRef(doc, rawResp);
          if (!isObj(resp)) continue;
          const content = isObj(resp.content) ? resp.content : undefined;
          const ct = content ? ('application/json' in content ? 'application/json' : Object.keys(content)[0]) : undefined;
          const media = ct && content && isObj(content[ct]) ? content[ct] : undefined;
          const example = media ? (media.example ?? buildExample(doc, media.schema)) : undefined;
          responses.push({
            status,
            ...(typeof resp.description === 'string' ? { description: resp.description } : {}),
            ...(ct ? { content_type: ct } : {}),
            fields: media ? schemaFields(doc, media.schema) : [],
            ...(example !== undefined ? { example } : {}),
          });
        }
      }

      const queryParams = parameters.filter((p) => p.in === 'query');
      return {
        spec_format: 'openapi',
        spec_title: specTitle,
        spec_version: specVersion,
        base_url: baseUrl,
        method: m.toUpperCase(),
        path: opPath,
        ...(opId ? { operation_id: opId } : {}),
        ...(typeof op.summary === 'string' ? { summary: op.summary } : {}),
        ...(typeof op.description === 'string' ? { description: op.description } : {}),
        tags: Array.isArray(op.tags) ? op.tags.map(String) : [],
        parameters,
        ...(request_body ? { request_body } : {}),
        responses,
        snippets: buildSnippets({
          baseUrl,
          method: m,
          path: opPath,
          contentType: request_body?.content_type ?? 'application/json',
          bodyExample,
          queryParams,
        }),
      };
    }
  }

  throw new NotFoundError('OpenAPI operation not found in specification', selector);
}

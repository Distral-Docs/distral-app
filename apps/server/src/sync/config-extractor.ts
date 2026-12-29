import path from 'node:path';

export interface ExtractedConfigClaim {
  filePath: string;
  predicate: string;
  value: string | number | boolean;
  excerpt: string;
}

const MAX_CLAIMS_PER_EVENT = 30;
const SECRET_KEY_RE = /SECRET|TOKEN|PASSWORD|PASS|PRIVATE|CREDENTIAL|API_KEY|AUTH_KEY|CERT|COOKIE|JWT/i;
const SECRET_VALUE_RE = /^(?:ghp_|gho_|ghu_|ghs_|github_pat_|glpat-|sk-|dst_pat_|dst_inv_|AKIA|xox[baprs]-)/;
const VALID_PREDICATE_RE = /^[a-z][a-z0-9_]{1,119}$/;

const CONFIG_SCALAR_ALLOWLIST = new Set([
  'image',
  'port',
  'timeout',
  'replicas',
  'memory',
  'cpu',
  'min_instances',
  'max_instances',
  'node_version',
  'runtime',
  'region',
  'schedule',
]);

function toLowerSnake(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[0-9]+/, '');
}

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseScalar(raw: string): string | number | boolean {
  const cleaned = unquote(raw.replace(/\s+#.*$/, '').trim());
  if (cleaned === 'true') return true;
  if (cleaned === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return cleaned;
}

function isSecretValue(val: string | number | boolean): boolean {
  return typeof val === 'string' && SECRET_VALUE_RE.test(val.trim());
}

function addedLines(patch: string): string[] {
  const out: string[] = [];
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('+++') || !line.startsWith('+')) continue;
    const text = line.slice(1).trim();
    if (!text || text.startsWith('#') || text.startsWith('//')) continue;
    out.push(text);
  }
  return out;
}

function isEnvFile(base: string): boolean {
  return base === '.env' || base.startsWith('.env.') || base.endsWith('.env');
}

function isStructuredConfigFile(base: string): boolean {
  return (
    base === 'Jenkinsfile' ||
    base === '.gitlab-ci.yml' ||
    base.endsWith('.yml') ||
    base.endsWith('.yaml') ||
    base.endsWith('.toml') ||
    base.endsWith('.tf')
  );
}

/**
 * Deterministically extracts non-secret operational/config claims from added lines in unified
 * diff patches. Secrets and credential keys are strictly redacted/skipped.
 */
export function extractConfigClaimsFromFiles(
  files: Array<{ path: string; status?: string; patch?: string }>,
): ExtractedConfigClaim[] {
  const claims: ExtractedConfigClaim[] = [];
  const seen = new Set<string>();

  const push = (filePath: string, predicateRaw: string, value: string | number | boolean, excerpt: string) => {
    if (claims.length >= MAX_CLAIMS_PER_EVENT) return;
    const predicate = toLowerSnake(predicateRaw);
    if (!VALID_PREDICATE_RE.test(predicate)) return;
    if (typeof value === 'string' && (!value.trim() || value.length > 240)) return;
    if (isSecretValue(value)) return;
    const key = `${filePath}\0${predicate}\0${String(value)}`;
    if (seen.has(key)) return;
    seen.add(key);
    claims.push({ filePath, predicate, value, excerpt: excerpt.slice(0, 240) });
  };

  for (const file of files) {
    if (!file.patch) continue;
    const base = path.posix.basename(file.path.replace(/\\/g, '/'));
    const lines = addedLines(file.patch);
    if (lines.length === 0) continue;

    if (isEnvFile(base)) {
      for (const line of lines) {
        const m = /^([A-Z_][A-Z0-9_]{1,80})\s*=\s*(.+)$/.exec(line);
        if (!m) continue;
        const envKey = m[1]!;
        if (SECRET_KEY_RE.test(envKey)) continue;
        const val = parseScalar(m[2]!);
        push(file.path, `env_${envKey}`, val, `${envKey}=${String(val)}`);
      }
      continue;
    }

    if (base === 'package.json') {
      for (const line of lines) {
        const ver = /^"version"\s*:\s*"([^"]+)"/.exec(line);
        if (ver) push(file.path, 'package_version', ver[1]!, line);
        const node = /^"node"\s*:\s*"([^"]+)"/.exec(line);
        if (node) push(file.path, 'node_engine_version', node[1]!, line);
      }
      continue;
    }

    if (base === 'Dockerfile' || base.startsWith('Dockerfile.')) {
      for (const line of lines) {
        const m = /^FROM\s+(?:--platform=\S+\s+)?(\S+)/i.exec(line);
        if (m) push(file.path, 'docker_base_image', m[1]!, line);
      }
      continue;
    }

    if (base === 'wrangler.jsonc' || base === 'wrangler.toml') {
      for (const line of lines) {
        const m = /^"?compatibility_date"?\s*[:=]\s*["']([^"']+)["']/.exec(line);
        if (m) push(file.path, 'wrangler_compatibility_date', m[1]!, line);
      }
      if (base.endsWith('.jsonc')) continue;
    }

    if (isStructuredConfigFile(base)) {
      for (const line of lines) {
        const m = /^(?:-\s+)?([a-zA-Z_][a-zA-Z0-9_-]{1,64})\s*[:=]\s*(.+)$/.exec(line);
        if (!m) continue;
        const rawKey = m[1]!;
        if (SECRET_KEY_RE.test(rawKey)) continue;
        const normKey = toLowerSnake(rawKey);
        if (!CONFIG_SCALAR_ALLOWLIST.has(normKey)) continue;
        const valRaw = m[2]!.replace(/,\s*$/, '').trim();
        if (!valRaw || valRaw.startsWith('{') || valRaw.startsWith('[') || valRaw === '|' || valRaw === '>') {
          continue;
        }
        const val = parseScalar(valRaw);
        push(file.path, `config_${normKey}`, val, line);
      }
    }
  }

  return claims;
}

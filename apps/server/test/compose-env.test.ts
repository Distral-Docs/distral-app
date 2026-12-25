import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { publishedSecretsInUse } from '../src/config.js';

const read = (name: string) => fs.readFile(fileURLToPath(new URL(`../../../${name}`, import.meta.url)), 'utf8');

/** Read by Compose itself, for the image and the published port. */
const COMPOSE_ONLY = new Set(['DISTRAL_BIND', 'DISTRAL_IMAGE', 'COMPOSE_FILE']);

describe('.env.example', () => {
  it('ships no secret that someone could copy and run with, and spots the ones it used to ship', async () => {
    const example = await read('.env.example');
    expect(example).toMatch(/^JWT_SECRET=$/m);
    expect(example).toMatch(/^LOCAL_ADMIN_PASSWORD=$/m);
    expect(publishedSecretsInUse({ JWT_SECRET: 'change-me-jwt-secret-at-least-32-chars', LOCAL_ADMIN_PASSWORD: 'mine' })).toEqual(['JWT_SECRET']);
  });
});

describe('docker-compose.yml', () => {
  it('passes every setting in .env.example and the config schema to the container', async () => {
    const compose = parse(await read('docker-compose.yml')) as { services: { distral: { environment: Record<string, string> } } };
    const passed = new Set(Object.keys(compose.services.distral.environment));
    const example = [...(await read('.env.example')).matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!);
    const schema = (await read('apps/server/src/config.ts')).split('export interface ServerConfig')[0]!;
    const known = [...schema.matchAll(/^ {2}([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]!);
    expect(example.length).toBeGreaterThan(20);
    expect(known.length).toBeGreaterThan(20);
    // The image sets WEB_DIST_DIR itself.
    const missing = [...new Set([...example, ...known])].filter((k) => !passed.has(k) && !COMPOSE_ONLY.has(k) && k !== 'WEB_DIST_DIR');
    expect(missing).toEqual([]);
  });
});

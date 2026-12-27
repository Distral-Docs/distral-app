import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { getChangedFiles } from '../../../actions/sync-docs/sync-pr.mjs';

const ACTION_YML = fileURLToPath(new URL('../../../actions/sync-docs/action.yml', import.meta.url));
const startDir = process.cwd();
const dirs: string[] = [];
afterEach(() => {
  process.chdir(startDir);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('actions/sync-docs/action.yml', () => {
  // GitHub refuses to run an action whose definition isn't valid YAML, and nothing else in CI loads it.
  it('is valid YAML, and passes every input to the script', () => {
    const action = parse(fs.readFileSync(ACTION_YML, 'utf8')) as {
      inputs: Record<string, { description: string }>;
      runs: { steps: Array<{ env: Record<string, string> }> };
    };
    const env = action.runs.steps[0]!.env;
    for (const [name, input] of Object.entries(action.inputs)) {
      expect(typeof input.description).toBe('string');
      expect(env[`INPUT_${name.toUpperCase().replaceAll('-', '_')}`]).toBe(`\${{ inputs.${name} }}`);
    }
  });
});

describe('files changed by the last commit', () => {
  function repo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-sync-files-'));
    dirs.push(dir);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'pipe' });
    const commit = (file: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), file);
      git('add', '-A');
      git('commit', '-q', '-m', file);
    };
    git('init', '-q', '-b', 'main');
    commit('README.md');
    process.chdir(dir);
    return { git, commit };
  }

  it('lists what a merge commit brought in', () => {
    const { git, commit } = repo();
    git('checkout', '-q', '-b', 'feature');
    commit('src/queue.ts');
    commit('src/worker.ts');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'feature');
    expect(getChangedFiles('').sort()).toEqual(['src/queue.ts', 'src/worker.ts']);
  });

  it('lists an ordinary commit, and the first commit of a repository', () => {
    const { commit } = repo();
    expect(getChangedFiles('')).toEqual(['README.md']);
    commit('src/a.ts');
    expect(getChangedFiles('')).toEqual(['src/a.ts']);
  });
});

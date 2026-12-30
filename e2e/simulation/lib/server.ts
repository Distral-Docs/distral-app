import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** A Distral server of its own: the built one, as a separate process, on a new data folder. */
export class ThrowawayServer {
  readonly log: string[] = [];
  private child: ChildProcess | null = null;

  private constructor(
    readonly url: string,
    readonly dataDir: string,
    private readonly env: Record<string, string>,
  ) {}

  static async start(env: Record<string, string>): Promise<ThrowawayServer> {
    const entry = path.join(REPO_ROOT, 'apps/server/dist/index.js');
    if (!fs.existsSync(entry)) throw new Error('Build Distral first: npm run build');
    const port = await freePort();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-simulation-'));
    const url = `http://127.0.0.1:${port}`;
    const server = new ThrowawayServer(url, dataDir, {
      // Nothing of the caller's Distral settings leaks in: only what a Node process needs.
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? dataDir,
      HOST: '127.0.0.1',
      PORT: String(port),
      BASE_URL: url,
      DATA_DIR: dataDir,
      WEB_DIST_DIR: path.join(REPO_ROOT, 'apps/web/dist'),
      EXTENSIONS_DIRECTORY_URLS: 'none',
      ...env,
    });
    await server.boot();
    return server;
  }

  get repoDir(): string {
    return path.join(this.dataDir, 'repo');
  }

  private async boot(): Promise<void> {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'e2e/simulation/lib/cloud-server.mjs')], {
      env: this.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    const keep = (chunk: Buffer) => this.log.push(...chunk.toString().split('\n').filter(Boolean));
    child.stdout!.on('data', keep);
    child.stderr!.on('data', keep);
    for (let i = 0; i < 150; i += 1) {
      if (child.exitCode !== null) break;
      const res = await fetch(`${this.url}/health`).catch(() => null);
      if (res?.ok) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`The server did not start:\n${this.log.slice(-20).join('\n')}`);
  }

  /** Stops the process. SIGKILL stands for a crash or a power cut. */
  async halt(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill(signal);
    // An open event stream can hold a graceful stop up; don't let it hold the simulation up.
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await gone;
    clearTimeout(timer);
  }

  async restart(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): Promise<void> {
    await this.halt(signal);
    await this.boot();
  }

  /** Error lines in the log, including the ones behind an INTERNAL_ERROR answer. */
  errors(): string[] {
    return this.log.filter((line) => /"level":"error"|^\s*(Uncaught|Unhandled)/.test(line));
  }

  remove(): void {
    fs.rmSync(this.dataDir, { recursive: true, force: true });
  }
}

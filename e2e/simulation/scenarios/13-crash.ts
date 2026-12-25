import { Assistant } from '../lib/assistant.js';
import { checkRebuild } from '../lib/invariants.js';
import type { Scenario } from '../lib/world.js';

export const crash: Scenario = {
  id: 'crash',
  title: 'The server is killed in the middle of work',
  async run(world, check) {
    const { server, maya, priya, mintToken } = world;
    const token = (await mintToken('Night shift')).token;
    const agent = await Assistant.withToken(server.url, 'Night shift', token);
    const confirmed: string[] = [];
    let running = true;
    const work = Array.from({ length: 4 }, async (_, worker) => {
      for (let i = 0; running; i += 1) {
        const page_path = `wiki/night/w${worker}-${i}.md`;
        const res = await agent
          .call('create_page', { page_path, title: `Shift ${worker}.${i}`, content_markdown: 'All quiet.', ...agent.because('Write the shift log') })
          .catch(() => null);
        if (!res) return;
        if (res.ok) confirmed.push(page_path);
      }
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await server.halt('SIGKILL');
    running = false;
    await Promise.all(work);
    await agent.close().catch(() => undefined);
    await server.restart();

    check.that('Work was going on when it was killed', confirmed.length > 3, confirmed.length);
    check.same('People are still signed in after it comes back', (await priya.call('GET', '/api/auth/me')).body.authenticated, true);
    const missing: string[] = [];
    for (const path of confirmed) if ((await maya.call('GET', `/api/page?path=${path}`)).status !== 200) missing.push(path);
    check.same('Every page that was confirmed is there', missing, []);
    const after = await Assistant.withToken(server.url, 'Night shift', token);
    check.that('Tokens still work, and so does writing', (await after.call('create_page', { page_path: 'wiki/night/morning.md', title: 'Morning', content_markdown: 'Back up.', ...after.because('Write the shift log') })).ok);
    await after.close();
    await checkRebuild(world, check);
  },
};

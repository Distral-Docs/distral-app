import fs from 'node:fs';
import path from 'node:path';
import type { Office } from './office.js';

/** Keeps a copy of the wiki as it is now, so the stages can be opened side by side afterwards. */
export async function saveSnapshot({ server, owner }: Office, folder: string, name: string): Promise<void> {
  const target = path.join(folder, name);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(server.repoDir, 'wiki'), path.join(target, 'wiki'), { recursive: true });
  fs.writeFileSync(path.join(target, 'graph.json'), JSON.stringify(await owner.must('GET', '/api/graph'), null, 2));
}

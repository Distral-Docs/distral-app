import { describe, expect, it } from 'vitest';
import { buildZipArchive, importers } from '@distral/core';

const { readZip, sourceTreeFromZip, normalizeSourcePath, looksLikeZip } = importers;

/** Offset of the first central directory entry, found by its signature. */
function centralOffset(zip: Buffer): number {
  const at = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  if (at === -1) throw new Error('no central directory');
  return at;
}

describe('readZip', () => {
  it('reads stored and deflated entries with UTF-8 names', async () => {
    const zip = await buildZipArchive([
      { name: 'Vault/Café notes.md', data: Buffer.from('# Café\n\n' + 'word '.repeat(200)) },
      { name: 'Vault/日本語.md', data: Buffer.from('こんにちは') },
      { name: 'Vault/tiny.md', data: Buffer.from('hi') },
    ]);
    expect(looksLikeZip(zip)).toBe(true);
    const { entries, skipped } = readZip(zip);
    expect(skipped).toEqual([]);
    expect(entries.map((e) => e.path)).toEqual(['Vault/Café notes.md', 'Vault/日本語.md', 'Vault/tiny.md']);
    expect(entries[0]!.data.toString()).toContain('word word');
    expect(entries[1]!.data.toString()).toBe('こんにちは');
    expect(entries[0]!.modifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('leaves out entries whose names could escape the import', async () => {
    const zip = await buildZipArchive([
      { name: 'ok.md', data: Buffer.from('fine') },
      { name: '../../etc/passwd', data: Buffer.from('nope') },
      { name: 'a/../../b.md', data: Buffer.from('nope') },
    ]);
    const { entries, skipped } = readZip(zip);
    expect(entries.map((e) => e.path)).toEqual(['ok.md']);
    expect(skipped.map((s) => s.reason)).toEqual(['Unsafe file name, left out.', 'Unsafe file name, left out.']);
    expect(normalizeSourcePath('C:\\Users\\x.md')).toBeNull();
    expect(normalizeSourcePath('/abs/x.md')).toBeNull();
    expect(normalizeSourcePath('a\\b\\.\\c.md')).toBe('a/b/c.md');
  });

  it('skips symbolic links instead of following them', async () => {
    const zip = await buildZipArchive([
      { name: 'link.md', data: Buffer.from('/etc/passwd') },
      { name: 'real.md', data: Buffer.from('real') },
    ]);
    const cd = centralOffset(zip);
    zip.writeUInt16LE((3 << 8) | 20, cd + 4); // made on Unix
    zip.writeUInt32LE((0o120777 << 16) >>> 0, cd + 38); // symlink mode
    const { entries, skipped } = readZip(zip);
    expect(entries.map((e) => e.path)).toEqual(['real.md']);
    expect(skipped).toEqual([{ path: 'link.md', reason: 'Symbolic link, left out.' }]);
  });

  it('stops a file that inflates past its declared size (ZIP bomb)', async () => {
    const zip = await buildZipArchive([{ name: 'bomb.md', data: Buffer.alloc(200_000, 0x61) }]);
    const cd = centralOffset(zip);
    zip.writeUInt32LE(100, cd + 24); // claim 100 bytes uncompressed
    expect(() => readZip(zip)).toThrow(/could not be decompressed|not the size/);
  });

  it('refuses archives that unpack past the total limit', async () => {
    const zip = await buildZipArchive([
      { name: 'a.md', data: Buffer.alloc(4000, 0x61) },
      { name: 'b.md', data: Buffer.alloc(4000, 0x62) },
    ]);
    expect(() => readZip(zip, { maxEntries: 10, maxEntryBytes: 10_000, maxTotalBytes: 6000 })).toThrow(/unpacks to more than/);
    expect(() => readZip(zip, { maxEntries: 1, maxEntryBytes: 10_000, maxTotalBytes: 10_000 })).toThrow(/at most 1/);
  });

  it('fails clearly on a damaged download', async () => {
    const zip = await buildZipArchive([{ name: 'a.md', data: Buffer.from('hello world, hello world') }]);
    const cd = centralOffset(zip);
    zip.writeUInt32LE(0xdeadbeef, cd + 16);
    expect(() => readZip(zip)).toThrow(/failed its checksum/);
    expect(() => readZip(Buffer.from('not a zip at all, just text'))).toThrow(/isn't a readable ZIP/);
    expect(() => readZip(zip.subarray(0, zip.length - 30))).toThrow(/isn't a readable ZIP/);
  });

  it('opens ZIPs inside the ZIP, as Notion does for large exports', async () => {
    const part1 = await buildZipArchive([{ name: 'Workspace/Page a.md', data: Buffer.from('# A') }]);
    const part2 = await buildZipArchive([{ name: 'Workspace/Page b.md', data: Buffer.from('# B') }]);
    const outer = await buildZipArchive([
      { name: 'Export-1234-Part-1.zip', data: part1 },
      { name: 'Export-1234-Part-2.zip', data: part2 },
    ]);
    const { tree } = sourceTreeFromZip(outer);
    expect(tree.files().map((f) => f.path)).toEqual(['Workspace/Page a.md', 'Workspace/Page b.md']);
  });
});

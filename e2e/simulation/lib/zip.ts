import { crc32, inflateRawSync } from 'node:zlib';

/** Just enough ZIP to make an export and open one, without using the code under test. */
export const ZipFile = {
  build(files: Record<string, string | Buffer>): Buffer {
    const parts: Buffer[] = [];
    const directory: Buffer[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
      const nameBytes = Buffer.from(name, 'utf8');
      const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
      // The fields both headers share: version, UTF-8 flag, stored, time, date, CRC, sizes, name.
      const shared = Buffer.alloc(26);
      shared.writeUInt16LE(20, 0);
      shared.writeUInt16LE(0x0800, 2);
      shared.writeUInt16LE(0x21, 8);
      shared.writeUInt32LE(crc32(data), 10);
      shared.writeUInt32LE(data.length, 14);
      shared.writeUInt32LE(data.length, 18);
      shared.writeUInt16LE(nameBytes.length, 22);
      const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), shared, nameBytes, data]);
      const tail = Buffer.alloc(14);
      tail.writeUInt32LE(offset, 10);
      directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), shared, tail, nameBytes]));
      parts.push(local);
      offset += local.length;
    }
    const central = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.write('PK\x05\x06', 0, 'latin1');
    end.writeUInt16LE(directory.length, 8);
    end.writeUInt16LE(directory.length, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, central, end]);
  },

  read(zip: Buffer): Record<string, Buffer> {
    const files: Record<string, Buffer> = {};
    const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
    let at = zip.readUInt32LE(end + 16);
    for (let i = 0; i < zip.readUInt16LE(end + 10); i += 1) {
      const method = zip.readUInt16LE(at + 10);
      const size = zip.readUInt32LE(at + 20);
      const nameLength = zip.readUInt16LE(at + 28);
      const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (!name.endsWith('/')) files[name] = method === 8 ? inflateRawSync(data) : Buffer.from(data);
      at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    }
    return files;
  },
};

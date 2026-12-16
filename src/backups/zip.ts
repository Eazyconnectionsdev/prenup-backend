import { createReadStream } from 'fs';
import { crc32 } from 'zlib';

// A minimal ZIP writer for backup downloads. The files in a backup are
// already compressed, so they are stored as they are, and are streamed: a
// large backup is never held in memory.

export interface ZipFile {
  /** Path inside the ZIP, with forward slashes. */
  name: string;
  /** The file on disk. */
  path: string;
}

interface Entry extends ZipFile {
  nameBytes: Buffer;
  size: number;
  crc: number;
  offset: number;
}

// The plain ZIP format's limit; more needs the ZIP64 extension.
const MAX_BYTES = 0xffffffff;

const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;

export class ZipTooLargeError extends Error {}

function header(e: Entry, modified: Date, central: boolean): Buffer {
  const b = Buffer.alloc(central ? CENTRAL_HEADER : LOCAL_HEADER);
  let at = 0;
  const u16 = (v: number) => (at = b.writeUInt16LE(v, at));
  const u32 = (v: number) => (at = b.writeUInt32LE(v >>> 0, at));
  u32(central ? 0x02014b50 : 0x04034b50);
  if (central) u16(20); // made by
  u16(20); // version needed
  u16(0x0800); // names are UTF-8
  u16(0); // stored, not compressed
  u16((modified.getUTCHours() << 11) | (modified.getUTCMinutes() << 5) | (modified.getUTCSeconds() >> 1));
  u16(((modified.getUTCFullYear() - 1980) << 9) | ((modified.getUTCMonth() + 1) << 5) | modified.getUTCDate());
  u32(e.crc);
  u32(e.size);
  u32(e.size);
  u16(e.nameBytes.length);
  u16(0); // extra field
  if (central) {
    u16(0); // comment
    u16(0); // disk
    u16(0); // internal attributes
    u32(0); // external attributes
    u32(e.offset);
  }
  return Buffer.concat([b, e.nameBytes]);
}

/**
 * The ZIP's exact size and its bytes. Each file is read once here for its
 * checksum, so a missing or unreadable file fails before anything is sent.
 */
export async function buildZip(
  files: ZipFile[],
  modified: Date,
): Promise<{ length: number; bytes: AsyncGenerator<Buffer> }> {
  const entries: Entry[] = [];
  let offset = 0;
  let centralSize = 0;
  for (const f of files) {
    let size = 0;
    let crc = 0;
    for await (const chunk of createReadStream(f.path) as AsyncIterable<Buffer>) {
      size += chunk.length;
      crc = crc32(chunk, crc);
    }
    const nameBytes = Buffer.from(f.name, 'utf8');
    entries.push({ ...f, nameBytes, size, crc, offset });
    offset += LOCAL_HEADER + nameBytes.length + size;
    centralSize += CENTRAL_HEADER + nameBytes.length;
  }
  const length = offset + centralSize + END_RECORD;
  if (length > MAX_BYTES) throw new ZipTooLargeError('Too large for a ZIP file');

  async function* write(): AsyncGenerator<Buffer> {
    for (const e of entries) {
      yield header(e, modified, false);
      for await (const chunk of createReadStream(e.path) as AsyncIterable<Buffer>) yield chunk;
    }
    for (const e of entries) yield header(e, modified, true);
    const end = Buffer.alloc(END_RECORD);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(offset, 16);
    yield end;
  }

  return { length, bytes: write() };
}

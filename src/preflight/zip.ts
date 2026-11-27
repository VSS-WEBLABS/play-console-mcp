import fs from "node:fs";
import zlib from "node:zlib";

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
}

/** Minimal random-access ZIP reader (stored/deflate, ZIP64). Reads only the entries asked for. */
export class ZipReader {
  readonly entries = new Map<string, ZipEntry>();
  /** Where the central directory starts; an APK Signing Block sits right before it. */
  centralDirectoryOffset = 0;
  private fd: number;

  constructor(readonly file: string) {
    this.fd = fs.openSync(file, "r");
    try {
      this.readCentralDirectory();
    } catch (e) {
      fs.closeSync(this.fd);
      throw e;
    }
  }

  close(): void {
    fs.closeSync(this.fd);
  }

  private readAt(pos: number, len: number): Buffer {
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const n = fs.readSync(this.fd, buf, off, len - off, pos + off);
      if (n === 0) throw new Error("Unexpected end of ZIP file");
      off += n;
    }
    return buf;
  }

  private readCentralDirectory(): void {
    const fileSize = fs.fstatSync(this.fd).size;
    const tailLen = Math.min(fileSize, 22 + 0xffff);
    const tailStart = fileSize - tailLen;
    const tail = this.readAt(tailStart, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("Not a ZIP archive (end of central directory not found)");

    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const loc = this.readAt(tailStart + eocd - 20, 20);
      if (loc.readUInt32LE(0) !== 0x07064b50) throw new Error("ZIP64 locator not found");
      const z64 = this.readAt(Number(loc.readBigUInt64LE(8)), 56);
      if (z64.readUInt32LE(0) !== 0x06064b50) throw new Error("ZIP64 end of central directory not found");
      count = Number(z64.readBigUInt64LE(32));
      cdSize = Number(z64.readBigUInt64LE(40));
      cdOffset = Number(z64.readBigUInt64LE(48));
    }

    this.centralDirectoryOffset = cdOffset;
    const cd = this.readAt(cdOffset, cdSize);
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error("Corrupt ZIP central directory");
      const method = cd.readUInt16LE(p + 10);
      let compressedSize = cd.readUInt32LE(p + 20);
      let size = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let localHeaderOffset = cd.readUInt32LE(p + 42);
      const name = cd.toString("utf8", p + 46, p + 46 + nameLen);

      // ZIP64 extended information replaces the 0xFFFFFFFF fields, in this order.
      for (let e = p + 46 + nameLen, end = e + extraLen; e + 4 <= end; ) {
        const id = cd.readUInt16LE(e);
        const len = cd.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (size === 0xffffffff) (size = Number(cd.readBigUInt64LE(q))), (q += 8);
          if (compressedSize === 0xffffffff) (compressedSize = Number(cd.readBigUInt64LE(q))), (q += 8);
          if (localHeaderOffset === 0xffffffff) localHeaderOffset = Number(cd.readBigUInt64LE(q));
        }
        e += 4 + len;
      }
      this.entries.set(name, { name, method, compressedSize, size, localHeaderOffset });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  /** Absolute offset of an entry's data (what zip alignment is measured on). */
  dataOffset(entry: ZipEntry): number {
    const lh = this.readAt(entry.localHeaderOffset, 30);
    if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error(`Corrupt local header for ${entry.name}`);
    return entry.localHeaderOffset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  }

  read(name: string): Buffer | undefined {
    const entry = this.entries.get(name);
    if (!entry) return undefined;
    const raw = this.readAt(this.dataOffset(entry), entry.compressedSize);
    if (entry.method === 0) return raw;
    if (entry.method === 8) return zlib.inflateRawSync(raw);
    throw new Error(`Unsupported ZIP compression method ${entry.method} for ${name}`);
  }

  /** First bytes of an entry without decompressing all of it (enough for ELF headers). */
  readHead(name: string, maxCompressed = 64 * 1024): Buffer | undefined {
    const entry = this.entries.get(name);
    if (!entry) return undefined;
    const raw = this.readAt(this.dataOffset(entry), Math.min(entry.compressedSize, maxCompressed));
    if (entry.method === 0) return raw;
    if (entry.method === 8) return zlib.inflateRawSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    throw new Error(`Unsupported ZIP compression method ${entry.method} for ${name}`);
  }

  /** Raw bytes in [start, end) of the archive file. */
  slice(start: number, end: number): Buffer {
    return this.readAt(start, Math.max(0, end - start));
  }
}

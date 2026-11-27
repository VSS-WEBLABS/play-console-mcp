const PT_LOAD = 1;
const PT_GNU_RELRO = 0x6474e552;
export const PAGE_16K = 0x4000;

export interface ElfInfo {
  bits: 32 | 64;
  /** Smallest PT_LOAD p_align; must be >= 16384 for 16 KB devices. */
  minLoadAlign: number | null;
  /** False when a GNU_RELRO range ends mid 16 KB page while sharing a LOAD segment (runtime crash risk). */
  relroAligned: boolean | null;
}

interface Segment {
  type: number;
  vaddr: number;
  memsz: number;
  align: number;
}

/** Reads the program headers of a little-endian ELF shared object. Returns undefined for non-ELF data. */
export function inspectElf(buf: Buffer): ElfInfo | undefined {
  if (buf.length < 52 || buf.readUInt32BE(0) !== 0x7f454c46 || buf[5] !== 1) return undefined;
  const is64 = buf[4] === 2;
  if (is64 && buf.length < 64) return undefined;
  const phoff = is64 ? Number(buf.readBigUInt64LE(0x20)) : buf.readUInt32LE(0x1c);
  const phentsize = buf.readUInt16LE(is64 ? 0x36 : 0x2a);
  const phnum = buf.readUInt16LE(is64 ? 0x38 : 0x2c);

  const segs: Segment[] = [];
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize;
    if (o + (is64 ? 56 : 32) > buf.length) break;
    segs.push(
      is64
        ? {
            type: buf.readUInt32LE(o),
            vaddr: Number(buf.readBigUInt64LE(o + 16)),
            memsz: Number(buf.readBigUInt64LE(o + 40)),
            align: Number(buf.readBigUInt64LE(o + 48)),
          }
        : { type: buf.readUInt32LE(o), vaddr: buf.readUInt32LE(o + 8), memsz: buf.readUInt32LE(o + 20), align: buf.readUInt32LE(o + 28) },
    );
  }
  const loads = segs.filter((s) => s.type === PT_LOAD);
  const relros = segs.filter((s) => s.type === PT_GNU_RELRO);
  return {
    bits: is64 ? 64 : 32,
    minLoadAlign: loads.length ? Math.min(...loads.map((s) => s.align)) : null,
    // Per developer.android.com/guide/practices/page-sizes: (VirtAddr + MemSiz) % 16 KB must be 0,
    // unless GNU_RELRO occupies its own LOAD segment.
    relroAligned: relros.length
      ? relros.every((r) => (r.vaddr + r.memsz) % PAGE_16K === 0 || loads.some((l) => l.vaddr === r.vaddr && l.memsz === r.memsz))
      : null,
  };
}

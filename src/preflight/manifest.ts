// Decoders for the two compiled AndroidManifest.xml formats:
//  - AAB: aapt2 protobuf XmlNode (frameworks/base/tools/aapt2/Resources.proto)
//  - APK: Android binary XML (ResXMLTree chunks)
// Both produce the same small element tree, which is all the preflight checks need.

export const ANDROID_NS = "http://schemas.android.com/apk/res/android";

export interface XmlAttr {
  ns: string;
  name: string;
  value: string;
  int?: number;
  bool?: boolean;
  resId?: number;
}

export interface XmlElement {
  name: string;
  attrs: XmlAttr[];
  children: XmlElement[];
}

export function attr(el: XmlElement, name: string, ns = ANDROID_NS): XmlAttr | undefined {
  return el.attrs.find((a) => a.name === name && (a.ns === ns || (ns === ANDROID_NS && a.ns === "" && a.resId !== undefined)));
}

export function attrString(el: XmlElement, name: string, ns = ANDROID_NS): string | undefined {
  const a = attr(el, name, ns);
  if (!a) return undefined;
  if (a.value) return a.value;
  if (a.int !== undefined) return String(a.int);
  if (a.bool !== undefined) return String(a.bool);
  return undefined;
}

export function attrInt(el: XmlElement, name: string, ns = ANDROID_NS): number | undefined {
  const a = attr(el, name, ns);
  if (!a) return undefined;
  if (a.int !== undefined) return a.int;
  const n = Number.parseInt(a.value, 10);
  return Number.isFinite(n) ? n : undefined;
}

export function attrBool(el: XmlElement, name: string, ns = ANDROID_NS): boolean | undefined {
  const a = attr(el, name, ns);
  if (!a) return undefined;
  if (a.bool !== undefined) return a.bool;
  if (a.value === "true") return true;
  if (a.value === "false") return false;
  return undefined;
}

export function* walk(el: XmlElement): Generator<XmlElement> {
  yield el;
  for (const c of el.children) yield* walk(c);
}

// ---------------------------------------------------------------- protobuf (AAB)

interface PbField {
  no: number;
  varint?: bigint;
  bytes?: Buffer;
}

export function* pbFields(buf: Buffer): Generator<PbField> {
  let pos = 0;
  const varint = (): bigint => {
    let result = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (pos >= buf.length || shift > 63n) throw new Error("Malformed protobuf varint");
      const b = buf[pos++];
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return result;
    }
  };
  while (pos < buf.length) {
    const key = varint();
    const no = Number(key >> 3n);
    switch (Number(key & 7n)) {
      case 0:
        yield { no, varint: varint() };
        break;
      case 1:
        pos += 8;
        break;
      case 2: {
        const len = Number(varint());
        if (pos + len > buf.length) throw new Error("Malformed protobuf length");
        yield { no, bytes: buf.subarray(pos, pos + len) };
        pos += len;
        break;
      }
      case 5:
        pos += 4;
        break;
      default:
        throw new Error("Unsupported protobuf wire type");
    }
  }
}

/** XmlNode { XmlElement element = 1; string text = 2; } */
export function decodeProtoXml(buf: Buffer): XmlElement | undefined {
  for (const f of pbFields(buf)) if (f.no === 1 && f.bytes) return decodeProtoElement(f.bytes);
  return undefined;
}

/** XmlElement { namespace_declaration = 1; namespace_uri = 2; name = 3; attribute = 4; child = 5 } */
function decodeProtoElement(buf: Buffer): XmlElement {
  const el: XmlElement = { name: "", attrs: [], children: [] };
  for (const f of pbFields(buf)) {
    if (!f.bytes) continue;
    if (f.no === 3) el.name = f.bytes.toString("utf8");
    else if (f.no === 4) el.attrs.push(decodeProtoAttr(f.bytes));
    else if (f.no === 5) {
      const child = decodeProtoXml(f.bytes);
      if (child) el.children.push(child);
    }
  }
  return el;
}

/** XmlAttribute { namespace_uri = 1; name = 2; value = 3; source = 4; resource_id = 5; compiled_item = 6 } */
function decodeProtoAttr(buf: Buffer): XmlAttr {
  const a: XmlAttr = { ns: "", name: "", value: "" };
  for (const f of pbFields(buf)) {
    if (f.no === 5 && f.varint !== undefined) a.resId = Number(f.varint);
    if (!f.bytes) continue;
    if (f.no === 1) a.ns = f.bytes.toString("utf8");
    else if (f.no === 2) a.name = f.bytes.toString("utf8");
    else if (f.no === 3) a.value = f.bytes.toString("utf8");
    else if (f.no === 6) decodeProtoItem(f.bytes, a);
  }
  return a;
}

/** Item { ref = 1; str = 2; ...; prim = 7 }  Primitive { int_decimal_value = 6; int_hexadecimal_value = 7; boolean_value = 8 } */
function decodeProtoItem(buf: Buffer, a: XmlAttr): void {
  for (const f of pbFields(buf)) {
    if (f.no === 7 && f.bytes) {
      for (const p of pbFields(f.bytes)) {
        if (p.varint === undefined) continue;
        if (p.no === 6) a.int = Number(BigInt.asIntN(32, p.varint));
        else if (p.no === 7) a.int = Number(BigInt.asUintN(32, p.varint));
        else if (p.no === 8) a.bool = p.varint !== 0n;
      }
    } else if (f.no === 2 && f.bytes && !a.value) {
      for (const s of pbFields(f.bytes)) if (s.no === 1 && s.bytes) a.value = s.bytes.toString("utf8");
    }
  }
}

/** bundletool BundleConfig -> optimizations(2) -> uncompress_native_libraries(2) -> {enabled(1), alignment(2)}; bundletool(1) -> version(2) */
export function decodeBundleConfig(buf: Buffer): { bundletoolVersion?: string; uncompressNativeLibs?: boolean; pageAlignment?: number } {
  const out: { bundletoolVersion?: string; uncompressNativeLibs?: boolean; pageAlignment?: number } = {};
  for (const f of pbFields(buf)) {
    if (f.no === 1 && f.bytes) {
      for (const b of pbFields(f.bytes)) if (b.no === 2 && b.bytes) out.bundletoolVersion = b.bytes.toString("utf8");
    } else if (f.no === 2 && f.bytes) {
      for (const o of pbFields(f.bytes)) {
        if (o.no !== 2 || !o.bytes) continue;
        out.uncompressNativeLibs ??= false;
        for (const u of pbFields(o.bytes)) {
          if (u.no === 1 && u.varint !== undefined) out.uncompressNativeLibs = u.varint !== 0n;
          if (u.no === 2 && u.varint !== undefined) out.pageAlignment = Number(u.varint);
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- binary XML (APK)

const RES_STRING_POOL_TYPE = 0x0001;
const RES_XML_TYPE = 0x0003;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const NO_INDEX = 0xffffffff;

// Well-known android: attribute ids, for APKs whose attribute name strings were stripped.
const ANDROID_ATTR_IDS: Record<number, string> = {
  0x01010003: "name",
  0x0101000f: "debuggable",
  0x01010010: "exported",
  0x01010024: "value",
  0x0101020c: "minSdkVersion",
  0x0101021b: "versionCode",
  0x0101021c: "versionName",
  0x01010270: "targetSdkVersion",
  0x0101028e: "required",
  0x01010272: "testOnly",
};

function readStringPool(buf: Buffer, start: number): string[] {
  const headerSize = buf.readUInt16LE(start + 2);
  const count = buf.readUInt32LE(start + 8);
  const utf8 = (buf.readUInt32LE(start + 16) & (1 << 8)) !== 0;
  const stringsStart = start + buf.readUInt32LE(start + 20);
  const strings: string[] = [];
  for (let i = 0; i < count; i++) {
    let p = stringsStart + buf.readUInt32LE(start + headerSize + i * 4);
    if (utf8) {
      p += buf[p] & 0x80 ? 2 : 1; // utf16 length, unused
      let len = buf[p++];
      if (len & 0x80) len = ((len & 0x7f) << 8) | buf[p++];
      strings.push(buf.toString("utf8", p, p + len));
    } else {
      let len = buf.readUInt16LE(p);
      p += 2;
      if (len & 0x8000) {
        len = ((len & 0x7fff) << 16) | buf.readUInt16LE(p);
        p += 2;
      }
      strings.push(buf.toString("utf16le", p, p + len * 2));
    }
  }
  return strings;
}

export function decodeBinaryXml(buf: Buffer): XmlElement | undefined {
  if (buf.length < 8 || buf.readUInt16LE(0) !== RES_XML_TYPE) return undefined;
  let strings: string[] = [];
  let resMap: number[] = [];
  const root: XmlElement = { name: "#root", attrs: [], children: [] };
  const stack: XmlElement[] = [root];
  const str = (i: number) => (i === NO_INDEX ? "" : (strings[i] ?? ""));

  for (let p = buf.readUInt16LE(2); p + 8 <= buf.length; ) {
    const type = buf.readUInt16LE(p);
    const size = buf.readUInt32LE(p + 4);
    if (size < 8) break;
    if (type === RES_STRING_POOL_TYPE) {
      strings = readStringPool(buf, p);
    } else if (type === RES_XML_RESOURCE_MAP_TYPE) {
      resMap = [];
      for (let q = p + buf.readUInt16LE(p + 2); q < p + size; q += 4) resMap.push(buf.readUInt32LE(q));
    } else if (type === RES_XML_START_ELEMENT_TYPE) {
      const ext = p + buf.readUInt16LE(p + 2); // ResXMLTree_attrExt
      const el: XmlElement = { name: str(buf.readUInt32LE(ext + 4)), attrs: [], children: [] };
      const attrStart = buf.readUInt16LE(ext + 8);
      const attrSize = buf.readUInt16LE(ext + 10);
      const attrCount = buf.readUInt16LE(ext + 12);
      for (let i = 0; i < attrCount; i++) {
        const a = ext + attrStart + i * attrSize;
        const nameIdx = buf.readUInt32LE(a + 4);
        const resId = resMap[nameIdx];
        const dataType = buf[a + 15];
        const data = buf.readUInt32LE(a + 16);
        const at: XmlAttr = { ns: str(buf.readUInt32LE(a)), name: str(nameIdx) || ANDROID_ATTR_IDS[resId] || "", value: str(buf.readUInt32LE(a + 8)) };
        if (resId !== undefined) at.resId = resId;
        if (dataType === 0x10) at.int = data | 0;
        else if (dataType === 0x11) at.int = data >>> 0;
        else if (dataType === 0x12) at.bool = data !== 0;
        el.attrs.push(at);
      }
      stack[stack.length - 1].children.push(el);
      stack.push(el);
    } else if (type === RES_XML_END_ELEMENT_TYPE) {
      if (stack.length > 1) stack.pop();
    }
    p += size;
  }
  return root.children[0];
}

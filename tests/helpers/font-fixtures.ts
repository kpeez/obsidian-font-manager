import { brotliCompressSync, deflateSync } from "node:zlib";

export interface SyntheticAxisSpec {
  readonly tag: string;
  readonly min: number;
  readonly default: number;
  readonly max: number;
  readonly nameId?: number;
}

export interface SyntheticFontSpec {
  readonly flavor?: "ttf" | "otf";
  readonly familyName: string;
  readonly subfamilyName?: string;
  readonly typographicFamily?: string;
  readonly typographicSubfamily?: string;
  readonly fullName?: string;
  readonly postScriptName?: string;
  readonly weightClass?: number;
  readonly widthClass?: number;
  readonly fsSelection?: number;
  readonly macStyle?: number;
  readonly isFixedPitch?: boolean;
  readonly panoseProportion?: number;
  readonly axes?: readonly SyntheticAxisSpec[];
  readonly useMacRecordsOnly?: boolean;
}

function encodeUtf16Be(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes[i * 2] = (code >> 8) & 0xff;
    bytes[i * 2 + 1] = code & 0xff;
  }
  return bytes;
}

function encodeAscii(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i) & 0x7f;
  }
  return bytes;
}

function pad4(data: Uint8Array): Uint8Array {
  const remainder = data.length % 4;
  if (remainder === 0) {
    return data;
  }
  const padded = new Uint8Array(data.length + (4 - remainder));
  padded.set(data);
  return padded;
}

function computeChecksum(data: Uint8Array): number {
  const padded = pad4(data);
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) {
    sum = (sum + view.getUint32(i, false)) >>> 0;
  }
  return sum;
}

function buildNameTable(spec: SyntheticFontSpec): Uint8Array {
  const entries: Array<{ nameId: number; value: string }> = [
    { nameId: 1, value: spec.familyName },
    { nameId: 2, value: spec.subfamilyName ?? "Regular" },
    {
      nameId: 4,
      value: spec.fullName ?? `${spec.familyName} ${spec.subfamilyName ?? "Regular"}`
    },
    {
      nameId: 6,
      value:
        spec.postScriptName ??
        `${spec.familyName.replace(/\s+/g, "")}-${(spec.subfamilyName ?? "Regular").replace(/\s+/g, "")}`
    }
  ];
  if (spec.typographicFamily !== undefined) {
    entries.push({ nameId: 16, value: spec.typographicFamily });
  }
  if (spec.typographicSubfamily !== undefined) {
    entries.push({ nameId: 17, value: spec.typographicSubfamily });
  }

  const encoded = entries.map((entry) => ({
    ...entry,
    bytes: spec.useMacRecordsOnly ? encodeAscii(entry.value) : encodeUtf16Be(entry.value),
    platformId: spec.useMacRecordsOnly ? 1 : 3,
    encodingId: spec.useMacRecordsOnly ? 0 : 1,
    languageId: spec.useMacRecordsOnly ? 0 : 0x0409
  }));

  const headerSize = 6 + encoded.length * 12;
  const totalStringBytes = encoded.reduce((acc, item) => acc + item.bytes.length, 0);
  const out = new Uint8Array(headerSize + totalStringBytes);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0, false);
  view.setUint16(2, encoded.length, false);
  view.setUint16(4, headerSize, false);

  let stringCursor = 0;
  encoded.forEach((item, index) => {
    const recOffset = 6 + index * 12;
    view.setUint16(recOffset, item.platformId, false);
    view.setUint16(recOffset + 2, item.encodingId, false);
    view.setUint16(recOffset + 4, item.languageId, false);
    view.setUint16(recOffset + 6, item.nameId, false);
    view.setUint16(recOffset + 8, item.bytes.length, false);
    view.setUint16(recOffset + 10, stringCursor, false);
    out.set(item.bytes, headerSize + stringCursor);
    stringCursor += item.bytes.length;
  });

  return out;
}

function buildOs2Table(spec: SyntheticFontSpec): Uint8Array {
  const out = new Uint8Array(96);
  const view = new DataView(out.buffer);
  view.setUint16(0, 4, false);
  view.setUint16(4, spec.weightClass ?? 400, false);
  view.setUint16(6, spec.widthClass ?? 5, false);
  if (spec.panoseProportion !== undefined) {
    out[32 + 3] = spec.panoseProportion;
  }
  view.setUint16(62, spec.fsSelection ?? 0x0040, false);
  return out;
}

function buildHeadTable(spec: SyntheticFontSpec): Uint8Array {
  const out = new Uint8Array(54);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x00010000, false);
  view.setUint32(12, 0x5f0f3cf5, false);
  view.setUint16(18, 1000, false);
  view.setUint16(44, spec.macStyle ?? 0, false);
  return out;
}

function buildPostTable(spec: SyntheticFontSpec): Uint8Array {
  const out = new Uint8Array(32);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x00030000, false);
  view.setUint32(12, spec.isFixedPitch ? 1 : 0, false);
  return out;
}

function buildFvarTable(axes: readonly SyntheticAxisSpec[]): Uint8Array {
  const headerSize = 16;
  const axisSize = 20;
  const out = new Uint8Array(headerSize + axes.length * axisSize);
  const view = new DataView(out.buffer);
  view.setUint16(0, 1, false);
  view.setUint16(2, 0, false);
  view.setUint16(4, headerSize, false);
  view.setUint16(6, 2, false);
  view.setUint16(8, axes.length, false);
  view.setUint16(10, axisSize, false);
  view.setUint16(12, 0, false);
  view.setUint16(14, 4 + axes.length * 4, false);

  axes.forEach((axis, index) => {
    const base = headerSize + index * axisSize;
    for (let i = 0; i < 4; i += 1) {
      out[base + i] = axis.tag.charCodeAt(i) & 0x7f;
    }
    view.setInt32(base + 4, Math.round(axis.min * 65536), false);
    view.setInt32(base + 8, Math.round(axis.default * 65536), false);
    view.setInt32(base + 12, Math.round(axis.max * 65536), false);
    view.setUint16(base + 16, 0, false);
    view.setUint16(base + 18, axis.nameId ?? 256 + index, false);
  });

  return out;
}

function buildTables(spec: SyntheticFontSpec): Array<{ tag: string; data: Uint8Array }> {
  const tables: Array<{ tag: string; data: Uint8Array }> = [
    { tag: "OS/2", data: buildOs2Table(spec) },
    { tag: "head", data: buildHeadTable(spec) },
    { tag: "name", data: buildNameTable(spec) },
    { tag: "post", data: buildPostTable(spec) }
  ];
  if (spec.axes && spec.axes.length > 0) {
    tables.push({ tag: "fvar", data: buildFvarTable(spec.axes) });
  }
  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  return tables;
}

export function buildSyntheticSfnt(spec: SyntheticFontSpec): Uint8Array {
  const tables = buildTables(spec);
  const headerSize = 12 + tables.length * 16;
  const paddedTables = tables.map((table) => ({
    ...table,
    padded: pad4(table.data)
  }));
  const totalSize = headerSize + paddedTables.reduce((sum, item) => sum + item.padded.length, 0);
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  if (spec.flavor === "otf") {
    out.set(encodeAscii("OTTO"), 0);
  } else {
    view.setUint32(0, 0x00010000, false);
  }
  view.setUint16(4, tables.length, false);

  let dataOffset = headerSize;
  paddedTables.forEach((table, index) => {
    const dirOffset = 12 + index * 16;
    out.set(encodeAscii(table.tag), dirOffset);
    view.setUint32(dirOffset + 4, computeChecksum(table.data), false);
    view.setUint32(dirOffset + 8, dataOffset, false);
    view.setUint32(dirOffset + 12, table.data.length, false);
    out.set(table.padded, dataOffset);
    dataOffset += table.padded.length;
  });

  return out;
}

const WOFF2_KNOWN_TAGS: readonly string[] = [
  "cmap",
  "head",
  "hhea",
  "hmtx",
  "maxp",
  "name",
  "OS/2",
  "post",
  "cvt ",
  "fpgm",
  "glyf",
  "loca",
  "prep",
  "CFF ",
  "VORG",
  "EBDT",
  "EBLC",
  "gasp",
  "hdmx",
  "kern",
  "LTSH",
  "PCLT",
  "VDMX",
  "vhea",
  "vmtx",
  "BASE",
  "GDEF",
  "GPOS",
  "GSUB",
  "EBSC",
  "JSTF",
  "MATH",
  "CBDT",
  "CBLC",
  "COLR",
  "CPAL",
  "SVG ",
  "sbix",
  "acnt",
  "avar",
  "bdat",
  "bloc",
  "bsln",
  "cvar",
  "fdsc",
  "feat",
  "fmtx",
  "fvar",
  "gvar",
  "hsty",
  "just",
  "lcar",
  "mort",
  "morx",
  "opbd",
  "prop",
  "trak",
  "Zapf",
  "Silf",
  "Glat",
  "Gloc",
  "Feat",
  "Sill"
];

function encodeBase128(value: number): Uint8Array {
  if (value === 0) {
    return new Uint8Array([0]);
  }
  const chunks: number[] = [];
  let remaining = value;
  while (remaining > 0) {
    chunks.unshift(remaining & 0x7f);
    remaining = Math.floor(remaining / 128);
  }
  chunks.forEach((chunk, index) => {
    chunks[index] = index < chunks.length - 1 ? chunk | 0x80 : chunk;
  });
  return new Uint8Array(chunks);
}

export interface SyntheticWoff2Options {
  readonly explicitNameTag?: boolean;
}

export function buildSyntheticWoff2(
  spec: SyntheticFontSpec,
  options?: SyntheticWoff2Options
): Uint8Array {
  const tables = buildTables(spec);
  const directoryChunks: Uint8Array[] = [];
  const payloadChunks: Uint8Array[] = [];
  for (const table of tables) {
    const explicit = options?.explicitNameTag === true && table.tag === "name";
    const tagIndex = explicit ? 63 : WOFF2_KNOWN_TAGS.indexOf(table.tag);
    if (tagIndex < 0) {
      throw new Error(`no WOFF2 known-tag index for ${table.tag}`);
    }
    const chunkParts: Uint8Array[] = [new Uint8Array([tagIndex])];
    if (explicit) {
      chunkParts.push(encodeAscii(table.tag));
    }
    chunkParts.push(encodeBase128(table.data.length));
    const chunkLength = chunkParts.reduce((sum, part) => sum + part.length, 0);
    const chunk = new Uint8Array(chunkLength);
    let cursor = 0;
    for (const part of chunkParts) {
      chunk.set(part, cursor);
      cursor += part.length;
    }
    directoryChunks.push(chunk);
    payloadChunks.push(table.data);
  }
  const directoryLength = directoryChunks.reduce((sum, part) => sum + part.length, 0);
  const payloadLength = payloadChunks.reduce((sum, part) => sum + part.length, 0);
  const uncompressed = new Uint8Array(payloadLength);
  {
    let cursor = 0;
    for (const part of payloadChunks) {
      uncompressed.set(part, cursor);
      cursor += part.length;
    }
  }
  const compressed = new Uint8Array(brotliCompressSync(uncompressed));
  const totalSize = 48 + directoryLength + compressed.length;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  out.set(encodeAscii("wOF2"), 0);
  if (spec.flavor === "otf") {
    out.set(encodeAscii("OTTO"), 4);
  } else {
    view.setUint32(4, 0x00010000, false);
  }
  view.setUint32(8, totalSize, false);
  view.setUint16(12, tables.length, false);
  const totalSfntSize =
    12 + tables.length * 16 + tables.reduce((sum, item) => sum + pad4(item.data).length, 0);
  view.setUint32(16, totalSfntSize, false);
  view.setUint32(20, compressed.length, false);
  view.setUint16(24, 1, false);

  let cursor = 48;
  for (const chunk of directoryChunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  out.set(compressed, cursor);
  return out;
}

export function buildSyntheticTtc(specs: readonly SyntheticFontSpec[]): Uint8Array {
  const faces = specs.map((spec) => buildSyntheticSfnt(spec));
  const headerLength = 12 + faces.length * 4;
  const totalSize = headerLength + faces.reduce((sum, face) => sum + face.length, 0);
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  out.set(encodeAscii("ttcf"), 0);
  view.setUint32(4, 0x00010000, false);
  view.setUint32(8, faces.length, false);
  let cursor = headerLength;
  faces.forEach((face, index) => {
    view.setUint32(12 + index * 4, cursor, false);
    out.set(face, cursor);
    const numTables = view.getUint16(cursor + 4, false);
    for (let t = 0; t < numTables; t += 1) {
      const offsetPos = cursor + 12 + t * 16 + 8;
      const relOffset = view.getUint32(offsetPos, false);
      view.setUint32(offsetPos, cursor + relOffset, false);
    }
    cursor += face.length;
  });
  return out;
}

export function buildSyntheticWoff(spec: SyntheticFontSpec): Uint8Array {
  const tables = buildTables(spec);
  const compressed = tables.map((table) => {
    const deflated = new Uint8Array(deflateSync(table.data));
    const useCompressed = deflated.length < table.data.length;
    const payload = useCompressed ? deflated : table.data;
    return {
      tag: table.tag,
      origLength: table.data.length,
      compLength: payload.length,
      origChecksum: computeChecksum(table.data),
      padded: pad4(payload)
    };
  });

  const headerSize = 44;
  const dirSize = compressed.length * 20;
  const totalSize =
    headerSize + dirSize + compressed.reduce((sum, item) => sum + item.padded.length, 0);
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  out.set(encodeAscii("wOFF"), 0);
  if (spec.flavor === "otf") {
    out.set(encodeAscii("OTTO"), 4);
  } else {
    view.setUint32(4, 0x00010000, false);
  }
  view.setUint32(8, totalSize, false);
  view.setUint16(12, compressed.length, false);
  view.setUint16(14, 0, false);
  const totalSfntSize =
    12 + tables.length * 16 + tables.reduce((sum, item) => sum + pad4(item.data).length, 0);
  view.setUint32(16, totalSfntSize, false);

  let dataOffset = headerSize + dirSize;
  compressed.forEach((table, index) => {
    const dirOffset = headerSize + index * 20;
    out.set(encodeAscii(table.tag), dirOffset);
    view.setUint32(dirOffset + 4, dataOffset, false);
    view.setUint32(dirOffset + 8, table.compLength, false);
    view.setUint32(dirOffset + 12, table.origLength, false);
    view.setUint32(dirOffset + 16, table.origChecksum, false);
    out.set(table.padded, dataOffset);
    dataOffset += table.padded.length;
  });

  return out;
}

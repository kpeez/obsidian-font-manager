import type {
  AxisRangeSpec,
  FilenameGuess,
  FontFormat,
  FontStyle,
  FontVariationState,
  ParsedFaceData,
  RawFontTableData,
  SliceReader,
  VariableAxesSpec
} from "../types";
import { loadZlib } from "./node-gate";

export const PARSER_VERSION = "1";

const KNOWN_WOFF2_TAGS: readonly string[] = [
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

const MAX_WOFF2_DECOMPRESSED = 64 * 1024 * 1024;
const SFNT_HEAD_SLICE = 4096;

const WIDTH_CLASS_MAP: Readonly<Record<number, number>> = {
  1: 50,
  2: 62.5,
  3: 75,
  4: 87.5,
  5: 100,
  6: 112.5,
  7: 125,
  8: 150,
  9: 200
};

const WEIGHT_WORDS: Readonly<Record<string, number>> = {
  thin: 100,
  extralight: 200,
  light: 300,
  regular: 400,
  roman: 400,
  normal: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
  extrabold: 800,
  black: 900
};

const KNOWN_ACRONYMS: ReadonlySet<string> = new Set(["IBM", "DM", "SF", "NF"]);

const EMPTY_RAW: RawFontTableData = {
  nameId16: null,
  nameId1: null,
  nameId2: null,
  nameId4: null,
  nameId17: null,
  postScriptName: null,
  variationsPostScriptPrefix: null,
  usWeightClass: null,
  usWidthClass: null,
  fsSelection: null,
  macStyle: null,
  isFixedPitch: null,
  panoseProportion: null
};

function viewOf(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function u16(data: Uint8Array, offset: number): number {
  return viewOf(data).getUint16(offset, false);
}

function u32(data: Uint8Array, offset: number): number {
  return viewOf(data).getUint32(offset, false);
}

function i32(data: Uint8Array, offset: number): number {
  return viewOf(data).getInt32(offset, false);
}

function asciiTag(data: Uint8Array, offset: number): string {
  let out = "";
  for (let i = 0; i < 4; i += 1) {
    const byte = data[offset + i];
    out += byte === undefined ? "?" : String.fromCharCode(byte);
  }
  return out;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function normalizeNameText(text: string): string | null {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > 0 ? collapsed : null;
}

const MAC_ROMAN_HIGH: readonly number[] = [
  0x00c4, 0x00c5, 0x00c7, 0x00c9, 0x00d1, 0x00d6, 0x00dc, 0x00e1, 0x00e0, 0x00e2, 0x00e4, 0x00e3, 0x00e5, 0x00e7,
  0x00e9, 0x00e8, 0x00ea, 0x00eb, 0x00ed, 0x00ec, 0x00ee, 0x00ef, 0x00f1, 0x00f3, 0x00f2, 0x00f4, 0x00f6, 0x00f5,
  0x00fa, 0x00f9, 0x00fb, 0x00fc, 0x2020, 0x00b0, 0x00a2, 0x00a3, 0x00a7, 0x2022, 0x00b6, 0x00df, 0x00ae, 0x00a9,
  0x2122, 0x00b4, 0x00a8, 0x2260, 0x00c6, 0x00d8, 0x221e, 0x00b1, 0x2264, 0x2265, 0x00a5, 0x00b5, 0x2202, 0x2211,
  0x220f, 0x03c0, 0x222b, 0x00aa, 0x00ba, 0x03a9, 0x00e6, 0x00f8, 0x00bf, 0x00a1, 0x00ac, 0x221a, 0x0192, 0x2248,
  0x2206, 0x00ab, 0x00bb, 0x2026, 0x00a0, 0x00c0, 0x00c3, 0x00d5, 0x0152, 0x0153, 0x2013, 0x2014, 0x201c, 0x201d,
  0x2018, 0x2019, 0x00f7, 0x25ca, 0x00ff, 0x0178, 0x2044, 0x20ac, 0x2039, 0x203a, 0xfb01, 0xfb02, 0x2021, 0x00b7,
  0x201a, 0x201e, 0x2030, 0x00c2, 0x00ca, 0x00c1, 0x00cb, 0x00c8, 0x00cd, 0x00ce, 0x00cf, 0x00cc, 0x00d3, 0x00d4,
  0xf8ff, 0x00d2, 0x00da, 0x00db, 0x00d9, 0x0131, 0x02c6, 0x02dc, 0x00af, 0x02d8, 0x02d9, 0x02da, 0x00b8, 0x02dd,
  0x02db, 0x02c7
];

function decodeUtf16Be(view: DataView, start: number, length: number): string {
  let out = "";
  const end = start + length;
  for (let i = start; i + 1 < end; i += 2) {
    out += String.fromCharCode(view.getUint16(i, false));
  }
  return out;
}

function decodeMacRoman(data: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let i = start; i < start + length; i += 1) {
    const byte = data[i];
    if (byte === undefined) {
      break;
    }
    if (byte < 128) {
      out += String.fromCharCode(byte);
    } else {
      const mapped = MAC_ROMAN_HIGH[byte - 128];
      out += String.fromCharCode(mapped ?? byte);
    }
  }
  return out;
}

const NAME_IDS: readonly number[] = [1, 2, 4, 6, 16, 17, 25];

function parseNameTable(data: Uint8Array | null): Map<number, string> {
  const values = new Map<number, string>();
  if (data === null || data.length < 6) {
    return values;
  }
  const view = viewOf(data);
  const count = view.getUint16(2, false);
  const stringOffset = view.getUint16(4, false);
  const bestScore = new Map<number, number>();
  for (let i = 0; i < count; i += 1) {
    const rec = 6 + i * 12;
    if (rec + 12 > data.length) {
      break;
    }
    const platformId = view.getUint16(rec, false);
    const languageId = view.getUint16(rec + 4, false);
    const nameId = view.getUint16(rec + 6, false);
    const length = view.getUint16(rec + 8, false);
    const offset = view.getUint16(rec + 10, false);
    if (!NAME_IDS.includes(nameId)) {
      continue;
    }
    let score: number;
    if (platformId === 3 && languageId === 0x0409) {
      score = 100;
    } else if (platformId === 3) {
      score = 90;
    } else if (platformId === 0) {
      score = 80;
    } else if (platformId === 1) {
      score = 70;
    } else {
      continue;
    }
    const previous = bestScore.get(nameId);
    if (previous !== undefined && previous >= score) {
      continue;
    }
    const start = stringOffset + offset;
    if (start < 0 || start + length > data.length) {
      continue;
    }
    const decoded =
      platformId === 1 ? decodeMacRoman(data, start, length) : decodeUtf16Be(view, start, length);
    const normalized = normalizeNameText(decoded);
    if (normalized === null) {
      continue;
    }
    bestScore.set(nameId, score);
    values.set(nameId, normalized);
  }
  return values;
}

interface Os2Fields {
  readonly usWeightClass: number | null;
  readonly usWidthClass: number | null;
  readonly fsSelection: number | null;
  readonly panoseProportion: number | null;
}

function parseOs2Table(data: Uint8Array | null): Os2Fields {
  const empty: Os2Fields = {
    usWeightClass: null,
    usWidthClass: null,
    fsSelection: null,
    panoseProportion: null
  };
  if (data === null) {
    return empty;
  }
  const view = viewOf(data);
  return {
    usWeightClass: data.length >= 6 ? view.getUint16(4, false) : null,
    usWidthClass: data.length >= 8 ? view.getUint16(6, false) : null,
    panoseProportion: data.length > 35 ? view.getUint8(35) : null,
    fsSelection: data.length >= 64 ? view.getUint16(62, false) : null
  };
}

function parseHeadTable(data: Uint8Array | null): number | null {
  if (data === null || data.length < 46) {
    return null;
  }
  return u16(data, 44);
}

function parsePostTable(data: Uint8Array | null): boolean | null {
  if (data === null || data.length < 16) {
    return null;
  }
  return u32(data, 12) !== 0;
}

interface MutableAxes {
  wght?: AxisRangeSpec;
  wdth?: AxisRangeSpec;
  opsz?: AxisRangeSpec;
  ital?: AxisRangeSpec;
  slnt?: AxisRangeSpec;
  readonly custom: Record<string, AxisRangeSpec>;
}

function parseFvarTable(data: Uint8Array | null): VariableAxesSpec | null {
  if (data === null || data.length < 16) {
    return null;
  }
  const axesArrayOffset = u16(data, 4);
  const axisCount = u16(data, 8);
  const givenAxisSize = u16(data, 10);
  const axisSize = givenAxisSize >= 20 ? givenAxisSize : 20;
  if (axisCount === 0) {
    return null;
  }
  const spec: MutableAxes = { custom: {} };
  let collected = 0;
  for (let i = 0; i < axisCount; i += 1) {
    const base = axesArrayOffset + i * axisSize;
    if (base + 16 > data.length) {
      break;
    }
    const tag = asciiTag(data, base);
    const range: AxisRangeSpec = {
      min: i32(data, base + 4) / 65536,
      default: i32(data, base + 8) / 65536,
      max: i32(data, base + 12) / 65536
    };
    switch (tag) {
      case "wght":
        spec.wght = range;
        break;
      case "wdth":
        spec.wdth = range;
        break;
      case "opsz":
        spec.opsz = range;
        break;
      case "ital":
        spec.ital = range;
        break;
      case "slnt":
        spec.slnt = range;
        break;
      default:
        spec.custom[tag] = range;
        break;
    }
    collected += 1;
  }
  return collected > 0 ? spec : null;
}

function isUpperAscii(ch: string): boolean {
  return ch >= "A" && ch <= "Z";
}

function isLowerAscii(ch: string): boolean {
  return ch >= "a" && ch <= "z";
}

function isDigitAscii(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isLetterAscii(ch: string): boolean {
  return isUpperAscii(ch) || isLowerAscii(ch);
}

function camelSplit(segment: string): string[] {
  if (segment.length === 0) {
    return [];
  }
  const chars = [...segment];
  const tokens: string[] = [];
  let start = 0;
  for (let i = 1; i < chars.length; i += 1) {
    const prev = chars[i - 1] ?? "";
    const cur = chars[i] ?? "";
    const next = i + 1 < chars.length ? (chars[i + 1] ?? "") : "";
    let boundary = false;
    if ((isLowerAscii(prev) || isDigitAscii(prev)) && isUpperAscii(cur)) {
      boundary = true;
    } else if (isUpperAscii(prev) && isUpperAscii(cur) && next.length > 0 && isLowerAscii(next)) {
      boundary = true;
    } else if (isLetterAscii(prev) && isDigitAscii(cur)) {
      boundary = true;
    } else if (isDigitAscii(prev) && isLetterAscii(cur)) {
      boundary = true;
    }
    if (boundary) {
      tokens.push(chars.slice(start, i).join(""));
      start = i;
    }
  }
  tokens.push(chars.slice(start).join(""));
  return tokens.filter((token) => token.length > 0);
}

function wordTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const piece of text.split(/[^A-Za-z0-9]+/)) {
    if (piece.length > 0) {
      tokens.push(...camelSplit(piece));
    }
  }
  return tokens;
}

function weightCombo(prevLower: string, lower: string): number | null {
  if (prevLower === "extra" && lower === "bold") {
    return 800;
  }
  if (prevLower === "extra" && lower === "light") {
    return 200;
  }
  if (prevLower === "semi" && lower === "bold") {
    return 600;
  }
  return null;
}

function weightFromTexts(texts: readonly (string | null)[]): number | null {
  for (const text of texts) {
    if (text === null) {
      continue;
    }
    const tokens = wordTokens(text).map((token) => token.toLowerCase());
    for (let i = 0; i < tokens.length; i += 1) {
      const current = tokens[i] ?? "";
      const next = i + 1 < tokens.length ? (tokens[i + 1] ?? "") : "";
      const combo = weightCombo(current, next);
      if (combo !== null) {
        return combo;
      }
      const single = WEIGHT_WORDS[current];
      if (single !== undefined) {
        return single;
      }
    }
  }
  return null;
}

function styleWordFromTexts(texts: readonly (string | null)[]): FontStyle | null {
  for (const text of texts) {
    if (text === null) {
      continue;
    }
    const tokens = wordTokens(text).map((token) => token.toLowerCase());
    if (tokens.includes("italic")) {
      return { kind: "italic" };
    }
    if (tokens.includes("oblique")) {
      return { kind: "oblique", angleDeg: null };
    }
  }
  return null;
}

function ptTokenFromTexts(texts: readonly (string | null)[]): number | null {
  for (const text of texts) {
    if (text === null) {
      continue;
    }
    const match = /(\d+(?:\.\d+)?)pt/i.exec(text);
    if (match !== null) {
      const first = match[1];
      if (first !== undefined) {
        const value = Number.parseFloat(first);
        if (Number.isFinite(value)) {
          return value;
        }
      }
    }
  }
  return null;
}

const LABEL_DROP_WORDS: ReadonlySet<string> = new Set([
  ...Object.keys(WEIGHT_WORDS),
  "italic",
  "oblique",
  "extra",
  "semi",
  "ultra",
  "demi"
]);

function labelFromText(text: string | null): string | null {
  if (text === null) {
    return null;
  }
  const withoutPt = text.replace(/\d+(?:\.\d+)?pt\b/gi, " ");
  const tokens = withoutPt.split(/\s+/).filter(Boolean);
  const kept = tokens.filter((token) => {
    if (/^\d+pt$/i.test(token)) {
      return false;
    }
    const pieces = camelSplit(token);
    return !pieces.every((piece) => LABEL_DROP_WORDS.has(piece.toLowerCase()));
  });
  const joined = kept.join(" ").replace(/\s+/g, " ").trim();
  return joined.length > 0 ? joined : null;
}

function widthClassToStretch(widthClass: number | null): number | null {
  if (widthClass === null) {
    return null;
  }
  return WIDTH_CLASS_MAP[widthClass] ?? null;
}

function resolveStyle(raw: RawFontTableData, axes: VariableAxesSpec | null, guess: FilenameGuess): FontStyle {
  if (axes !== null) {
    if (axes.ital !== undefined) {
      return axes.ital.default >= 0.5 ? { kind: "italic" } : { kind: "normal" };
    }
    if (axes.slnt !== undefined) {
      return axes.slnt.default < 0
        ? { kind: "oblique", angleDeg: Math.abs(axes.slnt.default) }
        : { kind: "normal" };
    }
  }
  const fsSelection = raw.fsSelection;
  if (fsSelection !== null) {
    if ((fsSelection & 0x0001) !== 0) {
      return { kind: "italic" };
    }
    if (fsSelection & 0x0200) {
      return { kind: "oblique", angleDeg: null };
    }
  }
  if (raw.macStyle !== null && (raw.macStyle & 0x0002) !== 0) {
    return { kind: "italic" };
  }
  const wordStyle = styleWordFromTexts([raw.nameId2, raw.nameId17]);
  if (wordStyle !== null) {
    return wordStyle;
  }
  return guess.style;
}

interface TableBytes {
  readonly name: Uint8Array | null;
  readonly os2: Uint8Array | null;
  readonly head: Uint8Array | null;
  readonly fvar: Uint8Array | null;
  readonly post: Uint8Array | null;
}

function axesFromGuessAxes(tags: readonly string[]): VariableAxesSpec {
  // Placeholder zero ranges: a legal axes spec that shadows no static face.
  const spec: MutableAxes = { custom: {} };
  for (const tag of tags) {
    const range: AxisRangeSpec = { min: 0, max: 0, default: 0 };
    switch (tag) {
      case "wght":
        spec.wght = range;
        break;
      case "wdth":
        spec.wdth = range;
        break;
      case "opsz":
        spec.opsz = range;
        break;
      case "ital":
        spec.ital = range;
        break;
      case "slnt":
        spec.slnt = range;
        break;
      default:
        spec.custom[tag] = range;
        break;
    }
  }
  return spec;
}

function fallbackFace(
  guess: FilenameGuess,
  format: FontFormat,
  ttcIndex: number | null,
  parseError: string
): ParsedFaceData {
  const variation: FontVariationState = guess.isVariable
    ? { isVariable: true, axes: axesFromGuessAxes(guess.variableAxes) }
    : { isVariable: false, axes: null };
  return {
    ...variation,
    format,
    ttcIndex,
    instance: {
      weight: guess.weight ?? 400,
      style: guess.style,
      stretchPercent: guess.stretchPercent ?? 100,
      opticalSize: guess.opticalSize,
      subfamilyLabel: guess.subfamilyLabel
    },
    raw: EMPTY_RAW,
    isMonospace: guess.isMonospace,
    metadataSource: "filename",
    filenameGuess: guess,
    parseError
  };
}

function buildFace(
  tables: TableBytes,
  guess: FilenameGuess,
  format: FontFormat,
  ttcIndex: number | null,
  structuralError?: string
): ParsedFaceData {
  let nameValues = new Map<number, string>();
  try {
    nameValues = parseNameTable(tables.name);
  } catch {
    nameValues = new Map<number, string>();
  }
  let os2 = parseOs2Table(null);
  try {
    os2 = parseOs2Table(tables.os2);
  } catch {
    os2 = parseOs2Table(null);
  }
  let macStyle: number | null = null;
  try {
    macStyle = parseHeadTable(tables.head);
  } catch {
    macStyle = null;
  }
  let isFixedPitch: boolean | null = null;
  try {
    isFixedPitch = parsePostTable(tables.post);
  } catch {
    isFixedPitch = null;
  }
  let axes: VariableAxesSpec | null = null;
  try {
    axes = parseFvarTable(tables.fvar);
  } catch {
    axes = null;
  }

  const getName = (id: number): string | null => nameValues.get(id) ?? null;
  const raw: RawFontTableData = {
    nameId16: getName(16),
    nameId1: getName(1),
    nameId2: getName(2),
    nameId4: getName(4),
    nameId17: getName(17),
    postScriptName: getName(6),
    variationsPostScriptPrefix: getName(25),
    usWeightClass: os2.usWeightClass,
    usWidthClass: os2.usWidthClass,
    fsSelection: os2.fsSelection,
    macStyle,
    isFixedPitch,
    panoseProportion: os2.panoseProportion
  };

  const nameParsed = nameValues.size > 0;
  const os2Parsed = os2.usWeightClass !== null;
  if (!nameParsed && !os2Parsed) {
    return fallbackFace(guess, format, ttcIndex, structuralError ?? "no-metadata-tables");
  }

  const os2Weight =
    raw.usWeightClass !== null && raw.usWeightClass > 0 ? raw.usWeightClass : null;
  const wordWeight = weightFromTexts([raw.nameId2, raw.nameId17]);
  const style = resolveStyle(raw, axes, guess);
  const stretchFromClass = widthClassToStretch(raw.usWidthClass);
  let weight: number;
  let stretchPercent: number;
  let opticalSize: number | null;
  if (axes !== null) {
    weight = axes.wght?.default ?? os2Weight ?? guess.weight ?? wordWeight ?? 400;
    stretchPercent = axes.wdth?.default ?? stretchFromClass ?? guess.stretchPercent ?? 100;
    opticalSize =
      axes.opsz?.default ??
      ptTokenFromTexts([raw.nameId16, raw.nameId1, raw.nameId17, raw.nameId2]) ??
      guess.opticalSize;
  } else {
    weight = os2Weight ?? wordWeight ?? guess.weight ?? 400;
    stretchPercent = stretchFromClass ?? guess.stretchPercent ?? 100;
    opticalSize =
      ptTokenFromTexts([raw.nameId16, raw.nameId1, raw.nameId17]) ?? guess.opticalSize;
  }

  const subfamilyLabel =
    labelFromText(raw.nameId17) ?? labelFromText(raw.nameId2) ?? guess.subfamilyLabel;

  const variation: FontVariationState =
    axes !== null ? { isVariable: true, axes } : { isVariable: false, axes: null };

  return {
    ...variation,
    format,
    ttcIndex,
    instance: {
      weight,
      style,
      stretchPercent,
      opticalSize,
      subfamilyLabel
    },
    raw,
    isMonospace: isFixedPitch === true || raw.panoseProportion === 9 || guess.isMonospace,
    metadataSource: "binary",
    filenameGuess: guess
  };
}

async function readTableSlice(
  reader: SliceReader,
  absoluteOffset: number,
  length: number
): Promise<Uint8Array | null> {
  if (length < 0 || absoluteOffset < 0 || absoluteOffset + length > reader.size) {
    return null;
  }
  try {
    return await reader.readSlice(absoluteOffset, length);
  } catch {
    return null;
  }
}

function isSfntFlavor(head: Uint8Array): boolean {
  if (head.length < 4) {
    return false;
  }
  const first = head[0] ?? 0;
  const second = head[1] ?? 0;
  const third = head[2] ?? 0;
  const fourth = head[3] ?? 0;
  if (first === 0 && second === 1 && third === 0 && fourth === 0) {
    return true;
  }
  const tag = asciiTag(head, 0);
  return tag === "OTTO" || tag === "true" || tag === "typ1";
}

async function parseSfntFace(
  reader: SliceReader,
  baseOffset: number,
  guess: FilenameGuess,
  format: FontFormat,
  ttcIndex: number | null
): Promise<ParsedFaceData> {
  const remaining = reader.size - baseOffset;
  if (remaining < 12) {
    throw new Error("sfnt-truncated");
  }
  const headLength = Math.min(remaining, SFNT_HEAD_SLICE);
  let head = await reader.readSlice(baseOffset, headLength);
  if (head.length < 12) {
    throw new Error("sfnt-truncated");
  }
  if (!isSfntFlavor(head)) {
    throw new Error("bad-sfnt-flavor");
  }
  const numTables = u16(head, 4);
  const directoryBytes = 12 + numTables * 16;
  if (directoryBytes > head.length) {
    if (directoryBytes > remaining) {
      throw new Error("sfnt-truncated");
    }
    head = await reader.readSlice(baseOffset, directoryBytes);
    if (head.length < directoryBytes) {
      throw new Error("sfnt-truncated");
    }
  }
  const entries = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i += 1) {
    const entryOffset = 12 + i * 16;
    const tag = asciiTag(head, entryOffset);
    entries.set(tag, {
      offset: u32(head, entryOffset + 8),
      length: u32(head, entryOffset + 12)
    });
  }
  const wanted: ReadonlyArray<{ tag: string; key: keyof TableBytes }> = [
    { tag: "name", key: "name" },
    { tag: "OS/2", key: "os2" },
    { tag: "head", key: "head" },
    { tag: "fvar", key: "fvar" },
    { tag: "post", key: "post" }
  ];
  const mutable: Record<keyof TableBytes, Uint8Array | null> = {
    name: null,
    os2: null,
    head: null,
    fvar: null,
    post: null
  };
  for (const item of wanted) {
    const entry = entries.get(item.tag);
    if (entry !== undefined) {
      mutable[item.key] = await readTableSlice(reader, entry.offset, entry.length);
    }
  }
  return buildFace(mutable, guess, format, ttcIndex);
}

async function parseTtc(reader: SliceReader, guess: FilenameGuess): Promise<ParsedFaceData[]> {
  if (reader.size < 12) {
    throw new Error("ttc-truncated");
  }
  const header = await reader.readSlice(0, 12);
  if (header.length < 12 || asciiTag(header, 0) !== "ttcf") {
    throw new Error("bad-ttc-flavor");
  }
  const numFonts = u32(header, 8);
  if (numFonts === 0 || numFonts > 1024) {
    throw new Error("ttc-truncated");
  }
  if (12 + numFonts * 4 > reader.size) {
    throw new Error("ttc-truncated");
  }
  const offsetsData = await reader.readSlice(12, numFonts * 4);
  if (offsetsData.length < numFonts * 4) {
    throw new Error("ttc-truncated");
  }
  const faces: ParsedFaceData[] = [];
  for (let i = 0; i < numFonts; i += 1) {
    const offset = u32(offsetsData, i * 4);
    try {
      faces.push(await parseSfntFace(reader, offset, guess, "ttc", i));
    } catch (err) {
      faces.push(fallbackFace(guess, "ttc", i, errorMessage(err)));
    }
  }
  return faces;
}

type StreamResult =
  | { status: "ok"; bytes: Uint8Array }
  | { status: "too-large" }
  | { status: "failed" }
  | { status: "unavailable" };

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function decompressWithStream(
  format: string,
  data: Uint8Array,
  cap: number
): Promise<StreamResult> {
  const ctor = (globalThis as { DecompressionStream?: unknown }).DecompressionStream;
  if (typeof ctor !== "function") {
    return { status: "unavailable" };
  }
  try {
    const stream = new (ctor as new (f: string) => TransformStream<Uint8Array, Uint8Array>)(format);
    const copy = new Uint8Array(data.length);
    copy.set(data);
    const body = new Response(new Blob([copy.buffer as ArrayBuffer])).body;
    if (body === null) {
      return { status: "failed" };
    }
    const reader = body.pipeThrough(stream).getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const result = await reader.read();
      if (result.done) {
        break;
      }
      const value = result.value;
      if (value === undefined) {
        continue;
      }
      total += value.length;
      if (total > cap) {
        try {
          await reader.cancel();
        } catch {
          // Reader already closed; the cap verdict stands.
        }
        return { status: "too-large" };
      }
      chunks.push(new Uint8Array(value));
    }
    return { status: "ok", bytes: concatChunks(chunks, total) };
  } catch {
    return { status: "failed" };
  }
}

async function inflateTable(data: Uint8Array, origLength: number): Promise<Uint8Array | null> {
  const streamed = await decompressWithStream("deflate", data, origLength);
  if (streamed.status === "ok") {
    return streamed.bytes.length > origLength ? null : streamed.bytes;
  }
  if (streamed.status === "too-large") {
    return null;
  }
  const zlib = loadZlib();
  if (zlib !== null) {
    try {
      const out = zlib.inflateSync(data);
      return out.length > origLength ? null : new Uint8Array(out);
    } catch {
      return null;
    }
  }
  return null;
}

async function parseWoff(reader: SliceReader, guess: FilenameGuess): Promise<ParsedFaceData> {
  if (reader.size < 44) {
    throw new Error("woff-truncated");
  }
  const header = await reader.readSlice(0, 44);
  if (header.length < 44 || asciiTag(header, 0) !== "wOFF") {
    throw new Error("bad-woff-signature");
  }
  if (asciiTag(header, 4) === "ttcf") {
    return fallbackFace(guess, "woff", null, "woff-ttcf-unsupported");
  }
  const numTables = u16(header, 12);
  const directoryLength = numTables * 20;
  if (44 + directoryLength > reader.size) {
    throw new Error("woff-truncated");
  }
  const directory = await reader.readSlice(44, directoryLength);
  if (directory.length < directoryLength) {
    throw new Error("woff-truncated");
  }
  const wantedKeys: Readonly<Record<string, keyof TableBytes>> = {
    name: "name",
    "OS/2": "os2",
    head: "head",
    fvar: "fvar",
    post: "post"
  };
  const mutable: Record<keyof TableBytes, Uint8Array | null> = {
    name: null,
    os2: null,
    head: null,
    fvar: null,
    post: null
  };
  for (let i = 0; i < numTables; i += 1) {
    const entryOffset = i * 20;
    const tag = asciiTag(directory, entryOffset);
    const key = wantedKeys[tag];
    if (key === undefined) {
      continue;
    }
    const offset = u32(directory, entryOffset + 4);
    const compLength = u32(directory, entryOffset + 8);
    const origLength = u32(directory, entryOffset + 12);
    if (offset + compLength > reader.size) {
      continue;
    }
    let raw: Uint8Array | null = null;
    try {
      raw = await reader.readSlice(offset, compLength);
    } catch {
      raw = null;
    }
    if (raw === null) {
      continue;
    }
    mutable[key] = compLength === origLength ? raw : await inflateTable(raw, origLength);
  }
  return buildFace(mutable, guess, "woff", null);
}

function readUIntBase128(
  view: DataView,
  start: number,
  limit: number
): { value: number; next: number } {
  let result = 0;
  let pos = start;
  for (let i = 0; i < 5; i += 1) {
    if (pos >= limit) {
      throw new Error("woff2-directory-truncated");
    }
    const byte = view.getUint8(pos);
    pos += 1;
    result = result * 128 + (byte & 0x7f);
    if (result > 0xffffffff) {
      throw new Error("woff2-base128-overflow");
    }
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos };
    }
  }
  throw new Error("woff2-base128-overflow");
}

async function brotliDecompress(
  data: Uint8Array,
  cap: number
): Promise<{ bytes: Uint8Array } | { error: string }> {
  const zlib = loadZlib();
  if (zlib !== null) {
    try {
      const out = zlib.brotliDecompressSync(data);
      if (out.length > cap) {
        return { error: "woff2-decompressed-too-large" };
      }
      return { bytes: new Uint8Array(out) };
    } catch {
      // Fall through to the stream attempt.
    }
  }
  const streamed = await decompressWithStream("brotli", data, cap);
  if (streamed.status === "ok") {
    return { bytes: streamed.bytes };
  }
  if (streamed.status === "too-large") {
    return { error: "woff2-decompressed-too-large" };
  }
  return { error: zlib !== null ? "woff2-decompress-failed" : "woff2-brotli-unavailable" };
}

async function parseWoff2(reader: SliceReader, guess: FilenameGuess): Promise<ParsedFaceData> {
  if (reader.size < 48) {
    throw new Error("woff2-truncated");
  }
  const header = await reader.readSlice(0, 48);
  if (header.length < 48 || asciiTag(header, 0) !== "wOF2") {
    throw new Error("bad-woff2-signature");
  }
  if (asciiTag(header, 4) === "ttcf") {
    return fallbackFace(guess, "woff2", null, "woff2-ttcf-unsupported");
  }
  const numTables = u16(header, 12);
  const totalCompressedSize = u32(header, 20);
  if (numTables === 0 || numTables > 512) {
    throw new Error("woff2-bad-directory");
  }
  const peekLength = Math.min(reader.size - 48, numTables * 15);
  const peek = await reader.readSlice(48, peekLength);
  const peekView = viewOf(peek);
  interface Woff2Entry {
    readonly tag: string;
    readonly segmentLength: number;
    readonly transformed: boolean;
  }
  const entries: Woff2Entry[] = [];
  let cursor = 0;
  let totalSegmentLength = 0;
  for (let i = 0; i < numTables; i += 1) {
    if (cursor >= peek.length) {
      throw new Error("woff2-directory-truncated");
    }
    const flags = peekView.getUint8(cursor);
    cursor += 1;
    const tagIndex = flags & 0x3f;
    const transformVersion = flags >> 6;
    let tag: string;
    if (tagIndex === 63) {
      if (cursor + 4 > peek.length) {
        throw new Error("woff2-directory-truncated");
      }
      tag = asciiTag(peek, cursor);
      cursor += 4;
    } else {
      const known = KNOWN_WOFF2_TAGS[tagIndex];
      if (known === undefined) {
        throw new Error("woff2-bad-directory");
      }
      tag = known;
    }
    const orig = readUIntBase128(peekView, cursor, peek.length);
    cursor = orig.next;
    const transformed =
      tag === "glyf" || tag === "loca" ? transformVersion !== 3 : transformVersion !== 0;
    let segmentLength = orig.value;
    if (transformed) {
      const transform = readUIntBase128(peekView, cursor, peek.length);
      cursor = transform.next;
      segmentLength = transform.value;
    }
    entries.push({ tag, segmentLength, transformed });
    totalSegmentLength += segmentLength;
    if (totalSegmentLength > MAX_WOFF2_DECOMPRESSED) {
      return fallbackFace(guess, "woff2", null, "woff2-decompressed-too-large");
    }
  }
  const compressedStart = 48 + cursor;
  if (compressedStart + totalCompressedSize > reader.size) {
    throw new Error("woff2-truncated");
  }
  const compressed = await reader.readSlice(compressedStart, totalCompressedSize);
  if (compressed.length < totalCompressedSize) {
    throw new Error("woff2-truncated");
  }
  const decompressed = await brotliDecompress(compressed, totalSegmentLength);
  if ("error" in decompressed) {
    return fallbackFace(guess, "woff2", null, decompressed.error);
  }
  if (decompressed.bytes.length < totalSegmentLength) {
    return fallbackFace(guess, "woff2", null, "woff2-decompress-failed");
  }
  const wantedKeys: Readonly<Record<string, keyof TableBytes>> = {
    name: "name",
    "OS/2": "os2",
    head: "head",
    fvar: "fvar",
    post: "post"
  };
  const mutable: Record<keyof TableBytes, Uint8Array | null> = {
    name: null,
    os2: null,
    head: null,
    fvar: null,
    post: null
  };
  let segmentCursor = 0;
  for (const entry of entries) {
    const key = wantedKeys[entry.tag];
    if (key !== undefined && !entry.transformed && mutable[key] === null) {
      mutable[key] = decompressed.bytes.subarray(
        segmentCursor,
        segmentCursor + entry.segmentLength
      );
    }
    segmentCursor += entry.segmentLength;
  }
  return buildFace(mutable, guess, "woff2", null);
}

export async function parseFontFromReader(
  reader: SliceReader,
  fileName: string,
  format: FontFormat
): Promise<ParsedFaceData[]> {
  const guess = parseFilenameGuess(fileName);
  try {
    switch (format) {
      case "ttc":
        return await parseTtc(reader, guess);
      case "woff":
        return [await parseWoff(reader, guess)];
      case "woff2":
        return [await parseWoff2(reader, guess)];
      case "ttf":
      case "otf":
        return [await parseSfntFace(reader, 0, guess, format, null)];
    }
  } catch (err) {
    return [fallbackFace(guess, format, null, errorMessage(err))];
  }
}

export async function parseFontBytes(
  bytes: Uint8Array,
  fileName: string,
  format: FontFormat
): Promise<ParsedFaceData[]> {
  const reader: SliceReader = {
    size: bytes.length,
    readSlice(offset: number, length: number): Promise<Uint8Array> {
      const start = Math.max(0, offset);
      const end = Math.min(bytes.length, start + Math.max(0, length));
      return Promise.resolve(bytes.subarray(start, end));
    }
  };
  return parseFontFromReader(reader, fileName, format);
}

interface FilenameToken {
  readonly text: string;
  readonly sepBefore: boolean;
}

function fixAcronym(token: string): string {
  const upper = token.toUpperCase();
  return KNOWN_ACRONYMS.has(upper) ? upper : token;
}

function isSuffixWordToken(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower === "italic" ||
    lower === "oblique" ||
    lower === "condensed" ||
    lower === "expanded" ||
    lower === "semi" ||
    lower === "extra" ||
    WEIGHT_WORDS[lower] !== undefined
  );
}

export function parseFilenameGuess(fileName: string): FilenameGuess {
  const parts = fileName.split(/[\\/]/);
  const base = parts[parts.length - 1] ?? fileName;
  let stem = base;
  const extMatch = stem.match(/\.(?:woff2|woff|ttf|otf|ttc)$/i);
  if (extMatch !== null && extMatch.index !== undefined) {
    stem = stem.slice(0, extMatch.index);
  } else {
    const lastDot = stem.lastIndexOf(".");
    if (lastDot > 0) {
      stem = stem.slice(0, lastDot);
    }
  }

  let numericWeight: number | null = null;
  const numericMatch = /-(\d{1,4})$/.exec(stem);
  if (numericMatch !== null) {
    const digits = numericMatch[1];
    if (digits !== undefined) {
      const value = Number.parseInt(digits, 10);
      if (value >= 1 && value <= 1000) {
        numericWeight = value;
        stem = stem.slice(0, numericMatch.index);
      }
    }
  }

  let isVariable = false;
  let variableAxes: string[] = [];
  const variableMatch = /VariableFont/i.exec(stem);
  if (variableMatch !== null) {
    isVariable = true;
    const afterToken = stem.slice(variableMatch.index + "VariableFont".length);
    const axesMatch =
      /^[_-]\[?([A-Za-z]{4}(?:,[A-Za-z]{4})*)\]?/.exec(afterToken) ??
      /^[_-]\[?([A-Za-z]+(?:,[A-Za-z]+)*)\]?/.exec(afterToken);
    let removeEnd = variableMatch.index + "VariableFont".length;
    if (axesMatch !== null) {
      const axesText = axesMatch[1] ?? "";
      variableAxes = axesText
        .split(",")
        .map((tag) => tag.toLowerCase())
        .filter((tag) => tag.length > 0);
      removeEnd += axesMatch[0].length;
    }
    stem = stem.slice(0, variableMatch.index) + stem.slice(removeEnd);
  }

  let opticalSize: number | null = null;
  const ptMatch = /(\d+)pt\b/i.exec(stem);
  if (ptMatch !== null) {
    const digits = ptMatch[1];
    if (digits !== undefined) {
      opticalSize = Number.parseInt(digits, 10);
      stem = `${stem.slice(0, ptMatch.index)} ${stem.slice(ptMatch.index + ptMatch[0].length)}`;
    }
  }

  const segments = stem.split(/[-_\s]+/).filter((segment) => segment.length > 0);
  const tokens: FilenameToken[] = [];
  segments.forEach((segment, segmentIndex) => {
    camelSplit(segment).forEach((piece, pieceIndex) => {
      tokens.push({ text: piece, sepBefore: segmentIndex > 0 && pieceIndex === 0 });
    });
  });

  // Rejoin brand tokens that camel-splitting breaks apart ("Jet" + "Brains").
  const brandJoins: ReadonlyArray<{ readonly pieces: readonly string[]; readonly joined: string }> = [
    { pieces: ["jet", "brains"], joined: "JetBrains" }
  ];
  for (const brand of brandJoins) {
    for (let i = tokens.length - brand.pieces.length; i >= 0; i -= 1) {
      const matches = brand.pieces.every((piece, offset) => {
        const token = tokens[i + offset];
        return (
          token !== undefined && token.text.toLowerCase() === piece && (offset === 0 || !token.sepBefore)
        );
      });
      if (matches) {
        const first = tokens[i];
        if (first !== undefined) {
          tokens.splice(i, brand.pieces.length, { text: brand.joined, sepBefore: first.sepBefore });
        }
      }
    }
  }

  const firstSepIndex = tokens.findIndex((token) => token.sepBefore);
  const hasSep = firstSepIndex !== -1;
  const eligible = (index: number): boolean => !hasSep || index >= firstSepIndex;

  let end = tokens.length;
  let consumedWeight: number | null = null;
  let style: FontStyle = { kind: "normal" };
  let styleSet = false;
  let stretchPercent: number | null = null;
  let consumedAny = false;

  while (end > 0) {
    const idx = end - 1;
    const token = tokens[idx];
    if (token === undefined) {
      break;
    }
    const lower = token.text.toLowerCase();
    const prevToken = idx >= 1 ? tokens[idx - 1] : undefined;
    const prevLower = prevToken?.text.toLowerCase() ?? "";

    if (lower === "condensed") {
      if (
        (prevLower === "semi" || prevLower === "extra") &&
        eligible(idx - 1) &&
        hasSep &&
        prevToken !== undefined &&
        prevToken.sepBefore
      ) {
        if (stretchPercent === null) {
          stretchPercent = prevLower === "semi" ? 87.5 : 62.5;
        }
        end -= 2;
        consumedAny = true;
        continue;
      }
      if (eligible(idx) && token.sepBefore) {
        if (stretchPercent === null) {
          stretchPercent = 75;
        }
        end -= 1;
        consumedAny = true;
        continue;
      }
      break;
    }

    if (lower === "expanded") {
      if (eligible(idx) && token.sepBefore) {
        if (stretchPercent === null) {
          stretchPercent = 125;
        }
        end -= 1;
        consumedAny = true;
        continue;
      }
      break;
    }

    if (lower === "italic" || lower === "oblique") {
      if (!eligible(idx)) {
        break;
      }
      if (!styleSet) {
        style = lower === "italic" ? { kind: "italic" } : { kind: "oblique", angleDeg: null };
        styleSet = true;
      }
      end -= 1;
      consumedAny = true;
      continue;
    }

    if ((lower === "bold" || lower === "light") && (prevLower === "extra" || prevLower === "semi")) {
      const combo = weightCombo(prevLower, lower);
      if (combo !== null && eligible(idx - 1)) {
        if (consumedWeight === null) {
          consumedWeight = combo;
        }
        end -= 2;
        consumedAny = true;
        continue;
      }
    }

    const singleWeight = WEIGHT_WORDS[lower];
    if (singleWeight !== undefined) {
      if (!eligible(idx)) {
        break;
      }
      if (consumedWeight === null) {
        consumedWeight = singleWeight;
      }
      end -= 1;
      consumedAny = true;
      continue;
    }

    break;
  }

  const KNOWN_SUBFAMILY_LABELS = new Set<string>([
    "text",
    "display",
    "retina",
    "heart",
    "square",
    "triangle",
    "solid",
    "poster",
    "headline",
    "caption",
    "subhead",
    "micro"
  ]);

  let subfamilyLabel: string | null = null;
  if (end > 1) {
    const last = tokens[end - 1];
    if (last !== undefined && last.sepBefore && !isSuffixWordToken(last.text)) {
      const lowerLast = last.text.toLowerCase();
      if (KNOWN_SUBFAMILY_LABELS.has(lowerLast) && (consumedAny || lowerLast === "text" || lowerLast === "display" || lowerLast === "heart" || lowerLast === "square" || lowerLast === "triangle" || lowerLast === "retina")) {
        subfamilyLabel = last.text;
        end -= 1;
      }
    }
  }

  const remainingTokens = tokens.slice(0, end);
  const joinedFamily = remainingTokens.map((token) => fixAcronym(token.text)).join(" ");
  const familyGuess =
    joinedFamily.length > 0 ? joinedFamily : stem.trim().length > 0 ? stem.trim() : "Unknown";

  const isMonospace =
    remainingTokens.some((token) => {
      const lower = token.text.toLowerCase();
      return lower === "mono" || lower === "monospace";
    }) || /\bmono\b/i.test(familyGuess);

  return {
    familyGuess,
    weight: numericWeight ?? consumedWeight,
    style,
    stretchPercent,
    opticalSize,
    subfamilyLabel,
    isVariable,
    isMonospace,
    variableAxes
  };
}

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { expandHome, isDesktopApp, loadFsPromises, loadZlib } from "../src/fonts/node-gate";
import { PARSER_VERSION, parseFilenameGuess, parseFontBytes, parseFontFromReader } from "../src/fonts/parser";
import type { FontFormat, FontStyle, SliceReader } from "../src/types";
import {
  buildSyntheticSfnt,
  buildSyntheticTtc,
  buildSyntheticWoff,
  buildSyntheticWoff2,
  type SyntheticFontSpec
} from "./helpers/font-fixtures";

const hoisted = vi.hoisted(() => ({ desktop: false }));

vi.mock("obsidian", () => ({
  Platform: {
    get isDesktopApp(): boolean {
      return hoisted.desktop;
    }
  }
}));

type ParserModule = typeof import("../src/fonts/parser");

async function importDesktopParser(): Promise<ParserModule> {
  hoisted.desktop = true;
  (globalThis as { require?: unknown }).require = createRequire(import.meta.url);
  vi.resetModules();
  return import("../src/fonts/parser");
}

function resetDesktopState(): void {
  hoisted.desktop = false;
  delete (globalThis as { require?: unknown }).require;
  vi.resetModules();
}

function hideDecompressionStream(): () => void {
  const holder = globalThis as { DecompressionStream?: unknown };
  const original = holder.DecompressionStream;
  holder.DecompressionStream = undefined;
  return () => {
    holder.DecompressionStream = original;
  };
}

describe("parser version", () => {
  it("stays at 1", () => {
    expect(PARSER_VERSION).toBe("1");
  });
});

describe("node gate defaults", () => {
  it("returns null loaders and unchanged home expansion off desktop", () => {
    expect(isDesktopApp()).toBe(false);
    expect(loadZlib()).toBeNull();
    expect(loadFsPromises()).toBeNull();
    expect(expandHome("~/fonts")).toBe("~/fonts");
    expect(expandHome("~")).toBe("~");
  });
});

interface FilenameCase {
  readonly file: string;
  readonly family: string;
  readonly weight: number | null;
  readonly style: FontStyle;
  readonly opticalSize: number | null;
  readonly stretchPercent: number | null;
  readonly subfamilyLabel: string | null;
  readonly isVariable: boolean;
  readonly variableAxes: readonly string[];
  readonly isMonospace: boolean;
}

const FILENAME_CASES: readonly FilenameCase[] = [
  {
    file: "GeistSerif-Regular.ttf",
    family: "Geist Serif",
    weight: 400,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "IBMPlexSans-Regular.otf",
    family: "IBM Plex Sans",
    weight: 400,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "IBMPlexSansCondensed-Bold.otf",
    family: "IBM Plex Sans Condensed",
    weight: 700,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "DMSans_18pt-ExtraBoldItalic.ttf",
    family: "DM Sans",
    weight: 800,
    style: { kind: "italic" },
    opticalSize: 18,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "DMSans-VariableFont_opsz,wght.ttf",
    family: "DM Sans",
    weight: null,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: true,
    variableAxes: ["opsz", "wght"],
    isMonospace: false
  },
  {
    file: "SourceSans3-BlackItalic.ttf",
    family: "Source Sans 3",
    weight: 900,
    style: { kind: "italic" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "SFPro.ttf",
    family: "SF Pro",
    weight: null,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "DMSans.ttf",
    family: "DM Sans",
    weight: null,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "IBMPlexSans.ttf",
    family: "IBM Plex Sans",
    weight: null,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "3270Medium.ttf",
    family: "3270",
    weight: 500,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "Something-700.ttf",
    family: "Something",
    weight: 700,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "IBMPlexMono-Regular.otf",
    family: "IBM Plex Mono",
    weight: 400,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: true
  },
  {
    file: "JetBrainsMono-Bold.ttf",
    family: "JetBrains Mono",
    weight: 700,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: true
  },
  {
    file: "Geist-VariableFont.ttf",
    family: "Geist",
    weight: null,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: true,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "DMSans-Italic-VariableFont_opsz,wght.ttf",
    family: "DM Sans",
    weight: null,
    style: { kind: "italic" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: true,
    variableAxes: ["opsz", "wght"],
    isMonospace: false
  },
  {
    file: "IBMPlexSans-Text.ttf",
    family: "IBM Plex Sans",
    weight: null,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: "Text",
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "DMSans_18pt-Regular.ttf",
    family: "DM Sans",
    weight: 400,
    style: { kind: "normal" },
    opticalSize: 18,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "IBMPlexSans-SemiBold.otf",
    family: "IBM Plex Sans",
    weight: 600,
    style: { kind: "normal" },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  },
  {
    file: "Something-Oblique.ttf",
    family: "Something",
    weight: null,
    style: { kind: "oblique", angleDeg: null },
    opticalSize: null,
    stretchPercent: null,
    subfamilyLabel: null,
    isVariable: false,
    variableAxes: [],
    isMonospace: false
  }
];

describe("parseFilenameGuess", () => {
  for (const testCase of FILENAME_CASES) {
    it(`guesses ${testCase.file}`, () => {
      const guess = parseFilenameGuess(testCase.file);
      expect(guess.familyGuess).toBe(testCase.family);
      expect(guess.weight).toBe(testCase.weight);
      expect(guess.style).toEqual(testCase.style);
      expect(guess.opticalSize).toBe(testCase.opticalSize);
      expect(guess.stretchPercent).toBe(testCase.stretchPercent);
      expect(guess.subfamilyLabel).toBe(testCase.subfamilyLabel);
      expect(guess.isVariable).toBe(testCase.isVariable);
      expect([...guess.variableAxes]).toEqual([...testCase.variableAxes]);
      expect(guess.isMonospace).toBe(testCase.isMonospace);
    });
  }
});

describe("SFNT binary parsing", () => {
  it("reads name, OS/2, head and post tables", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Test Sans",
      subfamilyName: "Bold",
      typographicFamily: "Test Sans Typo",
      typographicSubfamily: "Bold",
      weightClass: 700,
      widthClass: 3,
      fsSelection: 0x0040,
      macStyle: 0,
      panoseProportion: 0
    });
    const faces = await parseFontBytes(bytes, "TestSans-Bold.ttf", "ttf");
    expect(faces).toHaveLength(1);
    const face = faces[0];
    expect(face?.metadataSource).toBe("binary");
    expect(face?.parseError).toBeUndefined();
    expect(face?.format).toBe("ttf");
    expect(face?.ttcIndex).toBeNull();
    expect(face?.raw.nameId1).toBe("Test Sans");
    expect(face?.raw.nameId16).toBe("Test Sans Typo");
    expect(face?.raw.nameId17).toBe("Bold");
    expect(face?.raw.usWeightClass).toBe(700);
    expect(face?.raw.usWidthClass).toBe(3);
    expect(face?.instance.weight).toBe(700);
    expect(face?.instance.stretchPercent).toBe(75);
    expect(face?.instance.subfamilyLabel).toBeNull();
    expect(face?.isVariable).toBe(false);
  });

  it("keeps the exact OS/2 weight 450", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Plex Text",
      subfamilyName: "Regular",
      typographicSubfamily: "Text",
      weightClass: 450
    });
    const faces = await parseFontBytes(bytes, "PlexText-Regular.ttf", "ttf");
    expect(faces[0]?.instance.weight).toBe(450);
    expect(faces[0]?.instance.subfamilyLabel).toBe("Text");
  });

  it("resolves italic from fsSelection and lets italic win over oblique", async () => {
    const italic = buildSyntheticSfnt({
      familyName: "Style Sans",
      subfamilyName: "Italic",
      fsSelection: 0x0041
    });
    const italicFaces = await parseFontBytes(italic, "StyleSans-Italic.ttf", "ttf");
    expect(italicFaces[0]?.instance.style).toEqual({ kind: "italic" });

    const both = buildSyntheticSfnt({
      familyName: "Style Sans",
      subfamilyName: "Bold Italic",
      fsSelection: 0x0201,
      weightClass: 700
    });
    const bothFaces = await parseFontBytes(both, "StyleSans-BoldItalic.ttf", "ttf");
    expect(bothFaces[0]?.instance.style).toEqual({ kind: "italic" });
    expect(bothFaces[0]?.instance.subfamilyLabel).toBeNull();
  });

  it("resolves oblique from the fsSelection oblique bit", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Style Sans",
      subfamilyName: "Oblique",
      fsSelection: 0x0240
    });
    const faces = await parseFontBytes(bytes, "StyleSans-Oblique.ttf", "ttf");
    expect(faces[0]?.instance.style).toEqual({ kind: "oblique", angleDeg: null });
  });

  it("resolves italic from macStyle when fsSelection is silent", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Style Sans",
      subfamilyName: "Regular",
      fsSelection: 0x0040,
      macStyle: 0x0002
    });
    const faces = await parseFontBytes(bytes, "StyleSans-Regular.ttf", "ttf");
    expect(faces[0]?.instance.style).toEqual({ kind: "italic" });
  });

  it("never lets the fsSelection bold bit override the weight class", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Style Sans",
      subfamilyName: "Regular",
      fsSelection: 0x0060,
      weightClass: 400
    });
    const faces = await parseFontBytes(bytes, "StyleSans-Regular.ttf", "ttf");
    expect(faces[0]?.instance.weight).toBe(400);
    expect(faces[0]?.instance.style).toEqual({ kind: "normal" });
  });

  it("detects monospace from post.isFixedPitch", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Mono Sans",
      subfamilyName: "Regular",
      isFixedPitch: true
    });
    const faces = await parseFontBytes(bytes, "MonoSans-Regular.ttf", "ttf");
    expect(faces[0]?.isMonospace).toBe(true);
  });

  it("detects monospace from the PANOSE proportion byte", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Panose Mono",
      subfamilyName: "Regular",
      isFixedPitch: false,
      panoseProportion: 9
    });
    const faces = await parseFontBytes(bytes, "PanoseMono-Regular.ttf", "ttf");
    expect(faces[0]?.raw.panoseProportion).toBe(9);
    expect(faces[0]?.isMonospace).toBe(true);
  });

  it("parses the OTTO flavor as otf", async () => {
    const bytes = buildSyntheticSfnt({
      flavor: "otf",
      familyName: "Cff Sans",
      subfamilyName: "Regular"
    });
    const faces = await parseFontBytes(bytes, "CffSans-Regular.otf", "otf");
    expect(faces[0]?.format).toBe("otf");
    expect(faces[0]?.metadataSource).toBe("binary");
    expect(faces[0]?.raw.nameId1).toBe("Cff Sans");
  });

  it("decodes Mac-only name records", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Mac Sans",
      subfamilyName: "Regular",
      useMacRecordsOnly: true
    });
    const faces = await parseFontBytes(bytes, "MacSans-Regular.ttf", "ttf");
    expect(faces[0]?.metadataSource).toBe("binary");
    expect(faces[0]?.raw.nameId1).toBe("Mac Sans");
  });

  it("maps width class 2 to a 62.5 percent stretch", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Narrow Sans",
      subfamilyName: "Regular",
      widthClass: 2
    });
    const faces = await parseFontBytes(bytes, "NarrowSans-Regular.ttf", "ttf");
    expect(faces[0]?.instance.stretchPercent).toBe(62.5);
  });

  it("takes optical size from a pt token in the typographic family", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "DM Sans 18pt",
      subfamilyName: "Regular",
      typographicFamily: "DM Sans 18pt",
      typographicSubfamily: "Regular"
    });
    const faces = await parseFontBytes(bytes, "DMSans_18pt-Regular.ttf", "ttf");
    expect(faces[0]?.raw.nameId16).toBe("DM Sans 18pt");
    expect(faces[0]?.instance.opticalSize).toBe(18);
    expect(faces[0]?.instance.subfamilyLabel).toBeNull();
  });
});

describe("fvar parsing", () => {
  it("reads exact two-axis ranges and prefers the wght default over OS/2", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Var Sans",
      subfamilyName: "Regular",
      weightClass: 700,
      axes: [
        { tag: "wght", min: 100, default: 400, max: 900 },
        { tag: "opsz", min: 9, default: 14, max: 40 }
      ]
    });
    const faces = await parseFontBytes(bytes, "VarSans-VariableFont.ttf", "ttf");
    const face = faces[0];
    expect(face?.isVariable).toBe(true);
    if (face?.isVariable === true) {
      expect(face.axes.wght).toEqual({ min: 100, default: 400, max: 900 });
      expect(face.axes.opsz).toEqual({ min: 9, default: 14, max: 40 });
    }
    expect(face?.instance.weight).toBe(400);
    expect(face?.instance.opticalSize).toBe(14);
  });

  it("reads a third custom axis past the reserved header field", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Var Sans",
      subfamilyName: "Regular",
      axes: [
        { tag: "wght", min: 100, default: 400, max: 900 },
        { tag: "wdth", min: 75, default: 100, max: 125 },
        { tag: "cust", min: -5, default: 2, max: 9 }
      ]
    });
    const faces = await parseFontBytes(bytes, "VarSans-VariableFont.ttf", "ttf");
    const face = faces[0];
    expect(face?.isVariable).toBe(true);
    if (face?.isVariable === true) {
      expect(face.axes.wght).toEqual({ min: 100, default: 400, max: 900 });
      expect(face.axes.wdth).toEqual({ min: 75, default: 100, max: 125 });
      expect(face.axes.custom["cust"]).toEqual({ min: -5, default: 2, max: 9 });
    }
    expect(face?.instance.stretchPercent).toBe(100);
  });

  it("resolves style from the ital axis", async () => {
    const italicBytes = buildSyntheticSfnt({
      familyName: "Var Sans",
      subfamilyName: "Regular",
      axes: [{ tag: "ital", min: 0, default: 1, max: 1 }]
    });
    const italicFaces = await parseFontBytes(italicBytes, "VarSans-Italic-VariableFont.ttf", "ttf");
    expect(italicFaces[0]?.instance.style).toEqual({ kind: "italic" });

    const romanBytes = buildSyntheticSfnt({
      familyName: "Var Sans",
      subfamilyName: "Regular",
      axes: [{ tag: "ital", min: 0, default: 0, max: 1 }]
    });
    const romanFaces = await parseFontBytes(romanBytes, "VarSans-VariableFont.ttf", "ttf");
    expect(romanFaces[0]?.instance.style).toEqual({ kind: "normal" });
  });

  it("resolves oblique angle from the slnt axis", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Var Sans",
      subfamilyName: "Regular",
      axes: [{ tag: "slnt", min: -15, default: -10, max: 0 }]
    });
    const faces = await parseFontBytes(bytes, "VarSans-VariableFont.ttf", "ttf");
    expect(faces[0]?.instance.style).toEqual({ kind: "oblique", angleDeg: 10 });
  });
});

describe("TTC parsing", () => {
  it("parses each collection member with its ttcIndex", async () => {
    const bytes = buildSyntheticTtc([
      { familyName: "Alpha", subfamilyName: "Regular", weightClass: 400 },
      { familyName: "Beta", subfamilyName: "Bold", weightClass: 700 }
    ]);
    const faces = await parseFontBytes(bytes, "Collection-Regular.ttc", "ttc");
    expect(faces).toHaveLength(2);
    expect(faces[0]?.ttcIndex).toBe(0);
    expect(faces[0]?.format).toBe("ttc");
    expect(faces[0]?.raw.nameId1).toBe("Alpha");
    expect(faces[0]?.instance.weight).toBe(400);
    expect(faces[1]?.ttcIndex).toBe(1);
    expect(faces[1]?.raw.nameId1).toBe("Beta");
    expect(faces[1]?.instance.weight).toBe(700);
  });
});

describe("WOFF parsing", () => {
  const spec: SyntheticFontSpec = {
    familyName: "Woff Sans",
    subfamilyName: "Bold",
    typographicFamily: "Woff Sans",
    weightClass: 700
  };

  it("parses binary metadata from WOFF tables", async () => {
    const bytes = buildSyntheticWoff(spec);
    const faces = await parseFontBytes(bytes, "WoffSans-Bold.woff", "woff");
    expect(faces[0]?.metadataSource).toBe("binary");
    expect(faces[0]?.format).toBe("woff");
    expect(faces[0]?.raw.nameId1).toBe("Woff Sans");
    expect(faces[0]?.instance.weight).toBe(700);
  });

  it("inflates WOFF tables through the desktop zlib fallback when streams are hidden", async () => {
    const restoreStream = hideDecompressionStream();
    try {
      const fresh = await importDesktopParser();
      const faces = await fresh.parseFontBytes(buildSyntheticWoff(spec), "WoffSans-Bold.woff", "woff");
      expect(faces[0]?.metadataSource).toBe("binary");
      expect(faces[0]?.raw.nameId1).toBe("Woff Sans");
      expect(faces[0]?.instance.weight).toBe(700);
    } finally {
      restoreStream();
      resetDesktopState();
    }
  });
});

describe("WOFF2 parsing", () => {
  const spec: SyntheticFontSpec = {
    familyName: "Wofftwo Sans",
    subfamilyName: "Regular",
    typographicFamily: "Wofftwo Sans",
    weightClass: 400,
    axes: [{ tag: "wght", min: 100, default: 400, max: 900 }]
  };

  it("parses binary metadata through the desktop brotli path", async () => {
    try {
      const fresh = await importDesktopParser();
      const faces = await fresh.parseFontBytes(buildSyntheticWoff2(spec), "WofftwoSans.woff2", "woff2");
      expect(faces[0]?.metadataSource).toBe("binary");
      expect(faces[0]?.format).toBe("woff2");
      expect(faces[0]?.raw.nameId16).toBe("Wofftwo Sans");
      expect(faces[0]?.isVariable).toBe(true);
      if (faces[0]?.isVariable === true) {
        expect(faces[0].axes.wght).toEqual({ min: 100, default: 400, max: 900 });
      }
    } finally {
      resetDesktopState();
    }
  });

  it("parses a WOFF2 name table stored with the explicit tag index 63", async () => {
    try {
      const fresh = await importDesktopParser();
      const faces = await fresh.parseFontBytes(
        buildSyntheticWoff2(spec, { explicitNameTag: true }),
        "WofftwoSans.woff2",
        "woff2"
      );
      expect(faces[0]?.metadataSource).toBe("binary");
      expect(faces[0]?.raw.nameId1).toBe("Wofftwo Sans");
    } finally {
      resetDesktopState();
    }
  });

  it("falls back to the filename guess when brotli is unavailable", async () => {
    const restoreStream = hideDecompressionStream();
    try {
      const faces = await parseFontBytes(buildSyntheticWoff2(spec), "WofftwoSans-Bold.woff2", "woff2");
      expect(faces).toHaveLength(1);
      expect(faces[0]?.metadataSource).toBe("filename");
      expect(faces[0]?.parseError).toBe("woff2-brotli-unavailable");
      expect(faces[0]?.instance.weight).toBe(700);
    } finally {
      restoreStream();
    }
  });
});

describe("corrupt input fallback", () => {
  it("returns one filename face for empty bytes", async () => {
    const faces = await parseFontBytes(new Uint8Array(0), "Empty-Regular.ttf", "ttf");
    expect(faces).toHaveLength(1);
    expect(faces[0]?.metadataSource).toBe("filename");
    expect(faces[0]?.parseError).toBeDefined();
    expect(faces[0]?.instance.weight).toBe(400);
    expect(faces[0]?.raw.nameId1).toBeNull();
  });

  it("returns a filename face for a truncated SFNT", async () => {
    const bytes = buildSyntheticSfnt({ familyName: "Cut Sans", subfamilyName: "Regular" });
    const faces = await parseFontBytes(bytes.subarray(0, 20), "CutSans-Regular.ttf", "ttf");
    expect(faces).toHaveLength(1);
    expect(faces[0]?.metadataSource).toBe("filename");
    expect(faces[0]?.parseError).toBeDefined();
  });

  it("returns a filename face for a garbage flavor", async () => {
    const bytes = new Uint8Array(64);
    bytes.set(new TextEncoder().encode("XXXX"), 0);
    const faces = await parseFontBytes(bytes, "Garbage-Regular.ttf", "ttf");
    expect(faces[0]?.metadataSource).toBe("filename");
    expect(faces[0]?.parseError).toBe("bad-sfnt-flavor");
  });

  it("returns a filename face when only the SFNT directory survives", async () => {
    const bytes = buildSyntheticSfnt({ familyName: "Cut Sans", subfamilyName: "Regular" });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const numTables = view.getUint16(4, false);
    const faces = await parseFontBytes(
      bytes.subarray(0, 12 + numTables * 16),
      "CutSans-Regular.ttf",
      "ttf"
    );
    expect(faces).toHaveLength(1);
    expect(faces[0]?.metadataSource).toBe("filename");
    expect(faces[0]?.parseError).toBeDefined();
  });

  it("returns one null-index ttc face for a corrupt collection header", async () => {
    const bytes = new Uint8Array(64);
    bytes.set(new TextEncoder().encode("XXXX"), 0);
    const faces = await parseFontBytes(bytes, "Broken-Regular.ttc", "ttc");
    expect(faces).toHaveLength(1);
    expect(faces[0]?.ttcIndex).toBeNull();
    expect(faces[0]?.metadataSource).toBe("filename");
    expect(faces[0]?.parseError).toBeDefined();
  });
});

class CountingReader implements SliceReader {
  readonly size: number;
  readonly reads: Array<{ offset: number; length: number }> = [];

  constructor(private readonly bytes: Uint8Array) {
    this.size = bytes.length;
  }

  readSlice(offset: number, length: number): Promise<Uint8Array> {
    this.reads.push({ offset, length });
    return Promise.resolve(this.bytes.subarray(offset, offset + length));
  }
}

describe("slice reader discipline", () => {
  it("reads the head slice then only metadata table ranges", async () => {
    const bytes = buildSyntheticSfnt({
      familyName: "Slice Sans",
      subfamilyName: "Regular",
      axes: [{ tag: "wght", min: 100, default: 400, max: 900 }]
    });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const numTables = view.getUint16(4, false);
    const metadataRanges: Array<{ offset: number; length: number }> = [];
    const metadataTags = new Set(["name", "OS/2", "head", "fvar", "post"]);
    for (let i = 0; i < numTables; i += 1) {
      const entry = 12 + i * 16;
      const tag = new TextDecoder().decode(bytes.subarray(entry, entry + 4));
      if (metadataTags.has(tag)) {
        metadataRanges.push({ offset: view.getUint32(entry + 8, false), length: view.getUint32(entry + 12, false) });
      }
    }
    const reader = new CountingReader(bytes);
    const faces = await parseFontFromReader(reader, "SliceSans-Regular.ttf", "ttf");
    expect(faces[0]?.metadataSource).toBe("binary");
    expect(reader.reads.length).toBeGreaterThan(1);
    expect(reader.reads.length).toBeLessThanOrEqual(6);
    const headRead = reader.reads[0];
    expect(headRead?.offset).toBe(0);
    expect(headRead?.length).toBeLessThanOrEqual(4096);
    for (const read of reader.reads.slice(1)) {
      const inside = metadataRanges.some(
        (range) => read.offset >= range.offset && read.offset + read.length <= range.offset + range.length
      );
      expect(inside).toBe(true);
    }
  });
});

const REAL_DIR =
  process.env.OBSIDIAN_FONT_FIXTURES_DIR ??
  join(homedir(), "obsidian-plugin-dev", "fonts");

function realFormat(name: string): FontFormat {
  if (name.endsWith(".woff2")) {
    return "woff2";
  }
  if (name.endsWith(".woff")) {
    return "woff";
  }
  if (name.endsWith(".ttc")) {
    return "ttc";
  }
  if (name.endsWith(".otf")) {
    return "otf";
  }
  return "ttf";
}

async function parseRealFile(name: string) {
  const path = `${REAL_DIR}/${name}`;
  if (!existsSync(path)) {
    return null;
  }
  const bytes = new Uint8Array(readFileSync(path));
  const faces = await parseFontBytes(bytes, name, realFormat(name));
  return faces[0] ?? null;
}

describe("real font files", () => {
  it("parses Geist-VariableFont.ttf axes", async () => {
    const face = await parseRealFile("Geist-VariableFont.ttf");
    if (face === null) {
      expect(true).toBe(true);
      return;
    }
    expect(face.raw.nameId1).toBe("Geist");
    expect(face.isVariable).toBe(true);
    if (face.isVariable === true) {
      expect(face.axes.wght).toEqual({ min: 100, default: 400, max: 900 });
    }
  });

  it("parses GeistSerif-Regular.ttf typographic family", async () => {
    const face = await parseRealFile("GeistSerif-Regular.ttf");
    if (face === null) {
      expect(true).toBe(true);
      return;
    }
    expect(face.raw.nameId16).toBe("Geist Serif");
    expect(face.instance.weight).toBe(400);
  });

  it("parses IBMPlexSans-Text.otf as weight 450 with the Text label", async () => {
    const face = await parseRealFile("IBMPlexSans-Text.otf");
    if (face === null) {
      expect(true).toBe(true);
      return;
    }
    expect(face.raw.nameId16).toBe("IBM Plex Sans");
    expect(face.raw.nameId17).toBe("Text");
    expect(face.instance.weight).toBe(450);
    expect(face.instance.subfamilyLabel).toBe("Text");
  });

  it("parses IBMPlexSansCondensed-Bold.otf typographic family", async () => {
    const face = await parseRealFile("IBMPlexSansCondensed-Bold.otf");
    if (face === null) {
      expect(true).toBe(true);
      return;
    }
    expect(face.raw.nameId16).toBe("IBM Plex Sans Condensed");
  });

  it("parses DMSans-VariableFont_opsz,wght.ttf axes and labels", async () => {
    const face = await parseRealFile("DMSans-VariableFont_opsz,wght.ttf");
    if (face === null) {
      expect(true).toBe(true);
      return;
    }
    expect(face.raw.nameId16).toBe("DM Sans");
    expect(face.isVariable).toBe(true);
    if (face.isVariable === true) {
      expect(face.axes.opsz).toEqual({ min: 9, default: 9, max: 40 });
      expect(face.axes.wght).toEqual({ min: 100, default: 400, max: 1000 });
    }
    expect(face.instance.subfamilyLabel).toBeNull();
  });

  it("parses DMSans_18pt-Regular.ttf optical size", async () => {
    const face = await parseRealFile("DMSans_18pt-Regular.ttf");
    if (face === null) {
      expect(true).toBe(true);
      return;
    }
    expect(face.raw.nameId16).toBe("DM Sans 18pt");
    expect(face.instance.opticalSize).toBe(18);
  });

  it("detects IBMPlexMono-Regular.otf as monospace", async () => {
    const face = await parseRealFile("IBMPlexMono-Regular.otf");
    if (face === null) {
      expect(true).toBe(true);
      return;
    }
    expect(face.raw.nameId1).toBe("IBM Plex Mono");
    expect(face.isMonospace).toBe(true);
  });

  it("parses IBMPlexSansArabic-Regular.otf family", async () => {
    const face = await parseRealFile("IBMPlexSansArabic-Regular.otf");
    if (face === null) {
      expect(true).toBe(true);
      return;
    }
    expect(face.raw.nameId1).toBe("IBM Plex Sans Arabic");
  });

  it("parses Geist-Italic-VariableFont.ttf as an italic variable face", async () => {
    const face = await parseRealFile("Geist-Italic-VariableFont.ttf");
    if (face === null) {
      expect(true).toBe(true);
      return;
    }
    expect(face.isVariable).toBe(true);
    expect(face.instance.style).toEqual({ kind: "italic" });
  });

  it("parses multi-word underscore filenames without truncating family names", () => {
    expect(parseFilenameGuess("Open_Sans-Bold.ttf")).toMatchObject({
      familyGuess: "Open Sans",
      weight: 700,
      subfamilyLabel: null
    });
    expect(parseFilenameGuess("DM_Sans-Regular.ttf")).toMatchObject({
      familyGuess: "DM Sans",
      weight: 400,
      subfamilyLabel: null
    });
    expect(parseFilenameGuess("IBM_Plex_Mono-Bold.otf")).toMatchObject({
      familyGuess: "IBM Plex Mono",
      weight: 700,
      isMonospace: true,
      subfamilyLabel: null
    });
  });

  it("parses real macOS Helvetica.ttc with file-absolute TTC table offsets", async () => {
    const ttcPath = "/System/Library/Fonts/Helvetica.ttc";
    if (!existsSync(ttcPath)) {
      expect(true).toBe(true);
      return;
    }
    const bytes = new Uint8Array(readFileSync(ttcPath));
    const faces = await parseFontBytes(bytes, "Helvetica.ttc", "ttc");
    expect(faces.length).toBeGreaterThanOrEqual(4);
    for (const face of faces) {
      expect(face.metadataSource).toBe("binary");
      expect(face.raw.nameId1).toBe("Helvetica");
      expect(face.instance.weight).toBeGreaterThanOrEqual(100);
      expect(face.instance.weight).toBeLessThanOrEqual(900);
    }
  });
});

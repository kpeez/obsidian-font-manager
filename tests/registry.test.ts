import { describe, expect, it } from "vitest";
import {
  buildFamilyId,
  buildLibrarySnapshot,
  buildRegistry,
  buildSearchText,
  buildSlug,
  cleanDisplayName,
  normalizeFamilyKey,
  resolveFace,
  type RawScannedFace
} from "../src/fonts/registry";
import {
  parseVaultPath,
  type FontFaceRecord,
  type FontFaceSource,
  type FontFamilyRecord,
  type FontFormat,
  type FontStyle,
  type FontWeightSpec,
  type RawFontTableData,
  type VariableAxesSpec
} from "../src/types";

interface FaceSpec {
  readonly path: string;
  readonly nameId16?: string | null;
  readonly nameId1?: string | null;
  readonly nameId17?: string | null;
  readonly weight?: number;
  readonly style?: FontStyle;
  readonly stretchPercent?: number;
  readonly opticalSize?: number | null;
  readonly subfamilyLabel?: string | null;
  readonly familyGuess?: string;
  readonly isMonospace?: boolean;
  readonly format?: FontFormat;
}

function makeSource(path: string): FontFaceSource {
  const parsed = parseVaultPath(path);
  if (parsed === null) {
    throw new Error(`Bad test vault path: ${path}`);
  }
  return { kind: "vault", path: parsed, size: 1000, mtime: 1 };
}

function makeRaw(spec: FaceSpec): RawFontTableData {
  const family = spec.nameId1 ?? spec.nameId16 ?? spec.familyGuess ?? "Font";
  return {
    nameId16: spec.nameId16 ?? null,
    nameId1: spec.nameId1 ?? null,
    nameId2: spec.subfamilyLabel ?? "Regular",
    nameId4: `${family} ${spec.subfamilyLabel ?? "Regular"}`,
    nameId17: spec.nameId17 ?? null,
    postScriptName: null,
    variationsPostScriptPrefix: null,
    usWeightClass: spec.weight ?? 400,
    usWidthClass: 5,
    fsSelection: 0x40,
    macStyle: 0,
    isFixedPitch: spec.isMonospace ?? false,
    panoseProportion: null
  };
}

function makeGuess(spec: FaceSpec, isVariable: boolean) {
  return {
    familyGuess: spec.familyGuess ?? spec.nameId1 ?? spec.nameId16 ?? "Unknown",
    weight: spec.weight ?? null,
    style: spec.style ?? ({ kind: "normal" } as FontStyle),
    stretchPercent: spec.stretchPercent ?? null,
    opticalSize: spec.opticalSize ?? null,
    subfamilyLabel: spec.subfamilyLabel ?? null,
    isVariable,
    isMonospace: spec.isMonospace ?? false,
    variableAxes: []
  };
}

function makeStatic(spec: FaceSpec): RawScannedFace {
  return {
    source: makeSource(spec.path),
    parsed: {
      isVariable: false,
      axes: null,
      format: spec.format ?? "ttf",
      ttcIndex: null,
      instance: {
        weight: spec.weight ?? 400,
        style: spec.style ?? { kind: "normal" },
        stretchPercent: spec.stretchPercent ?? 100,
        opticalSize: spec.opticalSize ?? null,
        subfamilyLabel: spec.subfamilyLabel ?? null
      },
      raw: makeRaw(spec),
      isMonospace: spec.isMonospace ?? false,
      metadataSource: "binary",
      filenameGuess: makeGuess(spec, false)
    }
  };
}

function makeVariable(
  spec: FaceSpec & { readonly axes: VariableAxesSpec }
): RawScannedFace {
  return {
    source: makeSource(spec.path),
    parsed: {
      isVariable: true,
      axes: spec.axes,
      format: spec.format ?? "ttf",
      ttcIndex: null,
      instance: {
        weight: spec.weight ?? 400,
        style: spec.style ?? { kind: "normal" },
        stretchPercent: spec.stretchPercent ?? 100,
        opticalSize: spec.opticalSize ?? null,
        subfamilyLabel: spec.subfamilyLabel ?? null
      },
      raw: makeRaw(spec),
      isMonospace: spec.isMonospace ?? false,
      metadataSource: "binary",
      filenameGuess: makeGuess(spec, true)
    }
  };
}

function singleFamily(faces: readonly RawScannedFace[]): FontFamilyRecord {
  const families = buildRegistry(faces, {});
  const family = families[0];
  if (family === undefined) {
    throw new Error("Expected one family");
  }
  expect(families).toHaveLength(1);
  return family;
}

function faceByPathSuffix(family: FontFamilyRecord, suffix: string): FontFaceRecord {
  const face = family.faces.find((candidate) => candidate.source.path.endsWith(suffix));
  if (face === undefined) {
    throw new Error(`No face with path suffix ${suffix}`);
  }
  return face;
}

function wantSpec(partial: Partial<FontWeightSpec> = {}): FontWeightSpec {
  return {
    weight: 400,
    style: { kind: "normal" },
    stretchPercent: 100,
    opticalSize: null,
    subfamilyLabel: null,
    ...partial
  };
}

function resolvedPath(family: FontFamilyRecord, want: FontWeightSpec): string {
  const face = resolveFace(family, want);
  if (face === null) {
    throw new Error("resolveFace returned null");
  }
  return face.source.path;
}

describe("name normalisation helpers", () => {
  it("normalises family keys by folding marks, case, and punctuation", () => {
    expect(normalizeFamilyKey("  Café   Sans! ")).toBe("cafe sans");
    expect(normalizeFamilyKey("A-B")).toBe("ab");
    expect(normalizeFamilyKey("A B")).toBe("a b");
    expect(normalizeFamilyKey(normalizeFamilyKey("IBM   Plex Sans"))).toBe("ibm plex sans");
  });

  it("cleans display names without changing the case of the rest", () => {
    expect(cleanDisplayName("DM Sans 18pt")).toBe("DM Sans");
    expect(cleanDisplayName("DM Sans 9pt")).toBe("DM Sans");
    expect(cleanDisplayName("Foo Variable")).toBe("Foo");
    expect(cleanDisplayName("Foo Var")).toBe("Foo");
    expect(cleanDisplayName("Foo VariableFont")).toBe("Foo");
    expect(cleanDisplayName("Foo VariableFont 12pt")).toBe("Foo");
    expect(cleanDisplayName("Foo 12pt Variable")).toBe("Foo");
    expect(cleanDisplayName("dM SaNs 18pt")).toBe("dM SaNs");
    expect(cleanDisplayName("  Inter   18pt  ")).toBe("Inter");
  });

  it("builds base slugs and search text", () => {
    expect(buildSlug("DM Sans")).toBe("dm-sans");
    expect(buildSlug("A & B")).toBe("a-and-b");
    expect(buildSlug("Café")).toBe("cafe");
    expect(buildSlug("!!!")).toBe("font");
    expect(buildSearchText("DM Sans", "My Font", ["DM Sans", "dm sans 18pt"])).toBe(
      "dm sans my font dm sans 18pt"
    );
  });

  it("builds deterministic family ids from the normalised cleaned name", () => {
    const id = buildFamilyId("DM Sans");
    expect(id).toMatch(/^f1-[0-9a-f]{16}$/);
    expect(buildFamilyId("DM Sans")).toBe(id);
    expect(buildFamilyId("dm sans")).toBe(id);
    expect(buildFamilyId(cleanDisplayName("DM Sans 18pt"))).toBe(id);
    expect(buildFamilyId("Geist Serif")).not.toBe(id);
  });
});

describe("family grouping", () => {
  it("groups DM Sans variable and statics, and shadows the statics", () => {
    const variable = makeVariable({
      path: "fonts/DMSans-VariableFont_opsz,wght.ttf",
      nameId16: "DM Sans",
      nameId1: "DM Sans 9pt",
      familyGuess: "DM Sans",
      opticalSize: 9,
      axes: {
        opsz: { min: 9, max: 40, default: 9 },
        wght: { min: 100, max: 1000, default: 400 },
        custom: {}
      }
    });
    const static18 = makeStatic({
      path: "fonts/DMSans_18pt-Regular.ttf",
      nameId16: "DM Sans 18pt",
      nameId1: "DM Sans 18pt",
      familyGuess: "DM Sans",
      opticalSize: 18,
      subfamilyLabel: "Regular"
    });
    const regular = makeStatic({
      path: "fonts/DMSans-Regular.ttf",
      nameId16: "DM Sans",
      nameId1: "DM Sans",
      familyGuess: "DM Sans",
      subfamilyLabel: "Regular"
    });

    const family = singleFamily([variable, static18, regular]);
    expect(family.displayName).toBe("DM Sans");
    expect(family.faces).toHaveLength(3);

    const variableFace = faceByPathSuffix(family, "DMSans-VariableFont_opsz,wght.ttf");
    const static18Face = faceByPathSuffix(family, "DMSans_18pt-Regular.ttf");
    const regularFace = faceByPathSuffix(family, "DMSans-Regular.ttf");
    expect(variableFace.isVariable).toBe(true);
    expect(static18Face.shadowedBy).toBe(variableFace.faceId);
    expect(regularFace.shadowedBy).toBe(variableFace.faceId);
    expect(family.activeFaces).toHaveLength(1);
    expect(family.activeFaces[0]?.faceId).toBe(variableFace.faceId);
    expect(family.preferredFace.faceId).toBe(variableFace.faceId);
    expect(family.isVariable).toBe(true);
    expect(family.weights).toContain(100);
    expect(family.weights).toContain(1000);
  });

  it("groups IBM Plex Sans Text with IBM Plex Sans and keeps weight 450", () => {
    const regular = makeStatic({
      path: "fonts/IBMPlexSans-Regular.otf",
      nameId1: "IBM Plex Sans",
      familyGuess: "IBM Plex Sans",
      format: "otf"
    });
    const text = makeStatic({
      path: "fonts/IBMPlexSans-Text.otf",
      nameId16: "IBM Plex Sans",
      nameId1: "IBM Plex Sans Text",
      nameId17: "Text",
      familyGuess: "IBM Plex Sans",
      weight: 450,
      subfamilyLabel: "Text",
      format: "otf"
    });

    const family = singleFamily([regular, text]);
    expect(family.displayName).toBe("IBM Plex Sans");
    expect(family.activeFaces).toHaveLength(2);
    expect(family.weights).toEqual([400, 450]);
    expect(faceByPathSuffix(family, "IBMPlexSans-Text.otf").instance.subfamilyLabel).toBe(
      "Text"
    );
    expect(faceByPathSuffix(family, "IBMPlexSans-Text.otf").instance.weight).toBe(450);
  });

  it("keeps Geist, Geist Serif, IBM Plex Sans, and Condensed distinct", () => {
    const families = buildRegistry(
      [
        makeVariable({
          path: "fonts/Geist-VariableFont.ttf",
          nameId1: "Geist",
          familyGuess: "Geist",
          axes: { wght: { min: 100, max: 900, default: 400 }, custom: {} }
        }),
        makeStatic({
          path: "fonts/GeistSerif-Regular.ttf",
          nameId16: "Geist Serif",
          nameId1: "Geist Serif",
          familyGuess: "Geist Serif"
        }),
        makeStatic({
          path: "fonts/IBMPlexSans-Regular.otf",
          nameId1: "IBM Plex Sans",
          familyGuess: "IBM Plex Sans"
        }),
        makeStatic({
          path: "fonts/IBMPlexSansCondensed-Bold.otf",
          nameId16: "IBM Plex Sans Condensed",
          nameId1: "IBM Plex Sans Cond",
          familyGuess: "IBM Plex Sans Condensed",
          weight: 700,
          stretchPercent: 75
        })
      ],
      {}
    );

    expect(families).toHaveLength(4);
    expect(families.map((family) => family.displayName).sort()).toEqual([
      "Geist",
      "Geist Serif",
      "IBM Plex Sans",
      "IBM Plex Sans Condensed"
    ]);
    const condensed = families.find(
      (family) => family.displayName === "IBM Plex Sans Condensed"
    );
    expect(condensed?.aliases).toContain("IBM Plex Sans Cond");
  });

  it("does not shadow an italic static when the variable face is roman only", () => {
    const family = singleFamily([
      makeVariable({
        path: "fonts/FlexSans-VariableFont.ttf",
        nameId16: "Flex Sans",
        nameId1: "Flex Sans",
        familyGuess: "Flex Sans",
        axes: { wght: { min: 100, max: 900, default: 400 }, custom: {} }
      }),
      makeStatic({
        path: "fonts/FlexSans-Regular.ttf",
        nameId16: "Flex Sans",
        nameId1: "Flex Sans",
        familyGuess: "Flex Sans"
      }),
      makeStatic({
        path: "fonts/FlexSans-Italic.ttf",
        nameId16: "Flex Sans",
        nameId1: "Flex Sans",
        familyGuess: "Flex Sans",
        weight: 700,
        style: { kind: "italic" }
      })
    ]);

    const italic = faceByPathSuffix(family, "FlexSans-Italic.ttf");
    const regular = faceByPathSuffix(family, "FlexSans-Regular.ttf");
    expect(regular.shadowedBy).not.toBeNull();
    expect(italic.shadowedBy).toBeNull();
    expect(family.activeFaces.map((face) => face.faceId)).toContain(italic.faceId);
    expect(family.hasItalic).toBe(true);
  });
});

describe("slugs and custom names", () => {
  it("resolves slug collisions deterministically", () => {
    const families = buildRegistry(
      [
        makeStatic({ path: "fonts/a-b.ttf", nameId1: "A B", familyGuess: "A B" }),
        makeStatic({ path: "fonts/a-b2.ttf", nameId1: "A-B", familyGuess: "A-B" })
      ],
      {}
    );
    expect(families).toHaveLength(2);
    expect(families.map((family) => family.slug).sort()).toEqual(["a-b", "a-b-2"]);
    for (const family of families) {
      expect(family.cssClass).toBe(`font-${family.slug}`);
      expect(family.cssVariable).toBe(`--fm-font-${family.slug}`);
    }
  });

  it("keeps slug and family id stable when a custom name is set", () => {
    const faces = [
      makeStatic({
        path: "fonts/SoloSans-Regular.ttf",
        nameId1: "Solo Sans",
        familyGuess: "Solo Sans"
      })
    ];
    const plain = singleFamily(faces);
    const familyId = plain.familyId;
    const customised = buildRegistry(faces, {
      [familyId]: { customName: "  Totally   Different  ", loadForPerNote: true }
    })[0];
    if (customised === undefined) {
      throw new Error("Expected customised family");
    }

    expect(customised.familyId).toBe(familyId);
    expect(customised.slug).toBe(plain.slug);
    expect(customised.slug).toBe("solo-sans");
    expect(customised.displayName).toBe("Solo Sans");
    expect(customised.customName).toBe("Totally Different");
    expect(customised.effectiveName).toBe("Totally Different");
    expect(customised.loadForPerNote).toBe(true);
    expect(customised.aliases).toContain("Totally Different");
    expect(customised.searchText).toContain("totally different");
  });
});

describe("dedupe", () => {
  it("marks later identical descriptors as duplicates and keeps both faces", () => {
    const family = singleFamily([
      makeStatic({
        path: "fonts/DupSans-Regular.ttf",
        nameId1: "Dup Sans",
        familyGuess: "Dup Sans",
        subfamilyLabel: "Regular"
      }),
      makeStatic({
        path: "fonts/DupSans-Regular-copy.ttf",
        nameId1: "Dup Sans",
        familyGuess: "Dup Sans",
        subfamilyLabel: "Regular"
      })
    ]);

    expect(family.faces).toHaveLength(2);
    expect(family.activeFaces).toHaveLength(1);
    const winner = family.activeFaces[0];
    if (winner === undefined) {
      throw new Error("Expected an active face");
    }
    expect(winner.source.path).toBe("fonts/DupSans-Regular-copy.ttf");
    const loser = family.faces.find((face) => face.faceId !== winner.faceId);
    if (loser === undefined) {
      throw new Error("Expected a duplicate face");
    }
    expect(loser.duplicateOf).toBe(winner.faceId);
    expect(loser.shadowedBy).toBeNull();
  });
});

describe("resolveFace", () => {
  it("picks static faces by weight, style, and subfamily label", () => {
    const family = singleFamily([
      makeStatic({
        path: "fonts/ResolveSans-Regular.ttf",
        nameId1: "Resolve Sans",
        familyGuess: "Resolve Sans"
      }),
      makeStatic({
        path: "fonts/ResolveSans-Bold.ttf",
        nameId1: "Resolve Sans",
        familyGuess: "Resolve Sans",
        weight: 700
      }),
      makeStatic({
        path: "fonts/ResolveSans-Italic.ttf",
        nameId1: "Resolve Sans",
        familyGuess: "Resolve Sans",
        style: { kind: "italic" }
      }),
      makeStatic({
        path: "fonts/ResolveSans-Text.ttf",
        nameId1: "Resolve Sans",
        familyGuess: "Resolve Sans",
        weight: 450,
        subfamilyLabel: "Text"
      })
    ]);

    expect(resolvedPath(family, wantSpec({ weight: 700 }))).toBe(
      "fonts/ResolveSans-Bold.ttf"
    );
    expect(
      resolvedPath(family, wantSpec({ weight: 400, style: { kind: "italic" } }))
    ).toBe("fonts/ResolveSans-Italic.ttf");
    expect(resolvedPath(family, wantSpec({ weight: 450, subfamilyLabel: "Text" }))).toBe(
      "fonts/ResolveSans-Text.ttf"
    );
    expect(resolvedPath(family, wantSpec({ weight: 400, subfamilyLabel: "Text" }))).toBe(
      "fonts/ResolveSans-Text.ttf"
    );
  });

  it("picks the Plex Text 450 face for a 450 request", () => {
    const family = singleFamily([
      makeStatic({
        path: "fonts/IBMPlexSans-Regular.otf",
        nameId1: "IBM Plex Sans",
        familyGuess: "IBM Plex Sans",
        format: "otf"
      }),
      makeStatic({
        path: "fonts/IBMPlexSans-Text.otf",
        nameId16: "IBM Plex Sans",
        nameId1: "IBM Plex Sans Text",
        nameId17: "Text",
        familyGuess: "IBM Plex Sans",
        weight: 450,
        subfamilyLabel: "Text",
        format: "otf"
      })
    ]);

    expect(resolvedPath(family, wantSpec({ weight: 450 }))).toBe(
      "fonts/IBMPlexSans-Text.otf"
    );
    expect(resolvedPath(family, wantSpec({ weight: 450, subfamilyLabel: "Text" }))).toBe(
      "fonts/IBMPlexSans-Text.otf"
    );
  });

  it("prefers an italic static over a roman variable for an italic request", () => {
    const family = singleFamily([
      makeVariable({
        path: "fonts/FlexSans-VariableFont.ttf",
        nameId16: "Flex Sans",
        nameId1: "Flex Sans",
        familyGuess: "Flex Sans",
        axes: { wght: { min: 100, max: 900, default: 400 }, custom: {} }
      }),
      makeStatic({
        path: "fonts/FlexSans-Italic600.ttf",
        nameId16: "Flex Sans",
        nameId1: "Flex Sans",
        familyGuess: "Flex Sans",
        weight: 600,
        style: { kind: "italic" }
      })
    ]);

    expect(
      resolvedPath(family, wantSpec({ weight: 600, style: { kind: "italic" } }))
    ).toBe("fonts/FlexSans-Italic600.ttf");
    expect(resolvedPath(family, wantSpec({ weight: 600 }))).toBe(
      "fonts/FlexSans-VariableFont.ttf"
    );
  });

  it("returns null for a family with no faces", () => {
    const family = singleFamily([
      makeStatic({ path: "fonts/SoloSans-Regular.ttf", nameId1: "Solo Sans" })
    ]);
    expect(resolveFace({ ...family, faces: [], activeFaces: [] }, wantSpec())).toBeNull();
  });
});

describe("buildLibrarySnapshot", () => {
  it("indexes families by id and slug and reports diagnostics", () => {
    const faces = [
      makeStatic({ path: "fonts/Alpha-Regular.ttf", nameId1: "Alpha" }),
      makeStatic({ path: "fonts/Beta-Regular.ttf", nameId1: "Beta" })
    ];
    const snapshot = buildLibrarySnapshot(faces, {}, { scanCount: 3 });

    expect(snapshot.families).toHaveLength(2);
    expect(snapshot.byId.size).toBe(2);
    expect(snapshot.bySlug.size).toBe(2);
    expect(snapshot.bySlug.get("alpha")?.displayName).toBe("Alpha");
    expect(snapshot.diagnostics.scanCount).toBe(3);
    expect(snapshot.diagnostics.totalFaceCount).toBe(2);
    expect(snapshot.diagnostics.totalFamilyCount).toBe(2);
    expect(snapshot.diagnostics.cacheStatus).toBe("warm");
    expect(snapshot.diagnostics.warningMessages).toEqual([]);
  });

  it("reports an empty snapshot for no faces", () => {
    const snapshot = buildLibrarySnapshot([]);
    expect(snapshot.families).toEqual([]);
    expect(snapshot.byId.size).toBe(0);
    expect(snapshot.bySlug.size).toBe(0);
    expect(snapshot.diagnostics.totalFaceCount).toBe(0);
    expect(snapshot.diagnostics.totalFamilyCount).toBe(0);
    expect(snapshot.diagnostics.cacheStatus).toBe("empty");
  });

  it("prevents italic-only variable faces from shadowing upright statics and roman variables from shadowing italic statics", () => {
    const uprightStatic = makeStatic({
      path: "fonts/Guard-Regular.ttf",
      nameId1: "Guard",
      weight: 400,
      style: { kind: "normal" }
    });
    const italicStatic = makeStatic({
      path: "fonts/Guard-BlackItalic.ttf",
      nameId1: "Guard",
      weight: 900,
      style: { kind: "italic" }
    });
    const italicOnlyVar = makeVariable({
      path: "fonts/Guard-ItalicVar.ttf",
      nameId1: "Guard",
      nameId16: "Guard",
      weight: 400,
      style: { kind: "italic" },
      axes: { wght: { min: 100, default: 400, max: 700 }, custom: {} }
    });
    const romanVar = makeVariable({
      path: "fonts/Guard-RomanVar.ttf",
      nameId1: "Guard",
      nameId16: "Guard",
      weight: 400,
      style: { kind: "normal" },
      axes: { wght: { min: 100, default: 400, max: 900 }, custom: {} }
    });

    const withItalicVarOnly = buildRegistry([uprightStatic, italicOnlyVar], {});
    expect(withItalicVarOnly[0]?.activeFaces.map((f) => f.source.path)).toContain("fonts/Guard-Regular.ttf");

    const withBothVars = buildRegistry([italicStatic, italicOnlyVar, romanVar], {});
    expect(withBothVars[0]?.activeFaces.map((f) => f.source.path)).toContain("fonts/Guard-BlackItalic.ttf");
  });
});

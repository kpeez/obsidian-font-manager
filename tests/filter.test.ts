import { describe, expect, it } from "vitest";
import {
  familyBadges,
  familyMetaLine,
  filterFamilies,
  formatFaceCount,
  formatWeightList,
  normalizeSearchText
} from "../src/ui/filter";
import {
  asFaceId,
  asFamilyId,
  type FamilyId,
  type FontFaceRecord,
  type FontFamilyRecord,
  type FontVariationState,
  type VaultPath
} from "../src/types";

function makeFace(
  familyId: FamilyId,
  weight: number,
  index: number,
  isVariable: boolean
): FontFaceRecord {
  const variation: FontVariationState = isVariable
    ? {
        isVariable: true,
        axes: { wght: { min: 100, max: 900, default: 400 }, custom: {} }
      }
    : { isVariable: false, axes: null };
  return {
    ...variation,
    faceId: asFaceId(`face:${familyId}:${index}`),
    familyId,
    source: { kind: "vault", path: "fonts/test.ttf" as VaultPath, size: 1024, mtime: 1 },
    ttcIndex: null,
    format: "ttf",
    instance: {
      weight,
      style: { kind: "normal" },
      stretchPercent: 100,
      opticalSize: null,
      subfamilyLabel: null
    },
    raw: {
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
    },
    isMonospace: false,
    metadataSource: "binary",
    shadowedBy: null,
    duplicateOf: null
  };
}

interface MakeFamilyOptions {
  readonly displayName?: string;
  readonly effectiveName?: string;
  readonly slug?: string;
  readonly searchText?: string;
  readonly weights?: readonly number[];
  readonly activeFaceCount?: number;
  readonly isVariable?: boolean;
  readonly isMonospace?: boolean;
  readonly isMultiWeight?: boolean;
  readonly hasItalic?: boolean;
}

let familySequence = 0;

function makeFamily(options: MakeFamilyOptions = {}): FontFamilyRecord {
  familySequence += 1;
  const familyId = asFamilyId(`f1-${familySequence.toString(16).padStart(16, "0")}`);
  const displayName = options.displayName ?? "Geist Serif";
  const effectiveName = options.effectiveName ?? displayName;
  const slug = options.slug ?? "geist-serif";
  const weights = options.weights ?? [400];
  const isVariable = options.isVariable ?? false;
  const activeFaceCount = options.activeFaceCount ?? Math.max(weights.length, 1);
  const activeFaces = Array.from({ length: activeFaceCount }, (_, index) => {
    const weight = weights[index] ?? weights[0] ?? 400;
    return makeFace(familyId, weight, index, isVariable);
  });
  const preferredFace = activeFaces[0] ?? makeFace(familyId, 400, 0, isVariable);
  return {
    familyId,
    displayName,
    customName: null,
    effectiveName,
    aliases: [],
    slug,
    cssVariable: `--font-${slug}`,
    cssClass: `font-${slug}`,
    faces: activeFaces,
    activeFaces,
    preferredFace,
    isVariable,
    isMonospace: options.isMonospace ?? false,
    isMultiWeight: options.isMultiWeight ?? new Set(weights).size > 1,
    weights,
    hasItalic: options.hasItalic ?? false,
    loadForPerNote: false,
    searchText: options.searchText ?? `${displayName} ${effectiveName}`
  };
}

function sampleFamilies() {
  const geistSerif = makeFamily({
    displayName: "Geist Serif",
    effectiveName: "Geist Serif",
    slug: "geist-serif",
    searchText: "geist serif reading text",
    weights: [400, 700],
    activeFaceCount: 2
  });
  const plexSerif = makeFamily({
    displayName: "IBM Plex Serif",
    effectiveName: "IBM Plex Serif",
    slug: "ibm-plex-serif",
    weights: [400],
    activeFaceCount: 1,
    hasItalic: true
  });
  const jetBrainsMono = makeFamily({
    displayName: "JetBrains Mono",
    effectiveName: "JetBrains Mono",
    slug: "jetbrains-mono",
    weights: [400, 700],
    activeFaceCount: 2,
    isMonospace: true
  });
  const inter = makeFamily({
    displayName: "Inter",
    effectiveName: "Inter",
    slug: "inter",
    weights: [100, 400, 900],
    activeFaceCount: 1,
    isVariable: true
  });
  return {
    geistSerif,
    plexSerif,
    jetBrainsMono,
    inter,
    families: [plexSerif, geistSerif, jetBrainsMono, inter]
  };
}

describe("normalizeSearchText", () => {
  it("lowercases and keeps only letters and digits", () => {
    expect(normalizeSearchText("GeistSerif")).toBe("geistserif");
    expect(normalizeSearchText("geist serif")).toBe("geistserif");
    expect(normalizeSearchText("GEIST-SERIF")).toBe("geistserif");
    expect(normalizeSearchText("IBM Plex Mono 400!")).toBe("ibmplexmono400");
    expect(normalizeSearchText("")).toBe("");
    expect(normalizeSearchText("---")).toBe("");
  });
});

describe("filterFamilies", () => {
  it("matches every family for an empty query and preserves order", () => {
    const { families } = sampleFamilies();
    const result = filterFamilies(families, "", "all");
    expect(result).toEqual(families);
    expect(result.map((family) => family.displayName)).toEqual([
      "IBM Plex Serif",
      "Geist Serif",
      "JetBrains Mono",
      "Inter"
    ]);
  });

  it("treats punctuation-only and whitespace-only queries as empty", () => {
    const { families } = sampleFamilies();
    expect(filterFamilies(families, "   ", "all")).toEqual(families);
    expect(filterFamilies(families, "---", "all")).toEqual(families);
  });

  it("matches case, space, and punctuation insensitively", () => {
    const { families, geistSerif } = sampleFamilies();
    for (const query of ["GeistSerif", "geist serif", "GEIST-SERIF", "geist-serif", " Geist  Serif! "]) {
      expect(filterFamilies(families, query, "all")).toEqual([geistSerif]);
    }
  });

  it("matches against slug, effective name, display name, and search text", () => {
    const { families, jetBrainsMono, plexSerif } = sampleFamilies();
    expect(filterFamilies(families, "jetbrainsmono", "all")).toEqual([jetBrainsMono]);
    expect(filterFamilies(families, "ibmplexserif", "all")).toEqual([plexSerif]);

    const byEffectiveName = makeFamily({
      displayName: "Display Name",
      effectiveName: "Effective Name",
      slug: "display-name",
      searchText: "plain text"
    });
    expect(filterFamilies([byEffectiveName], "effectivename", "all")).toEqual([byEffectiveName]);

    const bySearchText = makeFamily({
      displayName: "Plain",
      effectiveName: "Plain",
      slug: "plain",
      searchText: "unique searchable phrase"
    });
    expect(filterFamilies([bySearchText], "searchablephrase", "all")).toEqual([bySearchText]);
  });

  it("returns no families when nothing matches", () => {
    const { families } = sampleFamilies();
    expect(filterFamilies(families, "nonexistentfont", "all")).toEqual([]);
  });

  it("applies each filter kind", () => {
    const { families, geistSerif, inter, jetBrainsMono } = sampleFamilies();
    expect(filterFamilies(families, "", "variable")).toEqual([inter]);
    expect(filterFamilies(families, "", "multi-weight")).toEqual([geistSerif, jetBrainsMono, inter]);
    expect(filterFamilies(families, "", "monospace")).toEqual([jetBrainsMono]);
    expect(filterFamilies(families, "", "all")).toEqual(families);
  });

  it("combines search with the filter", () => {
    const { families, geistSerif, jetBrainsMono } = sampleFamilies();
    expect(filterFamilies(families, "serif", "multi-weight")).toEqual([geistSerif]);
    expect(filterFamilies(families, "mono", "monospace")).toEqual([jetBrainsMono]);
    expect(filterFamilies(families, "serif", "variable")).toEqual([]);
  });

  it("preserves input order for multiple matches", () => {
    const { families, geistSerif, plexSerif } = sampleFamilies();
    expect(filterFamilies(families, "serif", "all")).toEqual([plexSerif, geistSerif]);
  });

  it("does not mutate the input array", () => {
    const { families } = sampleFamilies();
    const input: readonly FontFamilyRecord[] = Object.freeze([...families]);
    const snapshot = [...input];
    const result = filterFamilies(input, "serif", "all");
    expect(input).toEqual(snapshot);
    expect(result).not.toBe(input);
    expect(result).toHaveLength(2);
  });
});

describe("formatWeightList", () => {
  it("lists unique weights sorted ascending", () => {
    expect(formatWeightList(makeFamily({ weights: [700, 400, 700, 100] }))).toBe("100, 400, 700");
    expect(formatWeightList(makeFamily({ weights: [400] }))).toBe("400");
  });

  it("falls back to Regular when there are no weights", () => {
    expect(formatWeightList(makeFamily({ weights: [] }))).toBe("Regular");
  });
});

describe("formatFaceCount", () => {
  it("singularizes one face and uses the plural otherwise", () => {
    expect(formatFaceCount(makeFamily({ activeFaceCount: 1 }))).toBe("1 face");
    expect(formatFaceCount(makeFamily({ activeFaceCount: 0 }))).toBe("0 faces");
    expect(formatFaceCount(makeFamily({ activeFaceCount: 3 }))).toBe("3 faces");
  });
});

describe("familyBadges", () => {
  it("returns no badges for a plain family", () => {
    expect(familyBadges(makeFamily())).toEqual([]);
  });

  it("orders badges as Variable, Monospace, weights, Italic", () => {
    const family = makeFamily({
      isVariable: true,
      isMonospace: true,
      hasItalic: true,
      weights: [700, 400, 400]
    });
    expect(familyBadges(family)).toEqual(["Variable", "Monospace", "2 weights", "Italic"]);
  });

  it("counts distinct weights and omits the badge for a single weight", () => {
    expect(familyBadges(makeFamily({ weights: [400, 400], hasItalic: true }))).toEqual(["Italic"]);
    expect(familyBadges(makeFamily({ isVariable: true }))).toEqual(["Variable"]);
  });
});

describe("familyMetaLine", () => {
  it("joins the face count and weight list", () => {
    expect(familyMetaLine(makeFamily({ weights: [700, 400], activeFaceCount: 2 }))).toBe(
      "2 faces · 400, 700"
    );
    expect(familyMetaLine(makeFamily({ weights: [], activeFaceCount: 1 }))).toBe("1 face · Regular");
  });

  it("appends Variable for variable families", () => {
    expect(
      familyMetaLine(makeFamily({ weights: [400], activeFaceCount: 1, isVariable: true }))
    ).toBe("1 face · 400 · Variable");
  });
});

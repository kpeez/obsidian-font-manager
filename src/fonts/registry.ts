import { normalizeAliasName } from "../settings";
import {
  asFaceId,
  asFamilyId,
  type AxisRangeSpec,
  type FaceId,
  type FamilyAliasSetting,
  type FamilyId,
  type FontFaceRecord,
  type FontFaceSource,
  type FontFamilyRecord,
  type FontStyle,
  type FontWeightSpec,
  type LibraryDiagnostics,
  type LibrarySnapshot,
  type ParsedFaceData
} from "../types";

export interface RawScannedFace {
  readonly source: FontFaceSource;
  readonly parsed: ParsedFaceData;
}

const BASE_LOCALE_OPTIONS = { sensitivity: "base" } as const;
const FAMILY_SORT_OPTIONS = {
  sensitivity: "base",
  ignorePunctuation: true,
  numeric: true
} as const;

export function normalizeFamilyKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTrailingPt(value: string): string {
  let result = value;
  for (;;) {
    const next = result.replace(/\s*\d+pt$/i, "").trim();
    if (next === result) {
      return result;
    }
    result = next;
  }
}

function stripTrailingVarWord(value: string): string {
  let result = value;
  for (;;) {
    const next = result.replace(/(?:^|[\s_-]+)(var|variable)$/i, "").trim();
    if (next === result) {
      return result;
    }
    result = next;
  }
}

function stripTrailingVariableFont(value: string): string {
  let result = value;
  for (;;) {
    const next = result.replace(/[\s_-]*variablefont$/i, "").trim();
    if (next === result) {
      return result;
    }
    result = next;
  }
}

export function cleanDisplayName(raw: string): string {
  let result = raw.trim().replace(/\s+/g, " ");
  result = stripTrailingPt(result);
  result = stripTrailingVarWord(result);
  result = stripTrailingVariableFont(result);
  result = stripTrailingPt(result);
  return result.trim().replace(/\s+/g, " ");
}

function fnv1a64Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = 14695981039346656037n;
  const prime = 1099511628211n;
  const mask = (1n << 64n) - 1n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

export function buildFamilyId(normalizedDisplayName: string): FamilyId {
  const key = normalizeFamilyKey(normalizedDisplayName);
  return asFamilyId(`f1-${fnv1a64Hex(key)}`);
}

export function buildSlug(displayName: string): string {
  const stripped = displayName.normalize("NFKD").replace(/\p{Mn}/gu, "");
  const withAnd = stripped.replace(/&/g, " and ");
  const slug = withAnd
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "font";
}

export function buildSearchText(
  displayName: string,
  customName: string | null,
  aliases: readonly string[]
): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  const add = (raw: string): void => {
    const key = normalizeFamilyKey(raw);
    if (key.length > 0 && !seen.has(key)) {
      seen.add(key);
      parts.push(key);
    }
  };
  add(displayName);
  if (customName !== null) {
    add(customName);
  }
  for (const alias of aliases) {
    add(alias);
  }
  return parts.join(" ");
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareByEffectiveName(
  a: { readonly effectiveName: string; readonly familyId: FamilyId },
  b: { readonly effectiveName: string; readonly familyId: FamilyId }
): number {
  const compared = a.effectiveName.localeCompare(
    b.effectiveName,
    undefined,
    FAMILY_SORT_OPTIONS
  );
  return compared !== 0 ? compared : compareStrings(a.familyId, b.familyId);
}

function axisRangeString(axis: AxisRangeSpec | undefined): string {
  return axis === undefined ? "" : `${axis.min}-${axis.max}-${axis.default}`;
}

function weightOrRange(parsed: ParsedFaceData): string {
  if (parsed.isVariable && parsed.axes.wght !== undefined) {
    return axisRangeString(parsed.axes.wght);
  }
  return String(parsed.instance.weight);
}

function styleKey(style: FontStyle): string {
  switch (style.kind) {
    case "normal":
      return "normal";
    case "italic":
      return "italic";
    case "oblique":
      return `oblique:${style.angleDeg ?? ""}`;
    default: {
      const exhaustive: never = style;
      return exhaustive;
    }
  }
}

function stretchOrRange(parsed: ParsedFaceData): string {
  if (parsed.isVariable && parsed.axes.wdth !== undefined) {
    return axisRangeString(parsed.axes.wdth);
  }
  return String(parsed.instance.stretchPercent);
}

function opticalKey(parsed: ParsedFaceData): string {
  if (parsed.isVariable && parsed.axes.opsz !== undefined) {
    return axisRangeString(parsed.axes.opsz);
  }
  return String(parsed.instance.opticalSize);
}

function subfamilyKey(label: string | null): string {
  return label === null ? "" : label.toLowerCase();
}

interface NameCandidate {
  readonly name: string;
  readonly priority: number;
}

function collectCandidates(parsed: ParsedFaceData): NameCandidate[] {
  const candidates: NameCandidate[] = [];
  const add = (raw: string | null, priority: number): void => {
    if (raw === null) {
      return;
    }
    const cleaned = cleanDisplayName(raw);
    if (cleaned.length > 0) {
      candidates.push({ name: cleaned, priority });
    }
  };
  add(parsed.raw.nameId16, 3);
  add(parsed.raw.nameId1, 2);
  add(parsed.filenameGuess.familyGuess, 1);
  return candidates;
}

interface GroupItem {
  readonly raw: RawScannedFace;
  readonly chosenName: string;
  readonly chosenPriority: number;
  readonly candidateNames: readonly string[];
}

interface MutableFace {
  readonly parsed: ParsedFaceData;
  readonly source: FontFaceSource;
  readonly faceId: FaceId;
  readonly familyId: FamilyId;
  shadowedBy: FaceId | null;
  duplicateOf: FaceId | null;
}

function faceDescriptor(raw: RawScannedFace): string {
  const { parsed, source } = raw;
  return [
    `${source.kind}:${source.path}`,
    parsed.ttcIndex ?? "",
    parsed.format,
    weightOrRange(parsed),
    styleKey(parsed.instance.style),
    stretchOrRange(parsed),
    parsed.instance.opticalSize ?? "",
    parsed.instance.subfamilyLabel ?? "",
    parsed.isVariable ? "1" : "0"
  ].join("|");
}

function makeMutableFace(raw: RawScannedFace, familyId: FamilyId): MutableFace {
  return {
    parsed: raw.parsed,
    source: raw.source,
    faceId: asFaceId(`${familyId}:${fnv1a64Hex(faceDescriptor(raw))}`),
    familyId,
    shadowedBy: null,
    duplicateOf: null
  };
}

function styleOrder(style: FontStyle): number {
  switch (style.kind) {
    case "normal":
      return 0;
    case "italic":
      return 1;
    case "oblique":
      return 2;
    default: {
      const exhaustive: never = style;
      return exhaustive;
    }
  }
}

function faceSortWeight(parsed: ParsedFaceData): number {
  return parsed.isVariable && parsed.axes.wght !== undefined
    ? parsed.axes.wght.min
    : parsed.instance.weight;
}

function faceSortStretch(parsed: ParsedFaceData): number {
  return parsed.isVariable && parsed.axes.wdth !== undefined
    ? parsed.axes.wdth.min
    : parsed.instance.stretchPercent;
}

function compareSubfamily(a: string | null, b: string | null): number {
  if (a === null && b === null) {
    return 0;
  }
  if (a === null) {
    return -1;
  }
  if (b === null) {
    return 1;
  }
  return a.localeCompare(b, undefined, BASE_LOCALE_OPTIONS);
}

function compareOptical(a: number | null, b: number | null): number {
  if (a === null && b === null) {
    return 0;
  }
  if (a === null) {
    return -1;
  }
  if (b === null) {
    return 1;
  }
  return a - b;
}

function compareMutableFaceSort(a: MutableFace, b: MutableFace): number {
  const byWeight = faceSortWeight(a.parsed) - faceSortWeight(b.parsed);
  if (byWeight !== 0) {
    return byWeight;
  }
  const byStyle = styleOrder(a.parsed.instance.style) - styleOrder(b.parsed.instance.style);
  if (byStyle !== 0) {
    return byStyle;
  }
  const byStretch = faceSortStretch(a.parsed) - faceSortStretch(b.parsed);
  if (byStretch !== 0) {
    return byStretch;
  }
  const byOptical = compareOptical(a.parsed.instance.opticalSize, b.parsed.instance.opticalSize);
  if (byOptical !== 0) {
    return byOptical;
  }
  const bySubfamily = compareSubfamily(
    a.parsed.instance.subfamilyLabel,
    b.parsed.instance.subfamilyLabel
  );
  if (bySubfamily !== 0) {
    return bySubfamily;
  }
  const byPath = compareStrings(a.source.path, b.source.path);
  if (byPath !== 0) {
    return byPath;
  }
  return compareStrings(a.faceId, b.faceId);
}

function rangeIncludes(axis: AxisRangeSpec, value: number): boolean {
  return value >= axis.min && value <= axis.max;
}

function variableHasItalicCoverage(parsed: ParsedFaceData): boolean {
  if (!parsed.isVariable) {
    return parsed.instance.style.kind === "italic";
  }
  const ital = parsed.axes.ital;
  return (
    (ital !== undefined && rangeIncludes(ital, 1)) ||
    parsed.instance.style.kind === "italic"
  );
}

function variableCoversStatic(
  variable: ParsedFaceData,
  staticFace: ParsedFaceData,
  familyHasItalicVariable: boolean
): boolean {
  if (!variable.isVariable || staticFace.isVariable) {
    return false;
  }
  const wght = variable.axes.wght;
  if (wght === undefined) {
    return false;
  }
  if (!rangeIncludes(wght, staticFace.instance.weight)) {
    return false;
  }

  const staticStyle = staticFace.instance.style;
  const variableStyle = variable.instance.style;
  if (staticStyle.kind === "normal") {
    const ital = variable.axes.ital;
    const styleOk =
      (ital !== undefined && rangeIncludes(ital, 0)) ||
      (ital === undefined && variableStyle.kind === "normal");
    if (!styleOk) {
      return false;
    }
  } else if (staticStyle.kind === "italic") {
    const ital = variable.axes.ital;
    const styleOk =
      (ital !== undefined && rangeIncludes(ital, 1)) ||
      (variableStyle.kind === "italic" && (familyHasItalicVariable || ital === undefined));
    if (!styleOk) {
      return false;
    }
  } else {
    const slnt = variable.axes.slnt;
    const styleOk =
      (slnt !== undefined && slnt.min < 0) || variableStyle.kind === "oblique";
    if (!styleOk) {
      return false;
    }
  }

  const wdth = variable.axes.wdth;
  if (wdth !== undefined && !rangeIncludes(wdth, staticFace.instance.stretchPercent)) {
    return false;
  }

  const opsz = variable.axes.opsz;
  if (opsz !== undefined) {
    const optical = staticFace.instance.opticalSize;
    if (optical !== null && !rangeIncludes(opsz, optical)) {
      return false;
    }
  }

  return true;
}

function applyShadowing(mutables: readonly MutableFace[]): void {
  const variables = mutables.filter((face) => face.parsed.isVariable);
  if (variables.length === 0) {
    return;
  }
  const familyHasItalicVariable = variables.some((face) =>
    variableHasItalicCoverage(face.parsed)
  );
  for (const staticFace of mutables) {
    if (staticFace.parsed.isVariable) {
      continue;
    }
    for (const variable of variables) {
      if (variableCoversStatic(variable.parsed, staticFace.parsed, familyHasItalicVariable)) {
        staticFace.shadowedBy = variable.faceId;
        break;
      }
    }
  }
}

function preferredStaticRank(face: MutableFace): number {
  if (face.parsed.isVariable) {
    return 0;
  }
  const label = face.parsed.instance.subfamilyLabel;
  const preferredLabel =
    label === null || label.toLowerCase() === "regular" || label.toLowerCase() === "roman";
  return face.parsed.instance.opticalSize === null && preferredLabel ? 0 : 1;
}

function opticalDistanceFrom18(optical: number | null): number {
  return optical === null ? 0 : Math.abs(optical - 18);
}

function compareDedupePreference(a: MutableFace, b: MutableFace): number {
  const byVariable =
    (a.parsed.isVariable ? 0 : 1) - (b.parsed.isVariable ? 0 : 1);
  if (byVariable !== 0) {
    return byVariable;
  }
  const byStaticRank = preferredStaticRank(a) - preferredStaticRank(b);
  if (byStaticRank !== 0) {
    return byStaticRank;
  }
  const byOptical =
    opticalDistanceFrom18(a.parsed.instance.opticalSize) -
    opticalDistanceFrom18(b.parsed.instance.opticalSize);
  if (byOptical !== 0) {
    return byOptical;
  }
  const byPath = compareStrings(a.source.path, b.source.path);
  if (byPath !== 0) {
    return byPath;
  }
  return compareStrings(a.faceId, b.faceId);
}

function dedupeKey(face: MutableFace): string {
  const { parsed } = face;
  return [
    weightOrRange(parsed),
    styleKey(parsed.instance.style),
    stretchOrRange(parsed),
    opticalKey(parsed),
    subfamilyKey(parsed.instance.subfamilyLabel),
    parsed.isVariable ? "1" : "0"
  ].join("|");
}

function applyDedupe(mutables: readonly MutableFace[]): void {
  const groups = new Map<string, MutableFace[]>();
  for (const face of mutables) {
    if (face.shadowedBy !== null) {
      continue;
    }
    const key = dedupeKey(face);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [face]);
    } else {
      group.push(face);
    }
  }
  for (const group of groups.values()) {
    if (group.length < 2) {
      continue;
    }
    const sorted = [...group].sort(compareDedupePreference);
    const winner = sorted[0];
    if (winner === undefined) {
      continue;
    }
    for (const loser of sorted.slice(1)) {
      loser.duplicateOf = winner.faceId;
    }
  }
}

function toFontFaceRecord(face: MutableFace): FontFaceRecord {
  const base = {
    faceId: face.faceId,
    familyId: face.familyId,
    source: face.source,
    ttcIndex: face.parsed.ttcIndex,
    format: face.parsed.format,
    instance: face.parsed.instance,
    raw: face.parsed.raw,
    isMonospace: face.parsed.isMonospace,
    metadataSource: face.parsed.metadataSource,
    shadowedBy: face.shadowedBy,
    duplicateOf: face.duplicateOf
  };
  if (face.parsed.isVariable) {
    return { isVariable: true, axes: face.parsed.axes, ...base };
  }
  return { isVariable: false, axes: null, ...base };
}

function pickDisplayName(items: readonly GroupItem[]): string {
  const votes = new Map<string, { name: string; weight: number; maxPriority: number }>();
  for (const item of items) {
    const existing = votes.get(item.chosenName);
    if (existing === undefined) {
      votes.set(item.chosenName, {
        name: item.chosenName,
        weight: item.chosenPriority,
        maxPriority: item.chosenPriority
      });
    } else {
      votes.set(item.chosenName, {
        name: existing.name,
        weight: existing.weight + item.chosenPriority,
        maxPriority: Math.max(existing.maxPriority, item.chosenPriority)
      });
    }
  }

  let best: { name: string; weight: number; maxPriority: number } | undefined;
  for (const candidate of votes.values()) {
    if (
      best === undefined ||
      candidate.weight > best.weight ||
      (candidate.weight === best.weight && candidate.maxPriority > best.maxPriority) ||
      (candidate.weight === best.weight &&
        candidate.maxPriority === best.maxPriority &&
        candidate.name.localeCompare(best.name, undefined, BASE_LOCALE_OPTIONS) < 0)
    ) {
      best = candidate;
    }
  }
  return best?.name ?? "Unknown";
}

function buildFamilyAliases(
  displayName: string,
  customName: string | null,
  items: readonly GroupItem[]
): string[] {
  const collected: string[] = [displayName];
  for (const item of items) {
    for (const name of item.candidateNames) {
      collected.push(name);
    }
  }
  if (customName !== null) {
    collected.push(customName);
  }
  collected.sort((a, b) => a.localeCompare(b, undefined, BASE_LOCALE_OPTIONS));

  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const name of collected) {
    if (name.length === 0) {
      continue;
    }
    const key = normalizeFamilyKey(name);
    if (key.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    aliases.push(name);
  }
  aliases.sort((a, b) => a.localeCompare(b, undefined, BASE_LOCALE_OPTIONS));
  return aliases;
}

interface PreliminaryFamily {
  readonly familyId: FamilyId;
  readonly displayName: string;
  readonly customName: string | null;
  readonly effectiveName: string;
  readonly aliases: readonly string[];
  readonly baseSlug: string;
  readonly faces: readonly FontFaceRecord[];
  readonly activeFaces: readonly FontFaceRecord[];
  readonly preferredFace: FontFaceRecord;
  readonly isVariable: boolean;
  readonly isMonospace: boolean;
  readonly isMultiWeight: boolean;
  readonly weights: readonly number[];
  readonly hasItalic: boolean;
  readonly loadForPerNote: boolean;
  readonly searchText: string;
}

export function buildRegistry(
  faces: readonly RawScannedFace[],
  aliases: Readonly<Record<string, FamilyAliasSetting>>
): FontFamilyRecord[] {
  const groups = new Map<string, GroupItem[]>();
  for (const raw of faces) {
    const candidates = collectCandidates(raw.parsed);
    let chosen = candidates[0] ?? { name: "Unknown", priority: 1 };
    if (normalizeFamilyKey(chosen.name).length === 0) {
      chosen = { name: "Unknown", priority: chosen.priority };
    }
    const key = normalizeFamilyKey(chosen.name);
    const item: GroupItem = {
      raw,
      chosenName: chosen.name,
      chosenPriority: chosen.priority,
      candidateNames:
        candidates.length > 0 ? candidates.map((candidate) => candidate.name) : ["Unknown"]
    };
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [item]);
    } else {
      group.push(item);
    }
  }

  const preliminaries: PreliminaryFamily[] = [];
  for (const items of groups.values()) {
    const displayName = pickDisplayName(items);
    const familyId = buildFamilyId(displayName);

    const mutables = items.map((item) => makeMutableFace(item.raw, familyId));
    mutables.sort(compareMutableFaceSort);
    applyShadowing(mutables);
    applyDedupe(mutables);

    const records = mutables.map(toFontFaceRecord);
    const activeFaces = records.filter(
      (face) => face.shadowedBy === null && face.duplicateOf === null
    );

    const setting = aliases[familyId];
    const customName = normalizeAliasName(setting?.customName ?? null);
    const effectiveName = customName ?? displayName;
    const familyAliases = buildFamilyAliases(displayName, customName, items);

    const weightSet = new Set<number>();
    for (const face of activeFaces) {
      if (face.isVariable && face.axes.wght !== undefined) {
        weightSet.add(face.axes.wght.min);
        weightSet.add(face.axes.wght.default);
        weightSet.add(face.axes.wght.max);
      } else {
        weightSet.add(face.instance.weight);
      }
    }
    const weights = [...weightSet].sort((a, b) => a - b);

    const hasVariableWeightRange = activeFaces.some(
      (face) =>
        face.isVariable &&
        face.axes.wght !== undefined &&
        face.axes.wght.max > face.axes.wght.min
    );

    const hasItalic = records.some((face) => {
      if (face.instance.style.kind !== "normal") {
        return true;
      }
      if (!face.isVariable) {
        return false;
      }
      const ital = face.axes.ital;
      if (ital !== undefined && ital.max >= 0.5) {
        return true;
      }
      const slnt = face.axes.slnt;
      return slnt !== undefined && slnt.min < 0;
    });

    const firstVariable = activeFaces.find((face) => face.isVariable);
    const regularFace = activeFaces.find(
      (face) =>
        !face.isVariable &&
        face.instance.weight === 400 &&
        face.instance.style.kind === "normal" &&
        (face.instance.subfamilyLabel === null ||
          face.instance.subfamilyLabel.toLowerCase() === "regular")
    );
    const preferredFace =
      firstVariable ?? regularFace ?? activeFaces[0] ?? records[0];
    if (preferredFace === undefined) {
      throw new Error(`Family ${familyId} has no faces`);
    }

    preliminaries.push({
      familyId,
      displayName,
      customName,
      effectiveName,
      aliases: familyAliases,
      baseSlug: buildSlug(displayName),
      faces: records,
      activeFaces,
      preferredFace,
      isVariable: activeFaces.some((face) => face.isVariable),
      isMonospace: records.some((face) => face.isMonospace),
      isMultiWeight: weights.length > 1 || hasVariableWeightRange,
      weights,
      hasItalic,
      loadForPerNote: setting?.loadForPerNote ?? false,
      searchText: buildSearchText(displayName, customName, familyAliases)
    });
  }

  const slugOrder = [...preliminaries].sort((a, b) => {
    const byDisplay = a.displayName.localeCompare(b.displayName, undefined, {
      sensitivity: "base",
      ignorePunctuation: true,
      numeric: true
    });
    if (byDisplay !== 0) {
      return byDisplay;
    }
    return a.familyId < b.familyId ? -1 : a.familyId > b.familyId ? 1 : 0;
  });

  const usedSlugs = new Set<string>();
  const slugByFamilyId = new Map<FamilyId, string>();
  for (const preliminary of slugOrder) {
    let slug = preliminary.baseSlug;
    let suffix = 2;
    while (usedSlugs.has(slug)) {
      slug = `${preliminary.baseSlug}-${suffix}`;
      suffix += 1;
    }
    usedSlugs.add(slug);
    slugByFamilyId.set(preliminary.familyId, slug);
  }

  preliminaries.sort(compareByEffectiveName);

  return preliminaries.map((preliminary) => {
    const slug = slugByFamilyId.get(preliminary.familyId) ?? preliminary.baseSlug;
    return {
      ...preliminary,
      slug,
      cssVariable: `--fm-font-${slug}`,
      cssClass: `font-${slug}`
    };
  });
}

export function buildLibrarySnapshot(
  faces: readonly RawScannedFace[],
  aliases: Readonly<Record<string, FamilyAliasSetting>> = {},
  diagnostics?: Partial<LibraryDiagnostics>
): LibrarySnapshot {
  const families = buildRegistry(faces, aliases);
  const byId = new Map<FamilyId, FontFamilyRecord>();
  const bySlug = new Map<string, FontFamilyRecord>();
  for (const family of families) {
    byId.set(family.familyId, family);
    bySlug.set(family.slug, family);
  }

  const defaults: LibraryDiagnostics = {
    scanCount: 0,
    lastScanMs: 0,
    cacheStatus: families.length > 0 ? "warm" : "empty",
    loadedFaceCount: 0,
    totalFaceCount: faces.length,
    totalFamilyCount: families.length,
    warningMessages: []
  };

  return {
    families,
    byId,
    bySlug,
    diagnostics: { ...defaults, ...diagnostics }
  };
}

function distanceToRange(value: number, axis: AxisRangeSpec): number {
  if (value < axis.min) {
    return axis.min - value;
  }
  if (value > axis.max) {
    return value - axis.max;
  }
  return 0;
}

function opticalDistanceForResolve(
  want: number | null,
  faceOptical: number | null,
  opsz: AxisRangeSpec | undefined
): number {
  if (opsz !== undefined) {
    return want === null ? 0 : distanceToRange(want, opsz);
  }
  if (want === null && faceOptical === null) {
    return 0;
  }
  if (want === null || faceOptical === null) {
    return 9;
  }
  return Math.abs(want - faceOptical);
}

function variableStylePenalty(face: FontFaceRecord, want: FontStyle): number {
  if (!face.isVariable) {
    return face.instance.style.kind === want.kind ? 0 : 25;
  }
  const instanceKind = face.instance.style.kind;
  if (want.kind === "normal") {
    const ital = face.axes.ital;
    if (ital !== undefined && rangeIncludes(ital, 0)) {
      return 0;
    }
    return instanceKind === "normal" ? 0 : 25;
  }
  if (want.kind === "italic") {
    const ital = face.axes.ital;
    if (ital !== undefined && rangeIncludes(ital, 1)) {
      return 0;
    }
    return instanceKind === "italic" ? 0 : 25;
  }
  if (face.axes.slnt !== undefined) {
    return 0;
  }
  return instanceKind === "oblique" ? 0 : 25;
}

function scoreFace(face: FontFaceRecord, want: FontWeightSpec): number {
  let weightDistance: number;
  let stretchDistance: number;
  let opticalDistance: number;

  if (face.isVariable) {
    const wght = face.axes.wght;
    weightDistance =
      wght !== undefined
        ? distanceToRange(want.weight, wght)
        : Math.abs(want.weight - face.instance.weight);

    const wdth = face.axes.wdth;
    stretchDistance =
      wdth !== undefined
        ? distanceToRange(want.stretchPercent, wdth)
        : Math.abs(want.stretchPercent - face.instance.stretchPercent);

    opticalDistance = opticalDistanceForResolve(
      want.opticalSize,
      face.instance.opticalSize,
      face.axes.opsz
    );
  } else {
    weightDistance = Math.abs(want.weight - face.instance.weight);
    stretchDistance = Math.abs(want.stretchPercent - face.instance.stretchPercent);
    opticalDistance = opticalDistanceForResolve(
      want.opticalSize,
      face.instance.opticalSize,
      undefined
    );
  }

  const stylePenalty = variableStylePenalty(face, want.style);

  let subfamilyAdjustment: number;
  if (want.subfamilyLabel !== null) {
    const faceLabel = face.instance.subfamilyLabel;
    subfamilyAdjustment =
      faceLabel !== null &&
      normalizeFamilyKey(faceLabel) === normalizeFamilyKey(want.subfamilyLabel)
        ? -100
        : 50;
  } else {
    subfamilyAdjustment = face.instance.subfamilyLabel !== null ? 5 : 0;
  }

  return (
    weightDistance +
    stretchDistance * 0.5 +
    opticalDistance +
    stylePenalty +
    subfamilyAdjustment
  );
}

export function resolveFace(
  family: FontFamilyRecord,
  want: FontWeightSpec
): FontFaceRecord | null {
  const candidates = family.activeFaces.length > 0 ? family.activeFaces : family.faces;
  let best: FontFaceRecord | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const face of candidates) {
    const score = scoreFace(face, want);
    if (score < bestScore) {
      bestScore = score;
      best = face;
    }
  }
  return best;
}

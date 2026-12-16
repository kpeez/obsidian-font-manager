export type FamilyId = string & { readonly __brand: "FamilyId" };
export type FaceId = string & { readonly __brand: "FaceId" };
export type VaultPath = string & { readonly __brand: "VaultPath" };
export type AbsolutePath = string & { readonly __brand: "AbsolutePath" };

export type FontRole = "interface" | "text" | "monospace";
export const FONT_ROLES: readonly FontRole[] = ["interface", "text", "monospace"] as const;

export type FontFormat = "ttf" | "otf" | "woff" | "woff2" | "ttc";
export const SUPPORTED_EXTENSIONS: readonly FontFormat[] = ["ttf", "otf", "woff", "woff2", "ttc"] as const;

export type MetadataSource = "binary" | "filename";
export type FontFilter = "all" | "variable" | "multi-weight" | "monospace";

export type FontStyle =
  | { readonly kind: "normal" }
  | { readonly kind: "italic" }
  | { readonly kind: "oblique"; readonly angleDeg: number | null };

export interface AxisRangeSpec {
  readonly min: number;
  readonly max: number;
  readonly default: number;
}

export interface VariableAxesSpec {
  readonly wght?: AxisRangeSpec;
  readonly wdth?: AxisRangeSpec;
  readonly opsz?: AxisRangeSpec;
  readonly ital?: AxisRangeSpec;
  readonly slnt?: AxisRangeSpec;
  readonly custom: Readonly<Record<string, AxisRangeSpec>>;
}

export interface FontWeightSpec {
  readonly weight: number;
  readonly style: FontStyle;
  readonly stretchPercent: number;
  readonly opticalSize: number | null;
  readonly subfamilyLabel: string | null;
}

export type FontFolderSource =
  | { readonly kind: "vault"; readonly path: VaultPath }
  | { readonly kind: "absolute"; readonly path: AbsolutePath };

export interface FontFileMetadata {
  readonly size: number;
  readonly mtime: number;
}

export type FontFaceSource = FontFolderSource & FontFileMetadata;

export interface RawFontTableData {
  readonly nameId16: string | null;
  readonly nameId1: string | null;
  readonly nameId2: string | null;
  readonly nameId4: string | null;
  readonly nameId17: string | null;
  readonly postScriptName: string | null;
  readonly variationsPostScriptPrefix: string | null;
  readonly usWeightClass: number | null;
  readonly usWidthClass: number | null;
  readonly fsSelection: number | null;
  readonly macStyle: number | null;
  readonly isFixedPitch: boolean | null;
  readonly panoseProportion: number | null;
}

export type FontVariationState =
  | { readonly isVariable: true; readonly axes: VariableAxesSpec }
  | { readonly isVariable: false; readonly axes: null };

export interface FilenameGuess {
  readonly familyGuess: string;
  readonly weight: number | null;
  readonly style: FontStyle;
  readonly stretchPercent: number | null;
  readonly opticalSize: number | null;
  readonly subfamilyLabel: string | null;
  readonly isVariable: boolean;
  readonly isMonospace: boolean;
  readonly variableAxes: readonly string[];
}

export type ParsedFaceData = FontVariationState & {
  readonly format: FontFormat;
  readonly ttcIndex: number | null;
  readonly instance: FontWeightSpec;
  readonly raw: RawFontTableData;
  readonly isMonospace: boolean;
  readonly metadataSource: MetadataSource;
  readonly filenameGuess: FilenameGuess;
  readonly parseError?: string;
};

export type FontFaceRecord = FontVariationState & {
  readonly faceId: FaceId;
  readonly familyId: FamilyId;
  readonly source: FontFaceSource;
  readonly ttcIndex: number | null;
  readonly format: FontFormat;
  readonly instance: FontWeightSpec;
  readonly raw: RawFontTableData;
  readonly isMonospace: boolean;
  readonly metadataSource: MetadataSource;
  readonly shadowedBy: FaceId | null;
  readonly duplicateOf: FaceId | null;
};

export interface FontFamilyRecord {
  readonly familyId: FamilyId;
  readonly displayName: string;
  readonly customName: string | null;
  readonly effectiveName: string;
  readonly aliases: readonly string[];
  readonly slug: string;
  readonly cssVariable: string;
  readonly cssClass: string;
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

export interface SliceReader {
  readonly size: number;
  readSlice(offset: number, length: number): Promise<Uint8Array>;
}

export interface FontCacheEntry {
  readonly kind: "vault" | "absolute";
  readonly path: string;
  readonly size: number;
  readonly mtime: number;
  readonly parsedFaces: readonly ParsedFaceData[];
}

export interface FontCacheFile {
  readonly cacheVersion: 1;
  readonly parserVersion: string;
  readonly entries: Record<string, FontCacheEntry>;
}

export type FontLoadState =
  | { readonly kind: "unloaded" }
  | { readonly kind: "loading" }
  | { readonly kind: "loaded" }
  | { readonly kind: "error"; readonly message: string };

export type PreviewState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly cssFamily: string }
  | { readonly kind: "error"; readonly message: string };

export type ScanStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "pending" }
  | { readonly kind: "scanning"; readonly completed: number; readonly total: number }
  | { readonly kind: "done"; readonly familyCount: number; readonly faceCount: number; readonly durationMs: number }
  | { readonly kind: "error"; readonly message: string };

export interface LibraryDiagnostics {
  readonly scanCount: number;
  readonly lastScanMs: number;
  readonly cacheStatus: "cold" | "warm" | "partial" | "empty";
  readonly loadedFaceCount: number;
  readonly totalFaceCount: number;
  readonly totalFamilyCount: number;
  readonly warningMessages: readonly string[];
}

export interface LibrarySnapshot {
  readonly families: readonly FontFamilyRecord[];
  readonly byId: ReadonlyMap<FamilyId, FontFamilyRecord>;
  readonly bySlug: ReadonlyMap<string, FontFamilyRecord>;
  readonly diagnostics: LibraryDiagnostics;
}

export interface RoleSetting {
  readonly primaryFamilyId: FamilyId | null;
  readonly fallbackFamilyId: FamilyId | null;
}

export interface FamilyAliasSetting {
  readonly customName: string | null;
  readonly loadForPerNote: boolean;
}

export interface PluginSettings {
  readonly schemaVersion: 1;
  readonly fontsFolder: string;
  readonly roles: {
    readonly interface: RoleSetting;
    readonly text: RoleSetting;
    readonly monospace: RoleSetting;
  };
  readonly aliases: Readonly<Record<string, FamilyAliasSetting>>;
  readonly forceStyle: boolean;
  readonly emojiFallback: boolean;
  readonly onboardingDismissed: boolean;
  readonly previewText: string;
}

export interface PreviewLoaderPort {
  ensurePreview(family: FontFamilyRecord, priority: "high" | "normal"): Promise<PreviewState>;
  getPreviewState(familyId: FamilyId): PreviewState;
  subscribe(listener: (familyId: FamilyId, state: PreviewState) => void): () => void;
  pin(familyId: FamilyId | null): void;
  unpin(familyId: FamilyId | null): void;
  reconcile(families: readonly FontFamilyRecord[]): void;
  dispose(): void;
}

export interface ImportResult {
  readonly imported: readonly string[];
  readonly skippedExisting: readonly string[];
  readonly skippedUnsupported: readonly string[];
  readonly failed: readonly string[];
}

export interface FontManagerHostPort {
  readonly isDesktop: boolean;
  getSettings(): PluginSettings;
  getSnapshot(): LibrarySnapshot;
  getScanStatus(): ScanStatus;
  subscribeLibrary(listener: () => void): () => void;
  subscribeScanStatus(listener: (status: ScanStatus) => void): () => void;
  readonly previews: PreviewLoaderPort;
  setFontsFolder(path: string, immediate?: boolean): Promise<void>;
  reloadFonts(): Promise<void>;
  browseFontsFolder(): Promise<string | null>;
  openFontsFolder(): Promise<void>;
  importFontFiles(files: readonly File[]): Promise<ImportResult>;
  setRoleSelection(role: FontRole, selection: RoleSetting): Promise<void>;
  setFamilyAlias(familyId: FamilyId, update: Partial<FamilyAliasSetting>): Promise<void>;
  setForceStyle(enabled: boolean): Promise<void>;
  setEmojiFallback(enabled: boolean): Promise<void>;
  setOnboardingDismissed(dismissed: boolean): Promise<void>;
  setPreviewText(text: string): Promise<void>;
  notify(message: string): void;
}

export function isFamilyId(value: unknown): value is FamilyId {
  return typeof value === "string" && /^f1-[0-9a-f]{16}$/.test(value);
}

export function asFamilyId(value: string): FamilyId {
  if (!isFamilyId(value)) {
    throw new Error(`Invalid FamilyId: ${value}`);
  }
  return value;
}

export function isFaceId(value: unknown): value is FaceId {
  return typeof value === "string" && value.length > 0 && value.includes(":");
}

export function asFaceId(value: string): FaceId {
  if (!isFaceId(value)) {
    throw new Error(`Invalid FaceId: ${value}`);
  }
  return value;
}

export function isAbsolutePathString(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) {
    return false;
  }
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("~/") ||
    trimmed === "~" ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith("\\\\")
  );
}

export function parseVaultPath(raw: string): VaultPath | null {
  const trimmed = raw.trim().replace(/\\/g, "/");
  if (trimmed.length === 0 || trimmed.includes("\0")) {
    return null;
  }
  if (isAbsolutePathString(trimmed)) {
    return null;
  }
  const normalized = trimmed
    .replace(/^(\.\/)+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
  if (normalized.length === 0 || normalized === "." || normalized === ".." || normalized.split("/").includes("..")) {
    return null;
  }
  return normalized as VaultPath;
}

export function parseAbsolutePath(raw: string): AbsolutePath | null {
  const trimmed = raw.trim();
  if (!isAbsolutePathString(trimmed)) {
    return null;
  }
  const normalized = trimmed.length > 1 ? trimmed.replace(/[\\/]+$/, "") : trimmed;
  return normalized as AbsolutePath;
}

export function classifyFolderPath(raw: string): FontFolderSource | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const abs = parseAbsolutePath(trimmed);
  if (abs !== null) {
    return { kind: "absolute", path: abs };
  }
  const vault = parseVaultPath(trimmed);
  if (vault !== null) {
    return { kind: "vault", path: vault };
  }
  return null;
}

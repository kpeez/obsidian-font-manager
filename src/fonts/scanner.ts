import { Platform, normalizePath } from "obsidian";
import { DEFAULT_FONTS_FOLDER } from "../settings";
import { startTimeout, stopTimeout, type TimerHandle } from "../timers";
import {
  classifyFolderPath,
  parseVaultPath,
  SUPPORTED_EXTENSIONS,
  type AbsolutePath,
  type AxisRangeSpec,
  type FamilyAliasSetting,
  type FontCacheEntry,
  type FontCacheFile,
  type FontFaceSource,
  type FontFormat,
  type FontFolderSource,
  type FontWeightSpec,
  type ImportResult,
  type LibrarySnapshot,
  type ParsedFaceData,
  type RawFontTableData,
  type SliceReader,
  type VaultPath,
  type VariableAxesSpec
} from "../types";
import {
  expandHome,
  loadFs,
  loadFsPromises,
  type FsPromisesLike
} from "./node-gate";
import { PARSER_VERSION, parseFilenameGuess, parseFontFromReader } from "./parser";
import { buildLibrarySnapshot, type RawScannedFace } from "./registry";

// ---------------------------------------------------------------------------
// Structural host ports. The scanner accepts a real Obsidian `App` through
// these minimal shapes and never imports Obsidian classes as values, so tests
// can supply plain fakes.
// ---------------------------------------------------------------------------

export interface ScannerAbstractFile {
  readonly path: string;
}

export interface ScannerTFile extends ScannerAbstractFile {
  readonly extension?: string;
  readonly stat?: { readonly size: number; readonly mtime: number; readonly ctime?: number };
}

export interface ScannerTFolder extends ScannerAbstractFile {
  readonly children: readonly ScannerAbstractFile[];
}

export interface ScannerAdapterLike {
  list(path: string): Promise<{ files: string[]; folders: string[] }>;
  stat(path: string): Promise<{ size: number; mtime: number; type?: string } | null>;
  readBinary(path: string): Promise<ArrayBuffer>;
  read?(path: string): Promise<string>;
  write?(path: string, data: string): Promise<void>;
  writeBinary?(path: string, data: ArrayBuffer): Promise<void>;
  mkdir?(path: string): Promise<void>;
  exists?(path: string): Promise<boolean>;
}

export interface ScannerVaultLike {
  readonly configDir: string;
  getAbstractFileByPath?(path: string): ScannerAbstractFile | null;
  readBinary?(file: ScannerTFile): Promise<ArrayBuffer>;
  createBinary?(path: string, data: ArrayBuffer): Promise<unknown>;
  adapter: ScannerAdapterLike;
  on?(name: string, cb: (...args: unknown[]) => void): unknown;
  offref?(ref: unknown): void;
}

export interface ScannerAppLike {
  readonly vault: ScannerVaultLike;
}

export interface ScannerHostPort {
  readonly app: ScannerAppLike;
  readonly manifestDir: string;
  readonly isDesktop?: boolean;
  readonly onWarning?: (message: string) => void;
}

export type ScanProgress = {
  readonly completed: number;
  readonly total: number;
  readonly phase: "cache" | "parse";
};

interface EnumeratedFontFile {
  readonly kind: FontFolderSource["kind"];
  readonly path: string;
  readonly size: number;
  readonly mtime: number;
  readonly format: FontFormat;
}

interface FsWatcherLike {
  close(): void;
}

const CACHE_VERSION = 1;
const CACHE_FILE_NAME = "font-cache.json";
const CACHE_SAVE_DEBOUNCE_MS = 500;
const VAULT_WATCH_DEBOUNCE_MS = 300;
const DESKTOP_WATCH_DEBOUNCE_MS = 500;
const FILES_PER_YIELD = 16;
const MAX_IMPORT_SUFFIX = 99;
const VAULT_WATCH_EVENTS = ["create", "delete", "rename", "modify"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isScannerFolder(entry: ScannerAbstractFile): entry is ScannerTFolder {
  return isRecord(entry) && Array.isArray(entry.children);
}

function formatForExtension(ext: string): FontFormat | null {
  const lower = ext.toLowerCase();
  for (const supported of SUPPORTED_EXTENSIONS) {
    if (supported === lower) {
      return supported;
    }
  }
  return null;
}

function formatForPath(path: string): FontFormat | null {
  const base = basename(path);
  const dot = base.lastIndexOf(".");
  if (dot < 0) {
    return null;
  }
  return formatForExtension(base.slice(dot + 1));
}

function basename(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] ?? "";
}

function joinPath(dir: string, name: string): string {
  const trimmedDir = dir.replace(/\/+$/, "");
  return `${trimmedDir}/${name}`;
}

function matchesFolder(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function cacheKeyFor(source: {
  readonly kind: FontFolderSource["kind"];
  readonly path: string;
}): string;
export function cacheKeyFor(kind: FontFolderSource["kind"], path: string): string;
export function cacheKeyFor(
  sourceOrKind: { readonly kind: FontFolderSource["kind"]; readonly path: string } | FontFolderSource["kind"],
  path?: string
): string {
  if (typeof sourceOrKind === "string") {
    return `${sourceOrKind}:${path ?? ""}`;
  }
  return `${sourceOrKind.kind}:${sourceOrKind.path}`;
}

function sourceForFile(file: EnumeratedFontFile): FontFaceSource {
  // Enumeration paths are already normalised (vault) or expanded (desktop).
  if (file.kind === "vault") {
    return { kind: "vault", path: file.path as VaultPath, size: file.size, mtime: file.mtime };
  }
  return {
    kind: "absolute",
    path: file.path as AbsolutePath,
    size: file.size,
    mtime: file.mtime
  };
}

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

function zeroAxisRange(): AxisRangeSpec {
  return { min: 0, max: 0, default: 0 };
}

function fallbackAxes(guessAxisTags: readonly string[]): VariableAxesSpec {
  const axes: VariableAxesSpec = { custom: {} };
  const custom: Record<string, AxisRangeSpec> = {};
  for (const tag of guessAxisTags) {
    const range = zeroAxisRange();
    switch (tag) {
      case "wght":
        (axes as { wght?: AxisRangeSpec }).wght = range;
        break;
      case "wdth":
        (axes as { wdth?: AxisRangeSpec }).wdth = range;
        break;
      case "opsz":
        (axes as { opsz?: AxisRangeSpec }).opsz = range;
        break;
      case "ital":
        (axes as { ital?: AxisRangeSpec }).ital = range;
        break;
      case "slnt":
        (axes as { slnt?: AxisRangeSpec }).slnt = range;
        break;
      default:
        custom[tag] = range;
        break;
    }
  }
  return { ...axes, custom };
}

// Mirror the parser's filename-fallback record shape so a phase-1 face and a
// phase-2 parse failure are interchangeable.
function fallbackParsedFace(file: EnumeratedFontFile): ParsedFaceData {
  const guess = parseFilenameGuess(basename(file.path));
  const instance: FontWeightSpec = {
    weight: guess.weight ?? 400,
    style: guess.style,
    stretchPercent: guess.stretchPercent ?? 100,
    opticalSize: guess.opticalSize,
    subfamilyLabel: guess.subfamilyLabel
  };
  const base = {
    format: file.format,
    ttcIndex: null,
    instance,
    raw: EMPTY_RAW,
    isMonospace: guess.isMonospace,
    metadataSource: "filename" as const,
    filenameGuess: guess
  };
  if (guess.isVariable) {
    return { isVariable: true, axes: fallbackAxes(guess.variableAxes), ...base };
  }
  return { isVariable: false, axes: null, ...base };
}

function isParsedFaceLike(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.format === "string" &&
    isRecord(value.instance) &&
    isRecord(value.raw) &&
    isRecord(value.filenameGuess)
  );
}

function parseCacheEntry(raw: unknown): FontCacheEntry | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (raw.kind !== "vault" && raw.kind !== "absolute") {
    return null;
  }
  if (typeof raw.path !== "string" || raw.path.length === 0) {
    return null;
  }
  if (!isFiniteNumber(raw.size) || !isFiniteNumber(raw.mtime)) {
    return null;
  }
  if (!Array.isArray(raw.parsedFaces) || raw.parsedFaces.length === 0) {
    return null;
  }
  if (!raw.parsedFaces.every(isParsedFaceLike)) {
    return null;
  }
  // Fields were just validated; re-materialise a clean entry.
  return {
    kind: raw.kind,
    path: raw.path,
    size: raw.size,
    mtime: raw.mtime,
    parsedFaces: raw.parsedFaces as ParsedFaceData[]
  };
}

function insertImportSuffix(name: string, suffix: number): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) {
    return `${name} (${suffix})`;
  }
  return `${name.slice(0, dot)} (${suffix})${name.slice(dot)}`;
}

function isExistsError(error: unknown): boolean {
  return error instanceof Error && error.message.toLowerCase().includes("exist");
}

type ImportFileOutcome =
  | { readonly kind: "imported"; readonly path: string }
  | { readonly kind: "existing" }
  | { readonly kind: "failed" };

function macrotaskYield(): Promise<void> {
  return new Promise<void>((resolve) => {
    startTimeout(resolve, 0);
  });
}

export class FontScanner {
  private readonly host: ScannerHostPort;
  private scanToken = 0;
  private scanCount = 0;
  private cache: Map<string, FontCacheEntry> | null = null;
  private cacheLoadPromise: Promise<void> | null = null;
  private cacheDirty = false;
  private saveTimer: TimerHandle | null = null;
  private lastFontsFolder = DEFAULT_FONTS_FOLDER;
  private lastAliases: Readonly<Record<string, FamilyAliasSetting>> = {};
  private watchCallback: ((snapshot: LibrarySnapshot) => void) | null = null;
  private watchTimer: TimerHandle | null = null;
  private vaultDisposers: Array<() => void> = [];
  private fsWatcher: FsWatcherLike | null = null;

  constructor(host: ScannerHostPort) {
    this.host = host;
  }

  private get isDesktopEnabled(): boolean {
    return this.host.isDesktop ?? Platform.isDesktopApp;
  }

  private get adapter(): ScannerAdapterLike {
    return this.host.app.vault.adapter;
  }

  private get vault(): ScannerVaultLike {
    return this.host.app.vault;
  }

  private cachePath(): string {
    return normalizePath(`${this.host.manifestDir}/${CACHE_FILE_NAME}`);
  }

  private warn(message: string, seen: Set<string>, collected: string[]): void {
    if (seen.has(message)) {
      return;
    }
    seen.add(message);
    collected.push(message);
    try {
      this.host.onWarning?.(message);
    } catch {
      // A warning sink must never fail a scan.
    }
  }

  // Drives one host warning per scan for a repeated condition.
  private scanWarningSink(): {
    warnings: string[];
    warn: (message: string) => void;
  } {
    const seen = new Set<string>();
    const warnings: string[] = [];
    return {
      warnings,
      warn: (message: string) => {
        this.warn(message, seen, warnings);
      }
    };
  }

  // -------------------------------------------------------------------------
  // Cache
  // -------------------------------------------------------------------------

  private async ensureCacheLoaded(): Promise<void> {
    if (this.cacheLoadPromise !== null) {
      return this.cacheLoadPromise;
    }
    this.cache = new Map<string, FontCacheEntry>();
    this.cacheLoadPromise = this.loadCacheFromDisk(this.cache);
    return this.cacheLoadPromise;
  }

  private async loadCacheFromDisk(target: Map<string, FontCacheEntry>): Promise<void> {
    if (typeof this.adapter.read !== "function") {
      return;
    }
    let text: string;
    try {
      text = await this.adapter.read(this.cachePath());
    } catch {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      return;
    }
    if (!isRecord(parsed)) {
      return;
    }
    if (parsed.cacheVersion !== CACHE_VERSION || parsed.parserVersion !== PARSER_VERSION) {
      return;
    }
    if (!isRecord(parsed.entries)) {
      return;
    }
    for (const rawEntry of Object.values(parsed.entries)) {
      const entry = parseCacheEntry(rawEntry);
      if (entry !== null) {
        target.set(cacheKeyFor(entry), entry);
      }
    }
  }

  private scheduleCacheSave(): void {
    if (this.saveTimer !== null) {
      stopTimeout(this.saveTimer);
    }
    this.saveTimer = startTimeout(() => {
      this.saveTimer = null;
      void this.flushCache();
    }, CACHE_SAVE_DEBOUNCE_MS);
  }

  // Writes the in-memory cache now when it changed. Safe to call any time;
  // a missing write method or a failed write keeps the in-memory cache.
  async flushCache(): Promise<void> {
    if (this.saveTimer !== null) {
      stopTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.cacheDirty || this.cache === null) {
      return;
    }
    if (typeof this.adapter.write !== "function") {
      return;
    }
    const file: FontCacheFile = {
      cacheVersion: CACHE_VERSION,
      parserVersion: PARSER_VERSION,
      entries: Object.fromEntries(this.cache)
    };
    try {
      try {
        await this.adapter.mkdir?.(normalizePath(this.host.manifestDir));
      } catch {
        // The folder may already exist; the write below is the real test.
      }
      await this.adapter.write(this.cachePath(), JSON.stringify(file));
      this.cacheDirty = false;
    } catch {
      const { warn } = this.scanWarningSink();
      warn("Could not save the font cache.");
    }
  }

  private removeCacheEntry(key: string): void {
    if (this.cache !== null && this.cache.delete(key)) {
      this.cacheDirty = true;
    }
  }

  // -------------------------------------------------------------------------
  // Folder classification and enumeration
  // -------------------------------------------------------------------------

  private configFontsFolder(): string {
    return normalizePath(`${this.vault.configDir}/fonts`);
  }

  // The empty folder and the default "fonts" folder also include the config
  // directory's fonts folder, which the vault index normally excludes.
  // Any other vault folder stands alone. An absolute folder is desktop-only.
  private resolveScanFolders(fontsFolder: string): {
    vaultFolders: string[];
    absoluteFolder: string | null;
  } {
    const trimmed = fontsFolder.trim();
    if (trimmed.length === 0) {
      return {
        vaultFolders: [DEFAULT_FONTS_FOLDER, this.configFontsFolder()],
        absoluteFolder: null
      };
    }
    const classified = classifyFolderPath(trimmed);
    if (classified !== null && classified.kind === "absolute") {
      return { vaultFolders: [], absoluteFolder: classified.path };
    }
    if (classified !== null && classified.kind === "vault") {
      const folder = normalizePath(classified.path);
      if (folder === DEFAULT_FONTS_FOLDER) {
        return {
          vaultFolders: [DEFAULT_FONTS_FOLDER, this.configFontsFolder()],
          absoluteFolder: null
        };
      }
      return { vaultFolders: [folder], absoluteFolder: null };
    }
    const vaultPath = parseVaultPath(trimmed);
    if (vaultPath !== null) {
      return {
        vaultFolders: [normalizePath(vaultPath)],
        absoluteFolder: null
      };
    }
    return { vaultFolders: [], absoluteFolder: null };
  }

  private resolveVaultFolder(fontsFolder: string): string {
    const classified = classifyFolderPath(fontsFolder);
    if (classified !== null && classified.kind === "vault") {
      return normalizePath(classified.path);
    }
    return normalizePath(DEFAULT_FONTS_FOLDER);
  }

  private collectIndexedEntry(
    root: ScannerAbstractFile,
    add: (file: EnumeratedFontFile) => void
  ): void {
    const stack: ScannerAbstractFile[] = [root];
    while (stack.length > 0) {
      const entry = stack.pop();
      if (entry === undefined) {
        break;
      }
      if (isScannerFolder(entry)) {
        for (let i = entry.children.length - 1; i >= 0; i -= 1) {
          const child = entry.children[i];
          if (child !== undefined) {
            stack.push(child);
          }
        }
        continue;
      }
      const file: ScannerTFile = entry;
      const path = normalizePath(file.path);
      const format =
        (typeof file.extension === "string" ? formatForExtension(file.extension) : null) ??
        formatForPath(path);
      if (format === null) {
        continue;
      }
      add({
        kind: "vault",
        path,
        size: file.stat?.size ?? 0,
        mtime: file.stat?.mtime ?? 0,
        format
      });
    }
  }

  private async enumerateVaultFolders(
    folders: readonly string[],
    warn: (message: string) => void
  ): Promise<EnumeratedFontFile[]> {
    const byKey = new Map<string, EnumeratedFontFile>();
    const add = (file: EnumeratedFontFile): void => {
      const key = cacheKeyFor(file);
      if (!byKey.has(key)) {
        byKey.set(key, file);
      }
    };

    for (const folder of folders) {
      let indexedEntry: ScannerAbstractFile | null = null;
      let indexedLookupDone = false;
      if (typeof this.vault.getAbstractFileByPath === "function") {
        try {
          indexedEntry = this.vault.getAbstractFileByPath(folder);
          indexedLookupDone = true;
        } catch {
          warn(`Could not list fonts folder: ${folder}`);
        }
      }
      if (indexedEntry !== null) {
        this.collectIndexedEntry(indexedEntry, add);
        continue;
      }
      if (indexedLookupDone || typeof this.vault.getAbstractFileByPath !== "function") {
        if (await this.vaultPathExists(folder)) {
          const fromAdapter = await this.walkVaultFolder(folder, warn);
          for (const file of fromAdapter) {
            add(file);
          }
        }
      }
    }

    return [...byKey.values()];
  }

  private async walkVaultFolder(
    rootFolder: string,
    warn: (message: string) => void
  ): Promise<EnumeratedFontFile[]> {
    const found: EnumeratedFontFile[] = [];
    const stack: string[] = [rootFolder];
    while (stack.length > 0) {
      const folder = stack[stack.length - 1];
      if (folder === undefined) {
        break;
      }
      stack.pop();
      let listed: { files: string[]; folders: string[] };
      try {
        listed = await this.adapter.list(folder);
      } catch {
        warn(`Could not list fonts folder: ${folder}`);
        continue;
      }
      for (const rawPath of listed.files ?? []) {
        const path = normalizePath(rawPath);
        const format = formatForPath(path);
        if (format === null) {
          continue;
        }
        let stat: { size: number; mtime: number } | null;
        try {
          stat = await this.adapter.stat(path);
        } catch {
          continue;
        }
        if (stat === null) {
          continue;
        }
        found.push({ kind: "vault", path, size: stat.size, mtime: stat.mtime, format });
      }
      for (const rawFolder of listed.folders ?? []) {
        stack.push(normalizePath(rawFolder));
      }
    }
    return found;
  }

  private async enumerateDesktopFolder(
    folder: string,
    warn: (message: string) => void
  ): Promise<EnumeratedFontFile[]> {
    if (!this.isDesktopEnabled) {
      warn("Desktop fonts folder is only available in the desktop app.");
      return [];
    }
    const fsPromises = loadFsPromises();
    if (fsPromises === null) {
      warn("Desktop file access is unavailable.");
      return [];
    }
    const root = expandHome(folder);
    const found: EnumeratedFontFile[] = [];
    const stack: string[] = [root];
    while (stack.length > 0) {
      const dir = stack[stack.length - 1];
      if (dir === undefined) {
        break;
      }
      stack.pop();
      let entries: string[];
      try {
        entries = await fsPromises.readdir(dir);
      } catch {
        warn(`Could not list fonts folder: ${dir}`);
        continue;
      }
      const sorted = [...entries].sort();
      for (const entry of sorted) {
        const fullPath = joinPath(dir, entry);
        const format = formatForPath(fullPath);
        let stat: Awaited<ReturnType<FsPromisesLike["stat"]>>;
        try {
          stat = await fsPromises.stat(fullPath);
        } catch {
          continue;
        }
        if (stat.isDirectory()) {
          stack.push(fullPath);
        } else if (format !== null) {
          found.push({
            kind: "absolute",
            path: fullPath,
            size: stat.size,
            mtime: stat.mtimeMs,
            format
          });
        }
      }
    }
    return found;
  }

  // -------------------------------------------------------------------------
  // Scan
  // -------------------------------------------------------------------------

  async scan(
    fontsFolder: string,
    aliases: Readonly<Record<string, FamilyAliasSetting>> = {},
    onProgress?: (progress: ScanProgress) => void,
    onSnapshot?: (snapshot: LibrarySnapshot) => void
  ): Promise<LibrarySnapshot> {
    this.scanToken += 1;
    const token = this.scanToken;
    this.scanCount += 1;
    const thisScanCount = this.scanCount;
    this.lastFontsFolder = fontsFolder;
    this.lastAliases = aliases;
    const startedAt = Date.now();
    const { warnings, warn } = this.scanWarningSink();

    await this.ensureCacheLoaded();
    const cache = this.cache as Map<string, FontCacheEntry>;

    const resolved = this.resolveScanFolders(fontsFolder);
    const enumerated =
      resolved.vaultFolders.length > 0
        ? await this.enumerateVaultFolders(resolved.vaultFolders, warn)
        : [];
    const desktopFiles =
      resolved.absoluteFolder !== null
        ? await this.enumerateDesktopFolder(resolved.absoluteFolder, warn)
        : [];
    const allFiles = [...enumerated, ...desktopFiles];

    // Phase 1: instant snapshot from cache hits and filename fallbacks.
    const seenKeys = new Set<string>();
    for (const file of allFiles) {
      seenKeys.add(cacheKeyFor(file));
    }
    if (token === this.scanToken) {
      for (const key of [...cache.keys()]) {
        if (!seenKeys.has(key)) {
          cache.delete(key);
          this.cacheDirty = true;
        }
      }
    }

    const phaseOneFaces: RawScannedFace[] = [];
    const misses: EnumeratedFontFile[] = [];
    let hits = 0;
    for (const file of allFiles) {
      const source = sourceForFile(file);
      const entry = cache.get(cacheKeyFor(file));
      if (
        entry !== undefined &&
        entry.size === file.size &&
        entry.mtime === file.mtime &&
        entry.parsedFaces.length > 0
      ) {
        hits += 1;
        for (const parsed of entry.parsedFaces) {
          phaseOneFaces.push({ source, parsed });
        }
      } else {
        phaseOneFaces.push({ source, parsed: fallbackParsedFace(file) });
        misses.push(file);
      }
    }

    const total = allFiles.length;
    const cacheStatus =
      total === 0 ? "empty" : hits === total ? "warm" : hits > 0 ? "partial" : "cold";
    const snapshotOne = buildLibrarySnapshot(phaseOneFaces, aliases, {
      scanCount: thisScanCount,
      lastScanMs: Date.now() - startedAt,
      cacheStatus,
      warningMessages: [...warnings]
    });
    onSnapshot?.(snapshotOne);
    onProgress?.({ completed: total, total, phase: "cache" });

    if (misses.length === 0) {
      return snapshotOne;
    }

    // Phase 2: worker pool over the miss queue. Results that arrive after
    // this scan's token went stale are discarded, cache writes included.
    const concurrency = this.isDesktopEnabled ? 8 : 4;
    const parsedByKey = new Map<string, readonly ParsedFaceData[]>();
    let cursor = 0;
    let parsedCount = 0;
    let yieldCounter = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        if (token !== this.scanToken) {
          return;
        }
        const index = cursor;
        cursor += 1;
        const file = misses[index];
        if (file === undefined) {
          return;
        }
        const faces = await this.parseOneFile(file);
        if (token !== this.scanToken) {
          return;
        }
        const key = cacheKeyFor(file);
        parsedByKey.set(key, faces);
        cache.set(key, {
          kind: file.kind,
          path: file.path,
          size: file.size,
          mtime: file.mtime,
          parsedFaces: faces
        });
        this.cacheDirty = true;
        this.scheduleCacheSave();
        parsedCount += 1;
        onProgress?.({ completed: parsedCount, total: misses.length, phase: "parse" });
        yieldCounter += 1;
        if (yieldCounter % FILES_PER_YIELD === 0) {
          await macrotaskYield();
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, misses.length) }, () => worker())
    );

    if (token !== this.scanToken) {
      return snapshotOne;
    }

    // Rebuild in enumeration order: parsed faces replace the phase-1
    // fallback for missed files; cache hits keep their phase-1 faces.
    const phaseOneByKey = new Map<string, RawScannedFace[]>();
    for (const face of phaseOneFaces) {
      const key = cacheKeyFor(face.source);
      const group = phaseOneByKey.get(key);
      if (group !== undefined) {
        group.push(face);
      } else {
        phaseOneByKey.set(key, [face]);
      }
    }
    const finalFaces: RawScannedFace[] = [];
    for (const file of allFiles) {
      const key = cacheKeyFor(file);
      const parsed = parsedByKey.get(key);
      if (parsed !== undefined) {
        const source = sourceForFile(file);
        for (const face of parsed) {
          finalFaces.push({ source, parsed: face });
        }
      } else {
        finalFaces.push(...(phaseOneByKey.get(key) ?? []));
      }
    }

    const finalSnapshot = buildLibrarySnapshot(finalFaces, aliases, {
      scanCount: thisScanCount,
      lastScanMs: Date.now() - startedAt,
      cacheStatus,
      warningMessages: [...warnings]
    });
    onSnapshot?.(finalSnapshot);
    this.scheduleCacheSave();
    return finalSnapshot;
  }

  private async readVaultBytes(path: string): Promise<Uint8Array> {
    const buffer = await this.adapter.readBinary(normalizePath(path));
    return new Uint8Array(buffer);
  }

  // Parses one enumerated file behind a SliceReader. Never throws: any
  // failure returns the filename-fallback face, which the caller caches
  // with the file's real size/mtime.
  private async parseOneFile(file: EnumeratedFontFile): Promise<ParsedFaceData[]> {
    const fileName = basename(file.path);
    try {
      let faces: ParsedFaceData[];
      if (file.kind === "absolute") {
        const fsPromises = loadFsPromises();
        if (fsPromises === null) {
          throw new Error("Desktop file access is unavailable.");
        }
        const handle = await fsPromises.open(file.path, "r");
        try {
          const reader: SliceReader = {
            size: file.size,
            readSlice: async (offset, length) => {
              const buf = new Uint8Array(Math.max(0, length));
              let readTotal = 0;
              while (readTotal < buf.length) {
                const { bytesRead } = await handle.read(
                  buf,
                  readTotal,
                  buf.length - readTotal,
                  offset + readTotal
                );
                if (bytesRead <= 0) {
                  break;
                }
                readTotal += bytesRead;
              }
              return readTotal === buf.length ? buf : buf.slice(0, readTotal);
            }
          };
          faces = await parseFontFromReader(reader, fileName, file.format);
        } finally {
          try {
            await handle.close();
          } catch {
            // The handle may already be closed after a failed read.
          }
        }
      } else {
        const bytes = await this.readVaultBytes(file.path);
        const reader: SliceReader = {
          size: bytes.byteLength,
          readSlice: async (offset, length) => {
            // Copy so parser views never alias the whole-file buffer.
            return bytes.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(0, length));
          }
        };
        faces = await parseFontFromReader(reader, fileName, file.format);
      }
      if (faces.length === 0) {
        return [fallbackParsedFace(file)];
      }
      return faces;
    } catch {
      return [fallbackParsedFace(file)];
    }
  }

  // -------------------------------------------------------------------------
  // Binary reads and folder checks
  // -------------------------------------------------------------------------

  async readFaceBinary(source: FontFaceSource): Promise<ArrayBuffer> {
    if (source.kind === "vault") {
      return this.adapter.readBinary(normalizePath(source.path));
    }
    const fsPromises = loadFsPromises();
    if (fsPromises === null) {
      throw new Error("Desktop file access is unavailable.");
    }
    const bytes = await fsPromises.readFile(source.path);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }

  // Reports whether the fonts folder exists. Opening the folder in the OS
  // file manager is the plugin shell's job (Layer 3); this method only
  // answers the existence question and never throws.
  async openFolder(fontsFolder: string): Promise<boolean> {
    try {
      const classified = classifyFolderPath(fontsFolder);
      if (classified !== null && classified.kind === "absolute") {
        if (!this.isDesktopEnabled) {
          return false;
        }
        const fsPromises = loadFsPromises();
        if (fsPromises === null) {
          return false;
        }
        const stat = await fsPromises.stat(expandHome(classified.path));
        return stat.isDirectory();
      }
      const folder = this.resolveVaultFolder(fontsFolder);
      const stat = await this.adapter.stat(folder);
      if (stat !== null) {
        return stat.type === undefined || stat.type === "folder";
      }
      if (typeof this.adapter.list === "function") {
        await this.adapter.list(folder);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Import
  // -------------------------------------------------------------------------

  private async vaultPathExists(path: string): Promise<boolean> {
    try {
      if (typeof this.adapter.exists === "function") {
        return await this.adapter.exists(path);
      }
    } catch {
      // Fall through to the stat check.
    }
    try {
      return (await this.adapter.stat(path)) !== null;
    } catch {
      // Fall through to the indexed file list.
    }
    try {
      if (typeof this.vault.getAbstractFileByPath === "function") {
        return this.vault.getAbstractFileByPath(path) !== null;
      }
      return false;
    } catch {
      return false;
    }
  }

  // Copies picked files into the fonts folder. Never overwrites: a name
  // collision gets a " (n)" suffix, up to MAX_IMPORT_SUFFIX. Does not
  // rescan; the caller reloads the library after an import.
  async importFiles(
    fontsFolder: string,
    files: readonly File[]
  ): Promise<ImportResult> {
    const imported: string[] = [];
    const skippedExisting: string[] = [];
    const skippedUnsupported: string[] = [];
    const failed: string[] = [];

    const classified = classifyFolderPath(fontsFolder);
    const isAbsoluteTarget = classified !== null && classified.kind === "absolute";
    const vaultFolder = this.resolveVaultFolder(fontsFolder);
    let fsPromises: FsPromisesLike | null = null;
    let desktopFolder: string | null = null;
    if (isAbsoluteTarget && classified !== null && classified.kind === "absolute") {
      desktopFolder = expandHome(classified.path);
      if (this.isDesktopEnabled) {
        fsPromises = loadFsPromises();
      }
    }

    if (!isAbsoluteTarget) {
      try {
        await this.adapter.mkdir?.(vaultFolder);
      } catch {
        // The folder may already exist; per-file checks decide the outcome.
      }
    }

    for (const file of files) {
      const name = basename(file.name);
      if (formatForPath(name) === null) {
        skippedUnsupported.push(name);
        continue;
      }
      let bytes: ArrayBuffer;
      try {
        bytes = await file.arrayBuffer();
      } catch {
        failed.push(name);
        continue;
      }

      if (isAbsoluteTarget) {
        if (fsPromises === null || desktopFolder === null) {
          failed.push(name);
          continue;
        }
        const outcome = await this.importDesktopFile(fsPromises, desktopFolder, name, bytes);
        if (outcome.kind === "existing") {
          skippedExisting.push(name);
        } else if (outcome.kind === "failed") {
          failed.push(name);
        } else {
          imported.push(outcome.path);
        }
        continue;
      }

      const outcome = await this.importVaultFile(vaultFolder, name, bytes, imported);
      if (outcome.kind === "existing") {
        skippedExisting.push(name);
      } else if (outcome.kind === "failed") {
        failed.push(name);
      }
    }

    return { imported, skippedExisting, skippedUnsupported, failed };
  }

  // Returns the imported candidate path, "existing" when every suffix collided,
  // or "failed" on a write error.
  private async importVaultFile(
    folder: string,
    name: string,
    bytes: ArrayBuffer,
    imported: string[]
  ): Promise<ImportFileOutcome> {
    for (let suffix = 0; suffix <= MAX_IMPORT_SUFFIX; suffix += 1) {
      const candidateName = suffix === 0 ? name : insertImportSuffix(name, suffix);
      const candidate = normalizePath(joinPath(folder, candidateName));
      if (await this.vaultPathExists(candidate)) {
        continue;
      }
      try {
        if (typeof this.vault.createBinary === "function") {
          await this.vault.createBinary(candidate, bytes);
        } else if (typeof this.adapter.writeBinary === "function") {
          await this.adapter.writeBinary(candidate, bytes);
        } else {
          return { kind: "failed" };
        }
      } catch (error) {
        if (isExistsError(error)) {
          continue;
        }
        return { kind: "failed" };
      }
      this.removeCacheEntry(cacheKeyFor("vault", candidate));
      imported.push(candidate);
      return { kind: "imported", path: candidate };
    }
    return { kind: "existing" };
  }

  // Existence is checked, then the file is written. A concurrent writer can
  // still win the race between the check and the write; the suffix loop
  // keeps the common case overwrite-free.
  private async importDesktopFile(
    fsPromises: FsPromisesLike,
    folder: string,
    name: string,
    bytes: ArrayBuffer
  ): Promise<ImportFileOutcome> {
    for (let suffix = 0; suffix <= MAX_IMPORT_SUFFIX; suffix += 1) {
      const candidateName = suffix === 0 ? name : insertImportSuffix(name, suffix);
      const candidate = joinPath(folder, candidateName);
      let exists = true;
      try {
        await fsPromises.stat(candidate);
      } catch {
        exists = false;
      }
      if (exists) {
        continue;
      }
      try {
        await fsPromises.writeFile(candidate, new Uint8Array(bytes));
      } catch {
        return { kind: "failed" };
      }
      this.removeCacheEntry(cacheKeyFor("absolute", candidate));
      return { kind: "imported", path: candidate };
    }
    return { kind: "existing" };
  }

  // -------------------------------------------------------------------------
  // Watching
  // -------------------------------------------------------------------------

  private disposeVaultRef(ref: unknown): void {
    if (typeof ref === "function") {
      (ref as () => void)();
      return;
    }
    if (isRecord(ref) && typeof ref.off === "function") {
      (ref.off as () => void).call(ref);
      return;
    }
    try {
      this.vault.offref?.(ref);
    } catch {
      // The registration may already be gone.
    }
  }

  private clearWatchers(): void {
    if (this.watchTimer !== null) {
      stopTimeout(this.watchTimer);
      this.watchTimer = null;
    }
    for (const disposer of this.vaultDisposers) {
      try {
        disposer();
      } catch {
        // Keep disposing the remaining watchers.
      }
    }
    this.vaultDisposers = [];
    if (this.fsWatcher !== null) {
      try {
        this.fsWatcher.close();
      } catch {
        // The watcher may already be closed.
      }
      this.fsWatcher = null;
    }
  }

  private scheduleWatchRescan(delayMs: number): void {
    if (this.watchTimer !== null) {
      stopTimeout(this.watchTimer);
    }
    this.watchTimer = startTimeout(() => {
      this.watchTimer = null;
      const onUpdate = this.watchCallback;
      if (onUpdate === null) {
        return;
      }
      void this.scan(
        this.lastFontsFolder,
        this.lastAliases,
        undefined,
        onUpdate
      ).catch(() => {
        const { warn } = this.scanWarningSink();
        warn("Font rescan after a folder change failed.");
      });
    }, delayMs);
  }

  // Watches vault font files (debounced rescan) and, on desktop, the fonts
  // folder itself. Every piece degrades to a no-op when its API is absent.
  startWatching(
    fontsFolder: string,
    aliases: Readonly<Record<string, FamilyAliasSetting>>,
    onUpdate: (snapshot: LibrarySnapshot) => void
  ): void {
    this.clearWatchers();
    this.lastFontsFolder = fontsFolder;
    this.lastAliases = aliases;
    this.watchCallback = onUpdate;
    const { warn } = this.scanWarningSink();

    const resolvedWatch = this.resolveScanFolders(fontsFolder);
    const watchedVaultFolders = resolvedWatch.vaultFolders;
    const isRelevantVaultPath = (candidate: unknown): boolean => {
      if (typeof candidate !== "string" || candidate.length === 0) {
        return false;
      }
      const normalized = normalizePath(candidate);
      if (formatForPath(normalized) === null) {
        return false;
      }
      return watchedVaultFolders.some((folder) => matchesFolder(normalized, folder));
    };

    if (watchedVaultFolders.length > 0 && typeof this.vault.on === "function") {
      for (const eventName of VAULT_WATCH_EVENTS) {
        try {
          const ref: unknown = this.vault.on(eventName, (...args: unknown[]) => {
            const first = args[0];
            const firstPath = isRecord(first) && typeof first.path === "string" ? first.path : undefined;
            const oldPath = eventName === "rename" && typeof args[1] === "string" ? args[1] : undefined;
            if (isRelevantVaultPath(firstPath) || isRelevantVaultPath(oldPath)) {
              this.scheduleWatchRescan(VAULT_WATCH_DEBOUNCE_MS);
            }
          });
          this.vaultDisposers.push(() => {
            this.disposeVaultRef(ref);
          });
        } catch {
          warn(`Could not watch vault font changes (${eventName}).`);
        }
      }
    }

    const classified = classifyFolderPath(fontsFolder);
    if (this.isDesktopEnabled && classified !== null && classified.kind === "absolute") {
      const fsModule: unknown = loadFs();
      if (isRecord(fsModule) && typeof fsModule.watch === "function") {
        const watchFn = fsModule.watch as (
          path: string,
          options?: { recursive?: boolean },
          listener?: (...args: unknown[]) => void
        ) => FsWatcherLike;
        const expanded = expandHome(classified.path);
        const listener = (): void => {
          this.scheduleWatchRescan(DESKTOP_WATCH_DEBOUNCE_MS);
        };
        try {
          this.fsWatcher = watchFn.call(fsModule, expanded, { recursive: true }, listener);
        } catch {
          try {
            this.fsWatcher = watchFn.call(fsModule, expanded, undefined, listener);
          } catch {
            warn("Could not watch the desktop fonts folder.");
          }
        }
        if (
          this.fsWatcher !== null &&
          (typeof this.fsWatcher !== "object" || typeof this.fsWatcher.close !== "function")
        ) {
          this.fsWatcher = null;
        }
      }
    }
  }

  // Stops watchers, cancels a pending cache save, and invalidates any
  // in-flight scan. A pending cache save is dropped, not flushed.
  dispose(): void {
    this.scanToken += 1;
    if (this.saveTimer !== null) {
      stopTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.clearWatchers();
    this.watchCallback = null;
  }
}

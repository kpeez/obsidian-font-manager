import { buildPluginCss, StyleSheetManager } from "./css/engine";
import {
  ActiveFontLoader,
  PreviewFontLoader,
  type BinaryReaderFn
} from "./fonts/loader";
import { normalizeAliasName, parsePluginSettings } from "./settings";
import { startTimeout, stopTimeout, type TimerHandle } from "./timers";
import {
  FONT_ROLES,
  type FamilyAliasSetting,
  type FamilyId,
  type FontFamilyRecord,
  type FontManagerHostPort,
  type FontRole,
  type ImportResult,
  type LibrarySnapshot,
  type PluginSettings,
  type PreviewLoaderPort,
  type RoleSetting,
  type ScanStatus
} from "./types";

export const FOLDER_DEBOUNCE_MS = 400;

export interface FontScannerPort {
  scan(input: {
    fontsFolder: string;
    settings: PluginSettings;
    generation: number;
  }): Promise<LibrarySnapshot>;
}

export type FontScannerFn = (
  fontsFolder: string,
  settings: PluginSettings
) => Promise<LibrarySnapshot>;

export interface SettingsStoragePort {
  save(settings: PluginSettings): Promise<void>;
}

export interface SettingsStorageObjectPort {
  save?: (settings: PluginSettings) => Promise<void>;
  saveSettings?: (settings: PluginSettings) => Promise<void>;
  persist?: (settings: PluginSettings) => Promise<void>;
}

export type SettingsStorageDep =
  | SettingsStorageObjectPort
  | ((settings: PluginSettings) => Promise<void>);

export interface PlatformPort {
  isDesktop?: boolean;
  browseFontsFolder?: () => Promise<string | null>;
  openFontsFolder?: () => Promise<void>;
  importFontFiles?: (files: readonly File[]) => Promise<ImportResult>;
  notify?: (message: string) => void;
}

export interface ActiveLoaderPort {
  sync(settings: PluginSettings, snapshot: LibrarySnapshot): Promise<unknown>;
  update?: (settings: PluginSettings, snapshot: LibrarySnapshot) => Promise<unknown>;
  dispose(): void;
  attachWindow?(win: unknown): unknown;
  detachWindow?(win: unknown): unknown;
  getLoadedFamilyIds?: () => ReadonlySet<FamilyId> | readonly FamilyId[];
  getLoadedFaceCount?: () => number;
  loadedFaceCount?: number;
}

export interface StyleManagerPort {
  apply(css: string): void;
  dispose?: () => void;
  attachWindow?(win: unknown): void;
  detachWindow?(win: unknown): unknown;
}

export interface PluginControllerDeps {
  settings?: PluginSettings;
  initialSettings?: PluginSettings;
  storage?: SettingsStorageDep;
  scanner?: FontScannerPort | FontScannerFn;
  platform?: PlatformPort;
  isDesktop?: boolean;
  notify?: (message: string) => void;
  activeLoader?: ActiveLoaderPort;
  loader?: ActiveLoaderPort;
  previewLoader?: PreviewLoaderPort;
  previews?: PreviewLoaderPort;
  styleManager?: StyleManagerPort;
  readBinary?: BinaryReaderFn;
  binaryReader?: BinaryReaderFn;
  reader?: BinaryReaderFn;
  debounceMs?: number;
  now?: () => number;
}

export function emptyLibrarySnapshot(): LibrarySnapshot {
  return {
    families: [],
    byId: new Map<FamilyId, FontFamilyRecord>(),
    bySlug: new Map<string, FontFamilyRecord>(),
    diagnostics: {
      scanCount: 0,
      lastScanMs: 0,
      cacheStatus: "empty",
      loadedFaceCount: 0,
      totalFaceCount: 0,
      totalFamilyCount: 0,
      warningMessages: []
    }
  };
}

const EMPTY_IMPORT_RESULT: ImportResult = {
  imported: [],
  skippedExisting: [],
  skippedUnsupported: [],
  failed: []
};

const noBinaryReader: BinaryReaderFn = async (): Promise<ArrayBuffer> => {
  throw new Error("no binary reader configured");
};


export class PluginController implements FontManagerHostPort {
  readonly previews: PreviewLoaderPort;
  readonly isDesktop: boolean;

  private settings: PluginSettings;
  private baseSnapshot: LibrarySnapshot = emptyLibrarySnapshot();
  private snapshot: LibrarySnapshot = emptyLibrarySnapshot();
  private scanStatus: ScanStatus = { kind: "idle" };
  private readonly libraryListeners = new Set<() => void>();
  private readonly scanListeners = new Set<(status: ScanStatus) => void>();
  private readonly storage: SettingsStorageDep | undefined;
  private readonly scanner: FontScannerPort | FontScannerFn | undefined;
  private readonly platform: PlatformPort | undefined;
  private readonly notifyFn: ((message: string) => void) | undefined;
  private readonly activeLoader: ActiveLoaderPort | undefined;
  private readonly styleManager: StyleManagerPort;
  private readonly debounceMs: number;
  private readonly nowFn: () => number;
  private debounceTimer: TimerHandle | null = null;
  private scanGeneration = 0;
  private scanCount = 0;
  private lastScanMs = 0;
  private loadedFamilyIds: ReadonlySet<FamilyId> = new Set<FamilyId>();
  private disposed = false;

  constructor(deps: PluginControllerDeps = {}) {
    this.settings = parsePluginSettings(deps.settings ?? deps.initialSettings ?? null);
    this.storage = deps.storage;
    this.scanner = deps.scanner;
    this.platform = deps.platform;
    this.notifyFn = deps.notify;
    this.isDesktop = deps.platform?.isDesktop ?? deps.isDesktop ?? false;
    const reader = deps.readBinary ?? deps.binaryReader ?? deps.reader;
    this.previews =
      deps.previews ??
      deps.previewLoader ??
      new PreviewFontLoader(reader ?? noBinaryReader);
    const injectedLoader = deps.activeLoader ?? deps.loader;
    this.activeLoader =
      injectedLoader ??
      (reader !== undefined ? new ActiveFontLoader(reader) : undefined);
    this.styleManager = deps.styleManager ?? new StyleSheetManager();
    this.debounceMs = deps.debounceMs ?? FOLDER_DEBOUNCE_MS;
    this.nowFn = deps.now ?? (() => Date.now());
  }

  getSettings(): PluginSettings {
    return this.settings;
  }

  getSnapshot(): LibrarySnapshot {
    return this.snapshot;
  }

  getScanStatus(): ScanStatus {
    return this.scanStatus;
  }

  subscribeLibrary(listener: () => void): () => void {
    if (this.disposed) {
      return () => undefined;
    }
    this.libraryListeners.add(listener);
    return () => {
      this.libraryListeners.delete(listener);
    };
  }

  subscribeScanStatus(listener: (status: ScanStatus) => void): () => void {
    if (this.disposed) {
      return () => undefined;
    }
    this.scanListeners.add(listener);
    return () => {
      this.scanListeners.delete(listener);
    };
  }

  async initialize(): Promise<void> {
    await this.scanNow();
  }

  async start(): Promise<void> {
    await this.initialize();
  }

  async reloadFonts(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.clearDebounceTimer();
    await this.scanNow();
  }

  async setFontsFolder(path: string, immediate = false): Promise<void> {
    if (this.disposed) {
      return;
    }
    const trimmed = path.trim();
    if (trimmed.length > 0) {
      this.settings = { ...this.settings, fontsFolder: trimmed };
    }
    await this.persist();
    this.notifyLibrary();
    if (immediate) {
      this.clearDebounceTimer();
      await this.scanNow();
      return;
    }
    this.clearDebounceTimer();
    this.setScanStatus({ kind: "pending" });
    const timer: TimerHandle = startTimeout(() => {
      this.debounceTimer = null;
      void this.scanNow().catch(() => undefined);
    }, this.debounceMs);
    this.debounceTimer = timer;
    const maybeUnref = (timer as unknown as { unref?: () => unknown }).unref;
    if (typeof maybeUnref === "function") {
      maybeUnref.call(timer);
    }
  }

  async setRoleSelection(role: FontRole, selection: RoleSetting): Promise<void> {
    if (this.disposed) {
      return;
    }
    const fallbackFamilyId =
      selection.fallbackFamilyId === selection.primaryFamilyId
        ? null
        : selection.fallbackFamilyId;
    this.settings = {
      ...this.settings,
      roles: {
        ...this.settings.roles,
        [role]: {
          primaryFamilyId: selection.primaryFamilyId,
          fallbackFamilyId
        }
      }
    };
    await this.persist();
    await this.syncLoaderAndCss();
    this.notifyLibrary();
  }

  async setFamilyAlias(
    familyId: FamilyId,
    update: Partial<FamilyAliasSetting>
  ): Promise<void> {
    if (this.disposed) {
      return;
    }
    const existing: FamilyAliasSetting =
      this.settings.aliases[familyId] ?? { customName: null, loadForPerNote: false };
    let customName = existing.customName;
    if ("customName" in update) {
      customName = normalizeAliasName(update.customName);
    }
    let loadForPerNote = existing.loadForPerNote;
    if ("loadForPerNote" in update && update.loadForPerNote !== undefined) {
      loadForPerNote = update.loadForPerNote;
    }
    const aliases: Record<string, FamilyAliasSetting> = { ...this.settings.aliases };
    if (customName !== null || loadForPerNote) {
      aliases[familyId] = { customName, loadForPerNote };
    } else {
      delete aliases[familyId];
    }
    this.settings = { ...this.settings, aliases };
    await this.persist();
    this.rebuildSnapshot();
    await this.syncLoaderAndCss();
    this.notifyLibrary();
  }

  async setForceStyle(enabled: boolean): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.settings = { ...this.settings, forceStyle: enabled };
    await this.persist();
    this.refreshCss();
    this.notifyLibrary();
  }

  async setEmojiFallback(enabled: boolean): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.settings = { ...this.settings, emojiFallback: enabled };
    await this.persist();
    this.refreshCss();
    this.notifyLibrary();
  }

  async setOnboardingDismissed(dismissed: boolean): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.settings = { ...this.settings, onboardingDismissed: dismissed };
    await this.persist();
    this.notifyLibrary();
  }

  async setPreviewText(text: string): Promise<void> {
    if (this.disposed) {
      return;
    }
    const trimmed = text.trim();
    if (trimmed.length > 0) {
      this.settings = { ...this.settings, previewText: trimmed };
    }
    await this.persist();
    this.notifyLibrary();
  }

  async applyExternalSnapshot(scanned: LibrarySnapshot): Promise<void> {
    if (this.disposed) {
      return;
    }
    const generation = ++this.scanGeneration;
    this.scanCount += 1;
    this.lastScanMs = Math.max(0, scanned.diagnostics.lastScanMs);
    this.baseSnapshot = scanned;
    this.rebuildSnapshot();
    this.previews.reconcile?.(this.snapshot.families);
    await this.syncLoaderAndCss();
    if (this.disposed || generation !== this.scanGeneration) {
      return;
    }
    this.scanStatus = {
      kind: "done",
      familyCount: this.snapshot.diagnostics.totalFamilyCount,
      faceCount: this.snapshot.diagnostics.totalFaceCount,
      durationMs: this.lastScanMs
    };
    this.notifyLibrary();
    this.notifyScanStatus();
  }

  async browseFontsFolder(): Promise<string | null> {
    const browse = this.platform?.browseFontsFolder;
    if (browse === undefined) {
      return null;
    }
    return browse();
  }

  async openFontsFolder(): Promise<void> {
    const open = this.platform?.openFontsFolder;
    if (open !== undefined) {
      await open();
    }
  }

  async importFontFiles(files: readonly File[]): Promise<ImportResult> {
    if (this.disposed) {
      return EMPTY_IMPORT_RESULT;
    }
    const importFonts = this.platform?.importFontFiles;
    const result =
      importFonts !== undefined ? await importFonts(files) : EMPTY_IMPORT_RESULT;
    if (result.imported.length > 0) {
      await this.reloadFonts();
    }
    return result;
  }

  notify(message: string): void {
    const platformNotify = this.platform?.notify;
    if (platformNotify !== undefined) {
      platformNotify(message);
      return;
    }
    this.notifyFn?.(message);
  }

  async attachWindow(win: unknown): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.activeLoader?.attachWindow?.(win);
    const previewWindowHost = this.previews as PreviewLoaderPort & {
      attachWindow?: (target: unknown) => unknown;
    };
    await previewWindowHost.attachWindow?.(win);
    this.styleManager.attachWindow?.(win);
    this.refreshCss();
  }

  async detachWindow(win: unknown): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.activeLoader?.detachWindow?.(win);
    const previewWindowHost = this.previews as PreviewLoaderPort & {
      detachWindow?: (target: unknown) => unknown;
    };
    await previewWindowHost.detachWindow?.(win);
    this.styleManager.detachWindow?.(win);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clearDebounceTimer();
    this.scanGeneration += 1;
    try {
      this.previews.dispose();
    } catch {
      // A failing preview loader must not block the rest of disposal.
    }
    try {
      this.activeLoader?.dispose();
    } catch {
      // A failing active loader must not block the rest of disposal.
    }
    try {
      this.styleManager.dispose?.();
    } catch {
      // A failing style manager must not block the rest of disposal.
    }
    this.libraryListeners.clear();
    this.scanListeners.clear();
  }

  private async scanNow(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const generation = ++this.scanGeneration;
    this.setScanStatus({ kind: "scanning", completed: 0, total: 0 });
    const startedAt = this.nowFn();
    try {
      const scanned =
        this.scanner !== undefined
          ? await this.callScanner(generation)
          : emptyLibrarySnapshot();
      if (this.disposed || generation !== this.scanGeneration) {
        return;
      }
      this.lastScanMs = Math.max(0, this.nowFn() - startedAt);
      this.scanCount += 1;
      this.baseSnapshot = scanned;
      this.rebuildSnapshot();
      this.previews.reconcile?.(this.snapshot.families);
      await this.syncLoaderAndCss();
      if (this.disposed || generation !== this.scanGeneration) {
        return;
      }
      this.scanStatus = {
        kind: "done",
        familyCount: this.snapshot.diagnostics.totalFamilyCount,
        faceCount: this.snapshot.diagnostics.totalFaceCount,
        durationMs: this.lastScanMs
      };
      this.notifyLibrary();
      this.notifyScanStatus();
    } catch (error) {
      if (this.disposed || generation !== this.scanGeneration) {
        return;
      }
      this.setScanStatus({
        kind: "error",
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  private async callScanner(generation: number): Promise<LibrarySnapshot> {
    const scanner = this.scanner;
    if (scanner === undefined) {
      return emptyLibrarySnapshot();
    }
    if (typeof scanner === "function") {
      return scanner(this.settings.fontsFolder, this.settings);
    }
    return scanner.scan({
      fontsFolder: this.settings.fontsFolder,
      settings: this.settings,
      generation
    });
  }

  private async syncLoaderAndCss(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const loader = this.activeLoader;
    if (loader !== undefined) {
      if (typeof loader.sync === "function") {
        await loader.sync(this.settings, this.snapshot);
      } else if (typeof loader.update === "function") {
        await loader.update(this.settings, this.snapshot);
      }
    }
    this.loadedFamilyIds = this.resolveLoadedFamilyIds(this.snapshot);
    this.rebuildSnapshot();
    this.refreshCss();
  }

  private refreshCss(): void {
    if (this.disposed) {
      return;
    }
    const css = buildPluginCss(this.settings, this.snapshot, this.loadedFamilyIds);
    this.styleManager.apply(css);
  }

  private resolveLoadedFamilyIds(snapshot: LibrarySnapshot): ReadonlySet<FamilyId> {
    const loaderIds = this.activeLoader?.getLoadedFamilyIds?.();
    if (loaderIds !== undefined && loaderIds !== null) {
      const resolved = new Set<FamilyId>();
      for (const familyId of loaderIds) {
        if (snapshot.byId.has(familyId)) {
          resolved.add(familyId);
        }
      }
      return resolved;
    }
    return this.computeRequiredFamilyIds(snapshot);
  }

  private computeRequiredFamilyIds(snapshot: LibrarySnapshot): ReadonlySet<FamilyId> {
    const required = new Set<FamilyId>();
    for (const role of FONT_ROLES) {
      const roleSetting = this.settings.roles[role];
      if (roleSetting.primaryFamilyId !== null && snapshot.byId.has(roleSetting.primaryFamilyId)) {
        required.add(roleSetting.primaryFamilyId);
      }
      if (
        roleSetting.fallbackFamilyId !== null &&
        snapshot.byId.has(roleSetting.fallbackFamilyId)
      ) {
        required.add(roleSetting.fallbackFamilyId);
      }
    }
    for (const family of snapshot.families) {
      if (family.loadForPerNote) {
        required.add(family.familyId);
      }
    }
    return required;
  }

  private computeLoadedFaceCount(snapshot: LibrarySnapshot): number {
    const loader = this.activeLoader;
    if (loader !== undefined) {
      if (typeof loader.getLoadedFaceCount === "function") {
        return loader.getLoadedFaceCount();
      }
      if (typeof loader.loadedFaceCount === "number") {
        return loader.loadedFaceCount;
      }
    }
    let total = 0;
    for (const familyId of this.loadedFamilyIds) {
      const family = snapshot.byId.get(familyId);
      if (family !== undefined) {
        total += family.activeFaces.length;
      }
    }
    return total;
  }

  private withAliases(snapshot: LibrarySnapshot): LibrarySnapshot {
    const aliases = this.settings.aliases;
    const families = snapshot.families.map((family) => {
      const alias = aliases[family.familyId];
      const customName = alias?.customName ?? null;
      const loadForPerNote = alias?.loadForPerNote === true;
      const effectiveName = customName ?? family.displayName;
      if (
        family.customName === customName &&
        family.effectiveName === effectiveName &&
        family.loadForPerNote === loadForPerNote
      ) {
        return family;
      }
      const searchText = [
        effectiveName,
        family.displayName,
        family.slug,
        ...family.aliases
      ]
        .join(" ")
        .toLowerCase();
      return {
        ...family,
        customName,
        effectiveName,
        loadForPerNote,
        searchText
      };
    });
    return {
      ...snapshot,
      families,
      byId: new Map(families.map((family) => [family.familyId, family])),
      bySlug: new Map(families.map((family) => [family.slug, family]))
    };
  }

  private withDiagnostics(snapshot: LibrarySnapshot): LibrarySnapshot {
    const computedFaceCount = snapshot.families.reduce(
      (total, family) => total + family.faces.length,
      0
    );
    return {
      ...snapshot,
      diagnostics: {
        scanCount: this.scanCount,
        lastScanMs: this.lastScanMs,
        cacheStatus: snapshot.diagnostics.cacheStatus,
        loadedFaceCount: this.computeLoadedFaceCount(snapshot),
        totalFaceCount:
          computedFaceCount > 0
            ? computedFaceCount
            : snapshot.diagnostics.totalFaceCount,
        totalFamilyCount:
          snapshot.families.length > 0
            ? snapshot.families.length
            : snapshot.diagnostics.totalFamilyCount,
        warningMessages: snapshot.diagnostics.warningMessages
      }
    };
  }

  private rebuildSnapshot(): void {
    this.snapshot = this.withDiagnostics(this.withAliases(this.baseSnapshot));
  }

  private async persist(): Promise<void> {
    const storage = this.storage;
    if (storage === undefined) {
      return;
    }
    if (typeof storage === "function") {
      await storage(this.settings);
      return;
    }
    if (typeof storage.save === "function") {
      await storage.save(this.settings);
      return;
    }
    if (typeof storage.saveSettings === "function") {
      await storage.saveSettings(this.settings);
      return;
    }
    if (typeof storage.persist === "function") {
      await storage.persist(this.settings);
      return;
    }
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      stopTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private setScanStatus(status: ScanStatus): void {
    this.scanStatus = status;
    this.notifyScanStatus();
  }

  private notifyLibrary(): void {
    for (const listener of [...this.libraryListeners]) {
      listener();
    }
  }

  private notifyScanStatus(): void {
    for (const listener of [...this.scanListeners]) {
      listener(this.scanStatus);
    }
  }
}

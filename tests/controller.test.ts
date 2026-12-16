import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FOLDER_DEBOUNCE_MS,
  PluginController,
  type ActiveLoaderPort,
  type FontScannerPort,
  type PlatformPort,
  type PluginControllerDeps,
  type SettingsStoragePort,
  type StyleManagerPort
} from "../src/plugin-controller";
import { parsePluginSettings } from "../src/settings";
import { asFaceId, asFamilyId, parseVaultPath } from "../src/types";
import type {
  FamilyId,
  FontFaceRecord,
  FontFamilyRecord,
  ImportResult,
  LibrarySnapshot,
  PluginSettings,
  PreviewLoaderPort,
  PreviewState,
  RoleSetting,
  ScanStatus
} from "../src/types";


// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

const INTER_ID = "f1-1111111111111111";
const ROBOTO_ID = "f1-2222222222222222";

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function makeFace(familyId: FamilyId, index: number, weight: number): FontFaceRecord {
  const path = parseVaultPath("fonts/test.ttf");
  if (path === null) {
    throw new Error("expected a valid vault path for the fake face");
  }
  return {
    isVariable: false,
    axes: null,
    faceId: asFaceId(`${familyId}:${index}`),
    familyId,
    source: { kind: "vault", path, size: 1024, mtime: 0 },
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
  readonly faceCount?: number;
  readonly loadForPerNote?: boolean;
}

function makeFamily(
  id: string,
  displayName: string,
  options: MakeFamilyOptions = {}
): FontFamilyRecord {
  const familyId = asFamilyId(id);
  const slug = slugify(displayName);
  const weights = [400, 700, 900];
  const count = options.faceCount ?? 1;
  const faces = weights
    .slice(0, count)
    .map((weight, index) => makeFace(familyId, index, weight));
  const preferred = faces[0];
  if (preferred === undefined) {
    throw new Error("expected at least one fake face");
  }
  return {
    familyId,
    displayName,
    customName: null,
    effectiveName: displayName,
    aliases: [],
    slug,
    cssVariable: `--fm-font-${slug}`,
    cssClass: `font-${slug}`,
    faces,
    activeFaces: faces,
    preferredFace: preferred,
    isVariable: false,
    isMonospace: false,
    isMultiWeight: faces.length > 1,
    weights: faces.map((face) => face.instance.weight),
    hasItalic: false,
    loadForPerNote: options.loadForPerNote ?? false,
    searchText: displayName.toLowerCase()
  };
}

function makeSnapshot(families: readonly FontFamilyRecord[]): LibrarySnapshot {
  const totalFaceCount = families.reduce((total, family) => total + family.faces.length, 0);
  return {
    families,
    byId: new Map(families.map((family) => [family.familyId, family])),
    bySlug: new Map(families.map((family) => [family.slug, family])),
    diagnostics: {
      // Deliberately stale values: the controller must override them.
      scanCount: 77,
      lastScanMs: 77,
      cacheStatus: "warm",
      loadedFaceCount: 999,
      totalFaceCount: totalFaceCount + 100,
      totalFamilyCount: families.length + 100,
      warningMessages: []
    }
  };
}

function standardFamilies(): FontFamilyRecord[] {
  return [
    makeFamily(INTER_ID, "Inter", { faceCount: 2 }),
    makeFamily(ROBOTO_ID, "Roboto", { faceCount: 1 })
  ];
}

function standardSnapshot(): LibrarySnapshot {
  return makeSnapshot(standardFamilies());
}

function emptyRole(): RoleSetting {
  return { primaryFamilyId: null, fallbackFamilyId: null };
}

function settingsWith(partial: Partial<PluginSettings> = {}): PluginSettings {
  return { ...parsePluginSettings(null), ...partial };
}

function settingsWithInterfaceRole(primaryFamilyId: FamilyId): PluginSettings {
  return settingsWith({
    roles: {
      interface: { primaryFamilyId, fallbackFamilyId: null },
      text: emptyRole(),
      monospace: emptyRole()
    }
  });
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolveFn: (value: T) => void = () => undefined;
  let rejectFn: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    promise,
    resolve: (value: T) => resolveFn(value),
    reject: (error: unknown) => rejectFn(error)
  };
}

interface ScanInput {
  readonly fontsFolder: string;
  readonly settings: PluginSettings;
  readonly generation: number;
}

class FakeScanner implements FontScannerPort {
  readonly inputs: ScanInput[] = [];
  readonly pending: Array<Deferred<LibrarySnapshot>> = [];
  snapshot: LibrarySnapshot;
  failure: Error | null = null;
  manual = false;
  onScan: (() => void) | null = null;

  constructor(snapshot: LibrarySnapshot) {
    this.snapshot = snapshot;
  }

  async scan(input: ScanInput): Promise<LibrarySnapshot> {
    this.inputs.push(input);
    this.onScan?.();
    if (this.manual) {
      const pending = deferred<LibrarySnapshot>();
      this.pending.push(pending);
      return pending.promise;
    }
    if (this.failure !== null) {
      throw this.failure;
    }
    return this.snapshot;
  }

  get callCount(): number {
    return this.inputs.length;
  }
}

class FakeStorage implements SettingsStoragePort {
  readonly saved: PluginSettings[] = [];

  async save(settings: PluginSettings): Promise<void> {
    this.saved.push(settings);
  }

  get last(): PluginSettings | undefined {
    return this.saved[this.saved.length - 1];
  }
}

class FakeStyleManager implements StyleManagerPort {
  readonly applied: string[] = [];
  readonly attached: unknown[] = [];
  readonly detached: unknown[] = [];
  disposeCalls = 0;

  apply(css: string): void {
    this.applied.push(css);
  }

  dispose(): void {
    this.disposeCalls += 1;
  }

  attachWindow(win: unknown): void {
    this.attached.push(win);
  }

  detachWindow(win: unknown): void {
    this.detached.push(win);
  }

  get lastCss(): string {
    return this.applied[this.applied.length - 1] ?? "";
  }
}

class FakeActiveLoader implements ActiveLoaderPort {
  readonly syncCalls: Array<{ settings: PluginSettings; snapshot: LibrarySnapshot }> = [];
  readonly attached: unknown[] = [];
  readonly detached: unknown[] = [];
  disposeCalls = 0;
  loadedIds: ReadonlySet<FamilyId> | null = null;
  private lastSnapshot: LibrarySnapshot | null = null;

  async sync(settings: PluginSettings, snapshot: LibrarySnapshot): Promise<void> {
    this.syncCalls.push({ settings, snapshot });
    this.lastSnapshot = snapshot;
  }

  dispose(): void {
    this.disposeCalls += 1;
  }

  attachWindow(win: unknown): void {
    this.attached.push(win);
  }

  detachWindow(win: unknown): void {
    this.detached.push(win);
  }

  getLoadedFamilyIds(): ReadonlySet<FamilyId> {
    if (this.loadedIds !== null) {
      return this.loadedIds;
    }
    const families = this.lastSnapshot?.families ?? [];
    return new Set(families.map((family) => family.familyId));
  }

  getLoadedFaceCount(): number {
    const snapshot = this.lastSnapshot;
    if (snapshot === null) {
      return 0;
    }
    let total = 0;
    for (const familyId of this.getLoadedFamilyIds()) {
      total += snapshot.byId.get(familyId)?.activeFaces.length ?? 0;
    }
    return total;
  }
}

class FakePreviewLoader implements PreviewLoaderPort {
  readonly reconcileCalls: Array<readonly FontFamilyRecord[]> = [];
  readonly pinned: Array<FamilyId | null> = [];
  disposeCalls = 0;
  private readonly listeners = new Set<
    (familyId: FamilyId, state: PreviewState) => void
  >();

  async ensurePreview(): Promise<PreviewState> {
    return { kind: "idle" };
  }

  getPreviewState(): PreviewState {
    return { kind: "idle" };
  }

  subscribe(
    listener: (familyId: FamilyId, state: PreviewState) => void
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  pin(familyId: FamilyId | null): void {
    this.pinned.push(familyId);
  }

  unpin(familyId: FamilyId | null): void {
    this.pinned.push(familyId);
  }

  reconcile(families: readonly FontFamilyRecord[]): void {
    this.reconcileCalls.push(families);
  }

  dispose(): void {
    this.disposeCalls += 1;
  }
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const liveControllers: PluginController[] = [];

function makeController(deps: PluginControllerDeps): PluginController {
  const controller = new PluginController(deps);
  liveControllers.push(controller);
  return controller;
}

interface HarnessOptions {
  readonly snapshot?: LibrarySnapshot;
  readonly settings?: PluginSettings;
  readonly platform?: PlatformPort;
  readonly scanner?: FakeScanner;
  readonly storage?: FakeStorage;
  readonly loader?: FakeActiveLoader;
  readonly now?: () => number;
}

interface Harness {
  readonly controller: PluginController;
  readonly scanner: FakeScanner;
  readonly storage: FakeStorage;
  readonly styleManager: FakeStyleManager;
  readonly loader: FakeActiveLoader;
  readonly previews: FakePreviewLoader;
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const scanner = options.scanner ?? new FakeScanner(options.snapshot ?? standardSnapshot());
  const storage = options.storage ?? new FakeStorage();
  const styleManager = new FakeStyleManager();
  const loader = options.loader ?? new FakeActiveLoader();
  const previews = new FakePreviewLoader();
  const controller = makeController({
    settings: options.settings ?? settingsWith(),
    storage,
    scanner,
    platform: options.platform,
    activeLoader: loader,
    previews,
    styleManager,
    ...(options.now !== undefined ? { now: options.now } : {})
  });
  return { controller, scanner, storage, styleManager, loader, previews };
}

afterEach(() => {
  for (const controller of liveControllers) {
    controller.dispose();
  }
  liveControllers.length = 0;
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("FOLDER_DEBOUNCE_MS", () => {
  it("defaults to 400", () => {
    expect(FOLDER_DEBOUNCE_MS).toBe(400);
  });
});

describe("initialize and diagnostics", () => {
  it("scans immediately, applies the snapshot, and reports controller diagnostics", async () => {
    let clock = 1000;
    const { controller, scanner, loader, previews } = makeHarness({
      now: () => clock
    });
    scanner.onScan = () => {
      clock += 25;
    };
    let libraryNotifications = 0;
    const statusKinds: string[] = [];
    controller.subscribeLibrary(() => {
      libraryNotifications += 1;
    });
    controller.subscribeScanStatus((status: ScanStatus) => {
      statusKinds.push(status.kind);
    });

    await controller.initialize();

    expect(scanner.callCount).toBe(1);
    expect(scanner.inputs[0]?.fontsFolder).toBe("fonts");
    expect(scanner.inputs[0]?.generation).toBe(1);
    const snapshot = controller.getSnapshot();
    expect(snapshot.families).toHaveLength(2);
    expect(snapshot.diagnostics).toEqual({
      scanCount: 1,
      lastScanMs: 25,
      cacheStatus: "warm",
      loadedFaceCount: 3,
      totalFaceCount: 3,
      totalFamilyCount: 2,
      warningMessages: []
    });
    expect(controller.getScanStatus()).toEqual({
      kind: "done",
      familyCount: 2,
      faceCount: 3,
      durationMs: 25
    });
    expect(statusKinds).toEqual(["scanning", "done"]);
    expect(libraryNotifications).toBe(1);
    expect(loader.syncCalls).toHaveLength(1);
    expect(previews.reconcileCalls).toHaveLength(1);
    expect(previews.reconcileCalls[0]).toHaveLength(2);
  });

  it("reports a scanner failure as an error status and keeps the prior snapshot", async () => {
    const { controller, scanner } = makeHarness();
    await controller.initialize();
    scanner.failure = new Error("disk exploded");

    await controller.reloadFonts();

    expect(controller.getScanStatus()).toEqual({
      kind: "error",
      message: "disk exploded"
    });
    expect(controller.getSnapshot().families).toHaveLength(2);
    expect(controller.getSnapshot().diagnostics.scanCount).toBe(1);
  });
});

describe("folder changes", () => {
  it("debounces rapid folder typing into a single scan of the last path", async () => {
    vi.useFakeTimers();
    const { controller, scanner, storage } = makeHarness();

    await controller.setFontsFolder("fonts/one");
    await controller.setFontsFolder("fonts/two");
    await controller.setFontsFolder("  fonts/three  ");

    expect(scanner.callCount).toBe(0);
    expect(controller.getSettings().fontsFolder).toBe("fonts/three");
    expect(storage.saved.map((settings) => settings.fontsFolder)).toEqual([
      "fonts/one",
      "fonts/two",
      "fonts/three"
    ]);

    await vi.advanceTimersByTimeAsync(FOLDER_DEBOUNCE_MS - 1);
    expect(scanner.callCount).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(scanner.callCount).toBe(1);
    expect(scanner.inputs[0]?.fontsFolder).toBe("fonts/three");
  });

  it("scans immediately for an immediate folder change and persists the settings", async () => {
    vi.useFakeTimers();
    const { controller, scanner, storage } = makeHarness();
    await controller.initialize();
    expect(scanner.callCount).toBe(1);

    await controller.setFontsFolder("fonts/fast", true);

    expect(scanner.callCount).toBe(2);
    expect(scanner.inputs[1]?.fontsFolder).toBe("fonts/fast");
    expect(storage.last?.fontsFolder).toBe("fonts/fast");

    await vi.advanceTimersByTimeAsync(1000);
    expect(scanner.callCount).toBe(2);
  });

  it("reloadFonts cancels a pending debounce and scans now", async () => {
    vi.useFakeTimers();
    const { controller, scanner } = makeHarness();
    await controller.initialize();
    await controller.setFontsFolder("fonts/slow");
    expect(scanner.callCount).toBe(1);

    await controller.reloadFonts();

    expect(scanner.callCount).toBe(2);
    expect(scanner.inputs[1]?.fontsFolder).toBe("fonts/slow");

    await vi.advanceTimersByTimeAsync(1000);
    expect(scanner.callCount).toBe(2);
  });

  it("keeps the prior folder when the new path is empty after trimming", async () => {
    const { controller, scanner } = makeHarness();
    await controller.setFontsFolder("   ", true);

    expect(controller.getSettings().fontsFolder).toBe("fonts");
    expect(scanner.callCount).toBe(1);
    expect(scanner.inputs[0]?.fontsFolder).toBe("fonts");
  });
});

describe("role, force style, and alias commits", () => {
  it("commits a role selection to CSS and the loader without rescanning", async () => {
    const { controller, scanner, storage, loader, styleManager } = makeHarness();
    await controller.initialize();
    expect(scanner.callCount).toBe(1);
    expect(loader.syncCalls).toHaveLength(1);
    const interId = asFamilyId(INTER_ID);

    await controller.setRoleSelection("interface", {
      primaryFamilyId: interId,
      fallbackFamilyId: interId
    });

    expect(controller.getSettings().roles.interface).toEqual({
      primaryFamilyId: interId,
      fallbackFamilyId: null
    });
    expect(storage.last?.roles.interface.primaryFamilyId).toBe(interId);
    expect(scanner.callCount).toBe(1);
    expect(loader.syncCalls).toHaveLength(2);
    expect(styleManager.lastCss).toContain("--font-interface:");
    expect(styleManager.lastCss).toContain('--font-interface: "Inter"');
  });

  it("toggles force style in CSS only, with no loader sync and no scan", async () => {
    const interId = asFamilyId(INTER_ID);
    const { controller, scanner, storage, loader, styleManager } = makeHarness({
      settings: settingsWithInterfaceRole(interId)
    });
    await controller.initialize();
    expect(styleManager.lastCss).not.toContain(
      "body { font-family: var(--font-interface) !important; }"
    );
    const syncsBefore = loader.syncCalls.length;

    await controller.setForceStyle(true);

    expect(controller.getSettings().forceStyle).toBe(true);
    expect(storage.last?.forceStyle).toBe(true);
    expect(scanner.callCount).toBe(1);
    expect(loader.syncCalls).toHaveLength(syncsBefore);
    expect(styleManager.lastCss).toContain(
      "body { font-family: var(--font-interface) !important; }"
    );
    expect(styleManager.lastCss).toContain("!important");

    await controller.setEmojiFallback(false);

    expect(controller.getSettings().emojiFallback).toBe(false);
    expect(scanner.callCount).toBe(1);
    expect(loader.syncCalls).toHaveLength(syncsBefore);
    expect(styleManager.lastCss).toContain('--font-interface: "Inter", sans-serif !important;');
  });

  it("renames an alias in CSS while slug, class, and variable stay stable", async () => {
    const interId = asFamilyId(INTER_ID);
    const { controller, scanner, loader, styleManager } = makeHarness({
      settings: settingsWithInterfaceRole(interId)
    });
    await controller.initialize();
    const before = controller.getSnapshot().byId.get(interId);
    if (before === undefined) {
      throw new Error("expected the Inter family in the snapshot");
    }
    const syncsBefore = loader.syncCalls.length;

    await controller.setFamilyAlias(interId, { customName: "  My   Alias  " });

    expect(controller.getSettings().aliases[interId]?.customName).toBe("My Alias");
    const after = controller.getSnapshot().byId.get(interId);
    expect(after?.customName).toBe("My Alias");
    expect(after?.effectiveName).toBe("My Alias");
    expect(after?.slug).toBe(before.slug);
    expect(after?.cssClass).toBe(before.cssClass);
    expect(after?.cssVariable).toBe(before.cssVariable);
    expect(scanner.callCount).toBe(1);
    expect(loader.syncCalls).toHaveLength(syncsBefore + 1);
    expect(styleManager.lastCss).toContain('--fm-font-inter: "My Alias";');
    expect(styleManager.lastCss).toContain('--font-interface: "My Alias"');
    expect(styleManager.lastCss).not.toContain('"Inter"');

    await controller.setFamilyAlias(interId, { customName: null });

    expect(controller.getSettings().aliases[interId]).toBeUndefined();
    expect(controller.getSnapshot().byId.get(interId)?.effectiveName).toBe("Inter");
  });

  it("computes required loaded families when the loader exposes no loaded-ids reader", async () => {
    const interId = asFamilyId(INTER_ID);
    const syncSnapshots: LibrarySnapshot[] = [];
    const bareLoader: ActiveLoaderPort = {
      sync: async (_settings: PluginSettings, snapshot: LibrarySnapshot) => {
        syncSnapshots.push(snapshot);
      },
      dispose: () => undefined
    };
    const scanner = new FakeScanner(standardSnapshot());
    const styleManager = new FakeStyleManager();
    const controller = makeController({
      settings: settingsWith(),
      storage: new FakeStorage(),
      scanner,
      activeLoader: bareLoader,
      previews: new FakePreviewLoader(),
      styleManager
    });
    await controller.initialize();

    await controller.setRoleSelection("interface", {
      primaryFamilyId: interId,
      fallbackFamilyId: null
    });

    expect(syncSnapshots.length).toBeGreaterThanOrEqual(2);
    expect(styleManager.lastCss).toContain('--fm-font-inter: "Inter";');
    expect(styleManager.lastCss).not.toContain("--fm-font-roboto");
    expect(controller.getSnapshot().diagnostics.loadedFaceCount).toBe(2);
  });
});

describe("scan generation cancellation", () => {
  it("ignores a stale scan that resolves after a newer scan", async () => {
    const { controller, scanner } = makeHarness();
    scanner.manual = true;

    const first = controller.initialize();
    const second = controller.reloadFonts();
    expect(scanner.callCount).toBe(2);
    const firstPending = scanner.pending[0];
    const secondPending = scanner.pending[1];
    if (firstPending === undefined || secondPending === undefined) {
      throw new Error("expected two pending scans");
    }

    secondPending.resolve(makeSnapshot([makeFamily(ROBOTO_ID, "Roboto")]));
    await second;
    expect(controller.getSnapshot().families).toHaveLength(1);
    expect(controller.getSnapshot().diagnostics.scanCount).toBe(1);

    firstPending.resolve(standardSnapshot());
    await first;

    expect(controller.getSnapshot().families).toHaveLength(1);
    expect(controller.getSnapshot().byId.has(asFamilyId(ROBOTO_ID))).toBe(true);
    expect(controller.getSnapshot().diagnostics.scanCount).toBe(1);
    expect(controller.getSnapshot().diagnostics.totalFamilyCount).toBe(1);
  });
});

describe("dispose", () => {
  it("cancels a pending debounce, disposes components once, and ignores later setters", async () => {
    vi.useFakeTimers();
    const { controller, scanner, storage, loader, styleManager, previews } = makeHarness();
    await controller.initialize();
    await controller.setFontsFolder("fonts/later");
    expect(scanner.callCount).toBe(1);

    controller.dispose();

    expect(previews.disposeCalls).toBe(1);
    expect(loader.disposeCalls).toBe(1);
    expect(styleManager.disposeCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(scanner.callCount).toBe(1);

    controller.dispose();
    expect(previews.disposeCalls).toBe(1);
    expect(loader.disposeCalls).toBe(1);
    expect(styleManager.disposeCalls).toBe(1);

    const appliedBefore = styleManager.applied.length;
    const savedBefore = storage.saved.length;
    await controller.setForceStyle(true);
    expect(controller.getSettings().forceStyle).toBe(false);
    expect(styleManager.applied).toHaveLength(appliedBefore);
    expect(storage.saved).toHaveLength(savedBefore);
  });

  it("passes window attach and detach through to the loader and style manager", async () => {
    const { controller, loader, styleManager } = makeHarness();
    const fakeWindow = { name: "popout" };

    await controller.attachWindow(fakeWindow);
    await controller.detachWindow(fakeWindow);

    expect(loader.attached).toEqual([fakeWindow]);
    expect(loader.detached).toEqual([fakeWindow]);
    expect(styleManager.attached).toEqual([fakeWindow]);
    expect(styleManager.detached).toEqual([fakeWindow]);
  });
});

describe("platform delegation and dependency shapes", () => {
  it("browses without scanning, rescans after a successful import, and notifies", async () => {
    const notifications: string[] = [];
    let openCalls = 0;
    const platform: PlatformPort = {
      isDesktop: true,
      browseFontsFolder: async () => "/tmp/fonts",
      openFontsFolder: async () => {
        openCalls += 1;
      },
      importFontFiles: async (): Promise<ImportResult> => ({
        imported: ["fonts/New.ttf"],
        skippedExisting: [],
        skippedUnsupported: [],
        failed: []
      }),
      notify: (message: string) => {
        notifications.push(message);
      }
    };
    const { controller, scanner } = makeHarness({ platform });
    expect(controller.isDesktop).toBe(true);

    await expect(controller.browseFontsFolder()).resolves.toBe("/tmp/fonts");
    expect(controller.getSettings().fontsFolder).toBe("fonts");
    expect(scanner.callCount).toBe(0);

    await controller.openFontsFolder();
    expect(openCalls).toBe(1);

    const result = await controller.importFontFiles([]);
    expect(result.imported).toEqual(["fonts/New.ttf"]);
    expect(scanner.callCount).toBe(1);

    controller.notify("hello");
    expect(notifications).toEqual(["hello"]);
  });

  it("accepts a function scanner and a saveSettings storage object", async () => {
    const folders: string[] = [];
    const saved: PluginSettings[] = [];
    const controller = makeController({
      settings: settingsWith(),
      scanner: async (fontsFolder: string) => {
        folders.push(fontsFolder);
        return standardSnapshot();
      },
      storage: {
        saveSettings: async (settings: PluginSettings) => {
          saved.push(settings);
        }
      },
      activeLoader: new FakeActiveLoader(),
      previews: new FakePreviewLoader(),
      styleManager: new FakeStyleManager()
    });

    await controller.initialize();
    await controller.setForceStyle(true);

    expect(folders).toEqual(["fonts"]);
    expect(saved.length).toBeGreaterThanOrEqual(1);
    expect(saved[saved.length - 1]?.forceStyle).toBe(true);
    expect(controller.getSnapshot().families).toHaveLength(2);
  });

  it("clears pre-baked aliases and loadForPerNote flags from base snapshots when removed", async () => {
    const base = standardSnapshot();
    const first = base.families[0]!;
    const bakedSnapshot: LibrarySnapshot = {
      ...base,
      families: base.families.map((family) =>
        family.familyId === first.familyId
          ? {
              ...family,
              customName: "Old Baked Alias",
              effectiveName: "Old Baked Alias",
              loadForPerNote: true
            }
          : family
      ),
      byId: new Map(),
      bySlug: new Map()
    };
    const rebuiltBaked: LibrarySnapshot = {
      ...bakedSnapshot,
      byId: new Map(bakedSnapshot.families.map((f) => [f.familyId, f])),
      bySlug: new Map(bakedSnapshot.families.map((f) => [f.slug, f]))
    };

    const styleManager = new FakeStyleManager();
    const controller = makeController({
      settings: settingsWith({
        aliases: {
          [first.familyId]: { customName: "Old Baked Alias", loadForPerNote: true }
        }
      }),
      scanner: async () => rebuiltBaked,
      activeLoader: new FakeActiveLoader(),
      previews: new FakePreviewLoader(),
      styleManager
    });

    await controller.initialize();
    expect(controller.getSnapshot().byId.get(first.familyId)?.effectiveName).toBe("Old Baked Alias");
    expect(controller.getSnapshot().byId.get(first.familyId)?.loadForPerNote).toBe(true);

    await controller.setFamilyAlias(first.familyId, { customName: null, loadForPerNote: false });
    const cleared = controller.getSnapshot().byId.get(first.familyId);
    expect(cleared?.customName).toBeNull();
    expect(cleared?.effectiveName).toBe(first.displayName);
    expect(cleared?.loadForPerNote).toBe(false);
    expect(styleManager.lastCss).not.toContain("Old Baked Alias");
  });
});
